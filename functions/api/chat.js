/**
 * 慧惠 — Cloudflare Pages Functions
 * POST /api/chat → DeepSeek 代理
 * 环境变量：DEEPSEEK_API_KEY（在 Cloudflare Pages 后台配置）
 */
import { buildSystemPrompt } from '../../api/_shared/system-prompt.js';
import { sendFeedbackEmail, buildFeedbackEmailBody } from '../../api/_shared/feedback-email.js';
import { saveFeedback } from '../../api/_shared/feedback-store.js';
import { searchHelpManual } from '../../api/_shared/help-search.js';

export async function onRequest(context) {
    const { request, env } = context;

    // CORS 头
    const corsHeaders = {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type'
    };

    // OPTIONS 预检
    if (request.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: corsHeaders });
    }

    // 仅允许 POST
    if (request.method !== 'POST') {
        return new Response(JSON.stringify({ error: 'Method not allowed' }), {
            status: 405,
            headers: { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' }
        });
    }

    // 检查环境变量
    const apiKey = env.DEEPSEEK_API_KEY;
    if (!apiKey) {
        return new Response(JSON.stringify({ error: 'DEEPSEEK_API_KEY 环境变量未配置。请在 Cloudflare Pages 后台设置。' }), {
            status: 500,
            headers: { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' }
        });
    }

    try {
        const body = await request.json();
        const { messages, level, user_id, feedback_type, page_url, attachments } = body;
        const userLevel = level || 'L2';
        console.log('[Feedback][debug] page_url=', page_url, 'feedback_type=', feedback_type, 'bodyKeys=', Object.keys(body).join(','));

        // ===== 网站使用帮助（RAG 检索增强）=====
        // 检测最后一条用户消息是否以 [HELP:QUERY] 开头，若是则检索手册并注入提示词
        var helpQuery = null;
        var helpSources = [];
        var systemPrompt = buildSystemPrompt(userLevel);
        if (messages && messages.length) {
            var lastMsg = messages[messages.length - 1];
            if (lastMsg.role === 'user' && lastMsg.content && lastMsg.content.indexOf('[HELP:QUERY]') !== -1) {
                helpQuery = lastMsg.content.replace(/^\[HELP:QUERY\]\s*/, '');
                helpSources = searchHelpManual(helpQuery, 3);
                if (helpSources.length) {
                    var manualBlock = helpSources.map(function (s, i) {
                        return '[' + (i + 1) + '] 「' + s.title + '」：' + s.body;
                    }).join('\n');
                    systemPrompt = systemPrompt + '\n\n【网站使用手册检索结果】\n' + manualBlock;
                }
            }
        }

        const deepseekResp = await fetch('https://api.deepseek.com/v1/chat/completions', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + apiKey
            },
            body: JSON.stringify({
                model: 'deepseek-v4-flash',
                messages: [
                    { role: 'system', content: systemPrompt },
                    ...(messages || [])
                ],
                temperature: 0.7,
                max_tokens: 800
            }),
            signal: AbortSignal.timeout(15000)
        });

        const data = await deepseekResp.json();

        if (!deepseekResp.ok) {
            return new Response(JSON.stringify({
                error: 'DeepSeek API error: ' + deepseekResp.status,
                detail: data
            }), {
                status: deepseekResp.status,
                headers: { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' }
            });
        }

        // [FEEDBACK:CONFIRM] 检测：AI 反馈汇总确认后，存储 + 邮件
        var aiContent = data.choices && data.choices[0] && data.choices[0].message
            ? data.choices[0].message.content
            : '';

        if (aiContent && aiContent.indexOf('[FEEDBACK:CONFIRM]') !== -1) {
            // 提取反馈类型：优先使用前端显式传入的 feedback_type，
            // 回退到从第一条用户消息的 [FEEDBACK:SOP=*] 中解析
            var feedbackType = feedback_type || 'general';
            if (feedbackType === 'general') {
                var firstUserMsg = (messages || []).filter(function (m) { return m.role === 'user'; })[0];
                if (firstUserMsg && firstUserMsg.content) {
                    var typeMatch = firstUserMsg.content.match(/\[FEEDBACK:SOP=(\w+)\]/);
                    if (typeMatch) feedbackType = typeMatch[1];
                }
            }

            // 飞书多维表格配置
            var feishuConfig = {
                appId: env.FEISHU_APP_ID,
                appKey: env.FEISHU_APP_KEY,
                baseId: env.FEISHU_BASE_ID,
                tableId: env.FEISHU_TABLE_ID
            };

            // 存储反馈到飞书多维表格（Cloudflare 使用 context.waitUntil 处理异步）
            context.waitUntil(
                saveFeedback({
                    messages: messages,
                    feedbackType: feedbackType,
                    aiContent: aiContent,
                    userId: user_id,
                    pageUrl: page_url,
                    attachments: attachments,
                    config: feishuConfig
                })
                    .then(function (record) {
                        console.log('[Feedback] 反馈已存储:', record.id);
                        return record;
                    })
                    .catch(function (err) {
                        console.error('[Feedback] 存储失败:', err.message);
                    })
            );

            // 发送邮件
            var emailBody = buildFeedbackEmailBody(messages, feedbackType, aiContent, user_id);
            context.waitUntil(
                sendFeedbackEmail(emailBody, feedbackType, env).catch(function (err) {
                    console.error('[Feedback] 邮件发送失败:', err.message);
                })
            );

            // 剥离标记并添加确认信号
            data.choices[0].message.content = aiContent
                .replace(/\[FEEDBACK:[^\]]*\]\s*/gi, '')
                .replace(/\[MIRROR:[^\]]*\]\s*/gi, '')
                .trim();
            data._feedbackConfirmed = true;
        }

        // 统一剥离系统标记（[FEEDBACK:*]、[MIRROR:*]），避免展示给用户
        if (data.choices && data.choices[0] && data.choices[0].message) {
            data.choices[0].message.content = (data.choices[0].message.content || '')
                .replace(/\[FEEDBACK:[^\]]*\]\s*/gi, '')
                .replace(/\[MIRROR:[^\]]*\]\s*/gi, '')
                .trim();
        }

        // 网站使用帮助：附带检索到的来源分节，供前端渲染可点击链接
        if (helpQuery) {
            data._helpSources = helpSources.map(function (s) { return { title: s.title, url: s.url }; });
        }

        return new Response(JSON.stringify(data), {
            status: 200,
            headers: { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' }
        });
    } catch (err) {
        const errMsg = (err.name === 'TimeoutError' || err.name === 'AbortError')
            ? 'DeepSeek API 响应超时，请稍后重试。'
            : err.message;
        return new Response(JSON.stringify({ error: errMsg }), {
            status: 500,
            headers: { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' }
        });
    }
}

// ===== System Prompt（从共享模块导入）=====
// buildSystemPrompt 定义于 api/_shared/system-prompt.js
// sendFeedbackEmail 定义于 api/_shared/feedback-email.js
