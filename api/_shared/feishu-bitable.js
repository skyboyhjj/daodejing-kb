/**
 * 飞书多维表格（Bitable）写入工具 — 运行时无关
 * 同时兼容 Node 20（Vercel / traesite）与 Cloudflare Workers（Pages Functions）。
 * 不依赖 Node Buffer：图片上传用 Uint8Array + Blob。
 */

var _tokenCache = { token: null, expiresAt: 0 };

// 统一北京时间（UTC+8）生成日期字符串，与「提交时间」字段的本地时间保持一致
function getBeijingDateStr() {
    return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10).replace(/-/g, '');
}

/**
 * 获取 tenant_access_token（内存缓存，约 2h 有效）
 * @param {object} config - { appId, appKey }
 */
export async function getFeishuToken(config) {
    if (_tokenCache.token && Date.now() < _tokenCache.expiresAt) {
        return _tokenCache.token;
    }
    if (!config || !config.appId || !config.appKey) {
        throw new Error('未配置飞书应用凭证（appId / appKey）');
    }
    var resp = await fetch('https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ app_id: config.appId, app_secret: config.appKey })
    });
    var rawText = await resp.text();
    console.log('[Feedback][token] status=' + resp.status + ' body=' + rawText.slice(0, 300));
    if (!resp.ok) {
        throw new Error('获取 tenant_access_token 失败: ' + resp.status + ' ' + rawText);
    }
    var data;
    try {
        data = JSON.parse(rawText);
    } catch (e) {
        throw new Error('获取 token 响应非 JSON: ' + rawText.slice(0, 200));
    }
    if (data.code !== 0 || !data.tenant_access_token) {
        throw new Error('获取 tenant_access_token 失败: ' + JSON.stringify(data));
    }
    _tokenCache = {
        token: data.tenant_access_token,
        expiresAt: Date.now() + (data.expire || 7200) * 1000 - 60000
    };
    return _tokenCache.token;
}

/**
 * 组装与飞书表「反馈记录」一致的字段对象（key 用字段名，value 用 CellValue 结构）
 */
export function buildFeedbackFields(messages, feedbackType, aiContent, userId, pageUrl, attachments, id) {
    var typeMap = { bug: '报错', suggestion: '建议', help: '帮助', general: '其他' };
    var typeLabel = typeMap[feedbackType] || '其他';

    // 反馈内容：所有用户消息去掉技术标记后拼接
    var content = '';
    var userMsgs = (messages || []).filter(function (m) { return m.role === 'user'; });
    for (var i = 0; i < userMsgs.length; i++) {
        var clean = (userMsgs[i].content || '')
            .replace(/\[FEEDBACK[^\]]*\]\s*/g, '')
            .replace(/__META__:.*$/gm, '')
            .trim();
        if (clean) {
            content += (content ? '\n---\n' : '') + clean;
        }
    }

    // AI 汇总：剥离系统标记
    var aiSummary = (aiContent || '')
        .replace(/\[FEEDBACK:[^\]]*\]\s*/gi, '')
        .replace(/\[MIRROR:[^\]]*\]\s*/gi, '')
        .trim();

    var dateStr = getBeijingDateStr();
    var feedbackId = id || ('FB-' + dateStr + '-' + String(Date.now()).slice(-6));

    var attachValues = (attachments || []).map(function (t) {
        return { file_token: t };
    });

    return {
        '反馈ID': feedbackId,
        '反馈类型': typeLabel,
        '反馈内容': content || '(空)',
        '用户ID': userId || 'anonymous',
        '页面URL': pageUrl ? { link: pageUrl, text: pageUrl } : null,
        '提交时间': Date.now(),
        'AI汇总': aiSummary,
        '状态': '待处理',
        '附件': attachValues
    };
}

/**
 * 生成下一条反馈ID：按日期从 001 递增
 * 通过查询当日已有记录数计算序号，避免时间戳形式的乱序 ID
 */
export async function getNextFeedbackId(config) {
    var dateStr = getBeijingDateStr();
    var prefix = 'FB-' + dateStr + '-';
    var token = await getFeishuToken(config);
    var url = 'https://open.feishu.cn/open-apis/bitable/v1/apps/' + config.baseId
        + '/tables/' + config.tableId + '/records/search';
    var resp = await fetch(url, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Authorization': 'Bearer ' + token
        },
        body: JSON.stringify({
            filter: {
                conjunction: 'and',
                conditions: [{ field_name: '反馈ID', operator: 'contains', value: [prefix] }]
            },
            page_size: 1
        })
    });
    if (!resp.ok) {
        throw new Error('查询反馈序号失败: ' + resp.status + ' ' + await resp.text());
    }
    var data = await resp.json();
    if (data.code !== 0) {
        throw new Error('查询反馈序号失败: ' + JSON.stringify(data));
    }
    var total = (data.data && data.data.total) || 0;
    return prefix + String(total + 1).padStart(3, '0');
}

/**
 * 新增一条反馈记录到多维表格（失败自动重试，指数退避）
 * @param {object} fields - 字段对象
 * @param {object} config - { appId, appKey, baseId, tableId }
 */
export async function appendFeedbackRecord(fields, config, maxAttempts, baseDelayMs) {
    maxAttempts = maxAttempts || 3;
    baseDelayMs = baseDelayMs || 1000;
    var lastErr = null;
    for (var attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
            var token = await getFeishuToken(config);
            var url = 'https://open.feishu.cn/open-apis/bitable/v1/apps/' + config.baseId
                + '/tables/' + config.tableId + '/records';
            var resp = await fetch(url, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json; charset=utf-8',
                    'Authorization': 'Bearer ' + token
                },
                body: JSON.stringify({ fields: fields })
            });
            if (!resp.ok) {
                var errText = await resp.text();
                throw new Error('写入多维表格失败: ' + resp.status + ' ' + errText);
            }
            var data = await resp.json();
            if (data.code !== 0) {
                throw new Error('写入多维表格失败: ' + JSON.stringify(data));
            }
            if (attempt > 1) {
                console.log('[Feedback] 第 ' + attempt + ' 次尝试写入成功:', fields['反馈ID']);
            }
            return data.data;
        } catch (err) {
            lastErr = err;
            if (attempt < maxAttempts) {
                var delay = baseDelayMs * Math.pow(2, attempt - 1);
                console.warn('[Feedback] 第 ' + attempt + ' 次写入失败，' + delay + 'ms 后重试:', err.message);
                await new Promise(function (resolve) { setTimeout(resolve, delay); });
            }
        }
    }
    throw lastErr;
}

/**
 * 上传图片到飞书云空间，返回 file_token（用于附件字段）
 * @param {string} filename - 文件名
 * @param {string} mime - MIME 类型
 * @param {Uint8Array} bytes - 图片字节
 * @param {object} config - { appId, appKey }
 */
export async function uploadImageToFeishu(filename, mime, bytes, config) {
    var token = await getFeishuToken(config);
    var form = new FormData();
    form.append('file_name', filename);
    form.append('parent_type', 'bitable_image');
    form.append('parent_node', config.baseId);
    form.append('size', String(bytes.length));
    form.append('file', new Blob([bytes], { type: mime }), filename);

    var resp = await fetch('https://open.feishu.cn/open-apis/drive/v1/medias/upload_all', {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + token },
        body: form
    });
    var rawText = await resp.text();
    console.log('[Feedback][upload] status=' + resp.status + ' body=' + rawText.slice(0, 500));
    if (!resp.ok) {
        throw new Error('上传图片失败: ' + resp.status + ' ' + rawText);
    }
    var data;
    try {
        data = JSON.parse(rawText);
    } catch (e) {
        throw new Error('上传图片响应非 JSON: ' + rawText.slice(0, 200));
    }
    if (data.code !== 0 || !data.data || !data.data.file_token) {
        throw new Error('上传图片失败: ' + JSON.stringify(data));
    }
    return data.data.file_token;
}
