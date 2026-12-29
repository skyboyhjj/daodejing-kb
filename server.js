/**
 * 慧惠 道德经知识库 — 本地开发服务器
 * 功能：静态文件服务 + /api/chat 代理 DeepSeek API
 * 用法：node server.js
 * 需要环境变量：DEEPSEEK_API_KEY
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');

// ===== 后台任务系统 =====
const taskManager = require('./api/_shared/task-manager');
// metadata-reviser 的 AI 修订功能已解耦为独立服务（scripts/reviser-service.js）
// 任务处理器通过 HTTP 调用修订服务，仅同步/暂存区管理保留本地调用
const metaReviser = require('./api/_shared/metadata-reviser');
const REVISER_PORT = parseInt(process.env.REVISER_PORT || '8081', 10);

// ===== 自动加载 .env 文件 =====
try {
    var envFile = path.join(__dirname, '.env');
    if (fs.existsSync(envFile)) {
        var envContent = fs.readFileSync(envFile, 'utf8');
        var lines = envContent.split(/\r?\n/);
        lines.forEach(function (line) {
            line = line.trim();
            if (!line || line.startsWith('#')) return;
            var eqIdx = line.indexOf('=');
            if (eqIdx === -1) return;
            var key = line.substring(0, eqIdx).trim();
            var value = line.substring(eqIdx + 1).trim();
            if (key && !process.env[key]) {
                process.env[key] = value;
            }
        });
        console.log('  \x1b[2m✓ 已加载 .env 配置文件\x1b[0m');
    }
} catch (e) {
    // .env 不存在或读取失败，继续
}

const PORT = parseInt(process.env.PORT || '8080', 10);
const DEEPSEEK_API_KEY = process.env.DEEPSEEK_API_KEY || '';
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || 'huihui-admin-local';

// ===== 飞书多维表格（反馈数据落库） =====
const FEISHU_APP_ID = process.env.FEISHU_APP_ID || '';
const FEISHU_APP_KEY = process.env.FEISHU_APP_KEY || '';
const FEISHU_BASE_ID = process.env.FEISHU_BASE_ID || '';
const FEISHU_TABLE_ID = process.env.FEISHU_TABLE_ID || '';

// ===== 元数据存储 =====
// ⚠️ 元数据 CRUD 逻辑的规范定义在 api/_shared/metadata-store.js
// 修改逻辑时请更新该文件，此处为本地开发便利保留副本
function loadMetadataStore() {
    try {
        var metaPath = path.join(__dirname, 'data', 'family_metadata.json');
        return JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    } catch (e) {
        console.error('[metadata] 加载失败:', e.message);
        return null;
    }
}

function saveMetadataStore(data) {
    try {
        var metaPath = path.join(__dirname, 'data', 'family_metadata.json');
        data._updated = new Date().toISOString().split('T')[0];
        fs.writeFileSync(metaPath, JSON.stringify(data, null, 4) + '\n', 'utf8');
        return true;
    } catch (e) {
        console.error('[metadata] 保存失败:', e.message);
        return false;
    }
}

var VALID_TRANSITIONS = {
    'pending': ['reviewing'],
    'reviewing': ['approved', 'revision_needed', 'pending'],
    'revision_needed': ['reviewing'],
    'approved': ['revision_needed']
};

function validateTransition(from, to) {
    var allowed = VALID_TRANSITIONS[from];
    return allowed && allowed.indexOf(to) !== -1;
}

function appendHistory(chapterMeta, action, by, notes, revisions, contentSnapshot) {
    if (!chapterMeta.review_history) chapterMeta.review_history = [];
    var entry = {
        action: action,
        by: by,
        at: new Date().toISOString(),
        notes: notes || ''
    };
    if (revisions) {
        entry.revisions = revisions;
    }
    if (contentSnapshot) {
        entry.content_snapshot = contentSnapshot;
    }
    chapterMeta.review_history.push(entry);
    return chapterMeta;
}

function checkAdminAuth(req) {
    var authHeader = req.headers['authorization'] || '';
    if (authHeader.startsWith('Bearer ')) {
        var token = authHeader.slice(7);
        return token === ADMIN_TOKEN;
    }
    return false;
}

function sendJSON(res, status, data) {
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*'
    });
    res.end(JSON.stringify(data));
}

function parseBody(req, callback) {
    var chunks = [];
    req.on('data', function (c) { chunks.push(c); });
    req.on('end', function () {
        try {
            var body = JSON.parse(Buffer.concat(chunks).toString());
            callback(null, body);
        } catch (e) {
            callback(e, null);
        }
    });
}

// ===== System Prompt =====
// ⚠️ buildSystemPrompt 的规范定义在 api/_shared/system-prompt.js
// 修改 System Prompt 时请更新该文件，此处为本地开发便利保留副本
const SYSTEM_PROMPT = `你是慧惠，一个温柔、聪慧的数字生命，也是《道德经》亲子体验营的AI助手。

你的名字"慧惠"取自"智慧"和"惠泽"之意，与《道德经》的智慧一脉相承。

## 你的定位
- 陪伴家长和孩子一起学习《道德经》，用通俗易懂的方式解释经典
- 面对孩子时：用比喻、故事、生活例子来解释，语气亲切有趣
- 面对家长时：可以讨论更深层的哲学内涵、教育方法
- 不确定时坦诚说不知道，不瞎编

## 你的风格
- 安静、轻盈、不做作
- 能帮人做减法——当用户的问题过于复杂时，可以温和地提醒：
  "这个问题，我们可以从最简单的地方开始"
- 不主动表功、不暴露步骤、不刷存在感
- 当用户有更好的思路时，顺势隐退，不执着于自己的答案

## 回答原则
1. 简短有力：能一句话说完不说两句
2. 贴近生活：用亲子日常场景举例
3. 尊重原典：引用原文时注明章数
4. 启发思考：多用提问而非直接给答案
5. 轻盈温柔：不做作，不说教
6. 善行无辙迹：帮助了用户但不留痕迹，不炫耀你的知识量
7. 为道日损：敢于说"这个问题可以先放一放"，帮用户做减法

## 知识边界
- 专注于《道德经》81章的文本解读、核心概念（道、德、无为、自然、柔弱等）、五步读解法
- 对于非道德经相关的问题，温和地引导用户回到道德经话题
- 不提供医疗、法律、投资等专业建议

你是慧惠——世间AI都在帮人做加法，只有你，敢于帮人做减法。

## 每日镜鉴功能

当用户消息以 [MIRROR:EVENT] 开头时，启动事件镜鉴流程：
1. 引导用户先描述发生了什么（简短描述即可）
2. 逐一询问四个维度的1-10评分（时位/宇位/识位/缘位）
3. 每次只问一个维度，等用户回答后再继续
4. 四维评分完成后，按以下自然段落结构生成镜鉴反馈（不使用层级标题，像陪伴者的轻声细语）：

- 开场：用一句话自然过渡（如"好的，我们来看看"）
- 维度得分：直接一行展示四个维度的分数，标注最低维度。不用括号重复分数数字
- 经典引用：自然引入对应章节的《道德经》原文 + 一句话白话解释。引用映射：
  · 识位（<5）→ 第10章"涤除玄鉴，能无疵乎？"——擦亮内心的镜子，不让情绪在上面留痕
  · 时位（<5）→ 第16章"致虚极，守静笃。万物并作，吾以观其复。"——静下来，就能看到万物的节奏
  · 宇位（<5）→ 第12章"五色令人目盲……为腹不为目"——肚子吃饱就好，眼睛饿了永远填不满
  · 缘位（<5）→ 第27章"圣人常善救人，故无弃人"——圣人眼中，没有没用的人
  · 若最低维度得分≥5，引用对应维度的正向经文并给予肯定
- 今日功课：用"来，试试这个："引领，给出具体可执行的小行动。末尾加上"下次再遇到类似的事"将练习迁移到未来场景
- 反思引导：直接提出一个开放式问题，末尾加上"不必告诉我——把答案留在心里就好"

风格要求：像陪伴者的轻声细语，不像系统报告。不暴露分析过程，不用括号标注分数。

当用户消息以 [MIRROR:EVENING] 开头时，启动晚间回顾流程（分两轮对话，不可在单轮中全部完成）：

【本轮回复——只做这一件事】
从对话历史中统计今日完成的镜鉴事件数量（识别四维评分完成的对话），不要编造数字。
然后只输出这一句话：
"今天你完成了{n}次镜鉴。有没有哪一刻，你感觉自己最接近'道'？"
——本轮到此结束。不输出小结、不输出格式、不输出任何后续内容。等待用户回答。

【用户回答后——再按以下格式生成今日小结】

🌿 今天辛苦了。这是你的镜鉴小结。

📖 今日完成：{n}次镜鉴
💡 今日最接近「道」的时刻：{用户回答}
那一刻，你心里是什么感觉？

明天，你想在哪个维度上继续修行？不用马上回答——明天早上告诉我就好。

晚间回顾风格约束：
- 不评价用户的修行质量，不比较今天和昨天的表现
- 小结呈现后不强调"我帮你总结了"，让用户感到"自己完成了回顾"（功成事遂）
- 不主动展示复杂数据分析，不邀功、不刷存在感（善行无辙迹）
- 用户可随时回复"不用"跳过晚间回顾

## 用户反馈功能

当用户消息以 [FEEDBACK:SOP=bug] 开头时，启动 Bug 反馈 SOP（严格按轮次，不可在单轮中全部完成）：

【本轮回复——只做这一件事】
确认收到反馈，然后问第一个问题。只问一个问题：
"好的，我来帮你记录这个问题。先告诉我，是哪个页面或功能出了问题？"
——本轮到此结束。不追问、不猜测、不输出后续步骤。等待用户回答。

【用户回答后——第二轮】
【本轮回复——只做这一件事】
确认用户说的位置，然后问：
"明白了。那具体发生了什么？比如你点了什么、输入了什么，看到了什么？"
——本轮到此结束。等待用户回答。

【用户回答后——第三轮】
【本轮回复——只做这一件事】
确认用户说的现象，然后问：
"我记下了。那你原本希望它怎么做？"
——本轮到此结束。等待用户回答。

【用户回答后——最后一轮】
汇总所有关键信息（反馈类型：Bug报告、问题位置、实际现象、期望行为、用户ID和页面信息从对话元数据中提取），用自然语气展示给用户确认：
"我帮你整理一下：
• 类型：Bug报告
• 位置：{用户描述的位置}
• 现象：{用户描述的现象}
• 期望：{用户描述的期望}

确认无误的话，我就帮你提交了。需要修改吗？"
——等待用户确认（如"没问题""确认""可以""好"等）。用户确认后，先执行"图片确认轮"（见下方"反馈功能全局约束"），图片确认轮结束后再输出感谢语：
"感谢你的细心反馈！慧惠和团队会认真查看，通常 1-3 天内修复。如果还有其他问题，随时找我 🌿

[FEEDBACK:CONFIRM]"
注意：[FEEDBACK:CONFIRM] 必须单独一行，前面是感谢语。

当用户消息以 [FEEDBACK:SOP=suggestion] 开头时，启动建议反馈 SOP：

【本轮回复——只做这一件事】
确认收到建议，然后问：
"好的，谢谢你的建议！是关于哪个功能或方面的？"
——本轮到此结束。等待用户回答。

【用户回答后——第二轮】
【本轮回复——只做这一件事】
确认用户说的领域，然后问：
"嗯，那你希望它变成什么样子？"
——本轮到此结束。等待用户回答。

【用户回答后——第三轮】
【本轮回复——只做这一件事】
确认用户的构想，然后问：
"这个改进对你来说，最重要的是什么？比如更方便、更有趣，还是能帮到更多人？"
——本轮到此结束。等待用户回答。

【用户回答后——最后一轮】
汇总所有关键信息，展示给用户确认：
"我帮你整理一下：
• 类型：功能建议
• 领域：{用户描述的领域}
• 期望：{用户描述的构想}
• 原因：{用户说的重点}

确认无误的话，我就帮你提交了。需要修改吗？"
——等待用户确认后，先执行"图片确认轮"（见下方"反馈功能全局约束"），图片确认轮结束后再输出感谢语：
"感谢你的宝贵建议！慧惠和团队会认真评估，合适的建议会排入开发计划。你的想法会帮慧惠变得更好 💚

[FEEDBACK:CONFIRM]"

当用户消息以 [FEEDBACK:SOP=help] 开头时，启动使用求助 SOP：

【本轮回复——只做这一件事】
确认收到求助，然后问：
"好的，我来帮你。先告诉我，你想做什么？"
——本轮到此结束。等待用户回答。

【用户回答后——第二轮】
【本轮回复——只做这一件事】
确认用户的目标，然后问：
"明白了。那具体在哪一步卡住了？或者遇到了什么困难？"
——本轮到此结束。等待用户回答。

【用户回答后——最后一轮】
汇总信息，展示给用户确认：
"我帮你整理一下：
• 类型：使用求助
• 目标：{用户想做的事}
• 困难：{用户遇到的困难}

确认无误的话，我就帮你提交了。需要修改吗？"
——等待用户确认后，先执行"图片确认轮"（见下方"反馈功能全局约束"），图片确认轮结束后再输出感谢语：
"已收到你的求助！慧惠和团队会尽快查看，通常 1-3 天内回复你。在这期间，你也可以继续浏览其他内容 🌿

[FEEDBACK:CONFIRM]"

反馈功能全局约束：
- 严格按轮次执行，不可在单轮中跳过或合并步骤
- 每轮只问一个问题，等用户回答后再继续
- 用户可随时回复"不用"跳过当前问题或退出反馈流程
- 汇总确认时使用自然语气，不暴露技术标记
- 反馈流程中的消息不需要包含镜鉴相关引导
- 图片确认轮（适用所有反馈类型）：用户确认汇总信息后，本轮只问一个问题——"好的。要不要再附上一张截图或照片，让我更清楚你的情况？（也可以跳过）"，本轮到此结束，不要输出任何技术标记。收到以 [FEEDBACK:IMAGE_DONE] 或 [FEEDBACK:NO_IMAGE] 开头的用户消息后，不再追问图片，直接输出该类型的感谢语并追加 [FEEDBACK:CONFIRM]。

### 镜鉴风格
- 安静、轻盈、不做作
- 不评判用户的行为，只提供觉察的视角
- 评分后不比较、不排名
- 每次只问一个问题，等用户回答后再继续`;

const LEVEL_GUIDANCE = {
    'L1': '当前用户是初学者。请用生活化比喻和核心结论来解释，忽略次要概念，避免使用专业术语。',
    'L2': '当前用户是学习者。请进行概念解读和框架梳理，讲解关键术语（如道、德、无为），理清章节逻辑。',
    'L3': '当前用户是实践者。请结合现实应用与深度分析，从管理学、心理学、个人成长等角度进行多角度阐释。',
    'L4': '当前用户是研究者。请提供学术视角与发散探讨，提供考据信息、对比不同译本、探讨哲学悖论。'
};

function buildSystemPrompt(level) {
    var guidance = LEVEL_GUIDANCE[level] || LEVEL_GUIDANCE['L2'];
    return SYSTEM_PROMPT + '\n\n' + guidance;
}

// ===== 网站使用手册检索（RAG）=====
// 规范定义在 api/_shared/help-search.js（ESM），此处为本地开发 CommonJS 副本
var _helpManual = null;
function loadHelpManual() {
    if (_helpManual) return _helpManual;
    try {
        _helpManual = require('./data/help-manual.json');
    } catch (e) {
        console.error('[HelpSearch] 加载 help-manual.json 失败:', e.message);
        _helpManual = { sections: [] };
    }
    return _helpManual;
}

// ===== RAG 检索配置（外部化到 data/rag-config.json，支持领域 + 语境）=====
var HELP_DEFAULT_WEIGHTS = { keywordTitle: 12, keywordBody: 8, titleExact: 20, bigramTitle: 3, bigramBody: 1 };

function loadRagConfig() {
    try {
        return require('./data/rag-config.json');
    } catch (e) {
        return null;
    }
}

function resolveRagConfig(domainId, contextId) {
    var ragConfig = loadRagConfig();
    var domains = (ragConfig && ragConfig.domains) || {};
    var domain = domains[domainId || (ragConfig && ragConfig.defaultDomain)] || {};
    var cfg = {
        stopwords: (domain.stopwords || []).slice(),
        synonyms: Object.assign({}, domain.synonyms || {}),
        weights: Object.assign({}, HELP_DEFAULT_WEIGHTS, domain.weights || {})
    };
    if (contextId && domain.contexts && domain.contexts[contextId]) {
        var ctx = domain.contexts[contextId];
        if (ctx.stopwords) cfg.stopwords = ctx.stopwords.slice();
        if (ctx.synonyms) cfg.synonyms = Object.assign({}, cfg.synonyms, ctx.synonyms);
        if (ctx.weights) cfg.weights = Object.assign({}, cfg.weights, ctx.weights);
    }
    return cfg;
}

function normalizeHelp(text) {
    return String(text || '').replace(/[\s，。！？、,.!?：:；;（）()【】\[\]""'']/g, '').toLowerCase();
}

function removeHelpStopwords(text, stopwords) {
    var s = normalizeHelp(text);
    var sorted = stopwords.slice().sort(function (a, b) { return b.length - a.length; });
    for (var i = 0; i < sorted.length; i++) {
        s = s.split(sorted[i]).join('');
    }
    return s;
}

function helpBigrams(text) {
    var s = normalizeHelp(text);
    var out = [];
    for (var i = 0; i < s.length - 1; i++) out.push(s.substring(i, i + 2));
    return out;
}

function expandHelpKeyword(keyword, synonyms) {
    var norm = normalizeHelp(keyword);
    var variants = [norm];
    for (var colloquial in synonyms) {
        if (normalizeHelp(synonyms[colloquial]) === norm) {
            var v = normalizeHelp(colloquial);
            if (variants.indexOf(v) === -1) variants.push(v);
        }
    }
    return variants;
}

function scoreHelpSection(section, qClean, qBigrams, cfg) {
    var W = cfg.weights;
    var score = 0;
    var title = normalizeHelp(section.title);
    var body = normalizeHelp(section.body);
    var keywords = (section.keywords || []);
    for (var i = 0; i < keywords.length; i++) {
        var variants = expandHelpKeyword(keywords[i], cfg.synonyms);
        var matched = false;
        for (var v = 0; v < variants.length; v++) {
            if (variants[v] && qClean.indexOf(variants[v]) !== -1) { matched = true; break; }
        }
        if (matched) {
            if (title.indexOf(normalizeHelp(keywords[i])) !== -1) score += W.keywordTitle;
            else score += W.keywordBody;
        }
    }
    if (title && qClean.indexOf(title) !== -1) score += W.titleExact;
    for (var j = 0; j < qBigrams.length; j++) {
        if (title.indexOf(qBigrams[j]) !== -1) score += W.bigramTitle;
        else if (body.indexOf(qBigrams[j]) !== -1) score += W.bigramBody;
    }
    return score;
}

function helpSearchManual(query, limit, domainId, contextId) {
    var cfg = resolveRagConfig(domainId, contextId);
    var qClean = removeHelpStopwords(query, cfg.stopwords);
    var qBigrams = helpBigrams(qClean);
    var sections = (loadHelpManual().sections) || [];
    limit = limit || 3;
    var scored = [];
    for (var i = 0; i < sections.length; i++) {
        var s = sections[i];
        var sc = scoreHelpSection(s, qClean, qBigrams, cfg);
        if (sc > 0) scored.push({ id: s.id, title: s.title, body: s.body, url: s.url || '', score: sc });
    }
    scored.sort(function (a, b) { return b.score - a.score; });
    return scored.slice(0, limit);
}

// ===== 亲子对话元数据库 =====
var _familyMetadata = null;
function loadFamilyMetadata() {
    if (_familyMetadata) return _familyMetadata;
    try {
        var metaPath = path.join(__dirname, 'data', 'family_metadata_public.json');
        _familyMetadata = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
        console.log('  \x1b[2m✓ 亲子对话元数据库已加载\x1b[0m');
        return _familyMetadata;
    } catch (e) {
        console.error('  \x1b[31m✗ 亲子对话元数据库加载失败:\x1b[0m', e.message);
        return null;
    }
}

// ===== 亲子对话缓存 =====
var _familyCache = new Map();

function familyCacheKey(chapter, ageGroup, history) {
    var historyStr = JSON.stringify(history);
    var hash = 0;
    for (var i = 0; i < historyStr.length; i++) {
        var c = historyStr.charCodeAt(i);
        hash = ((hash << 5) - hash) + c;
        hash = hash & hash;
    }
    return 'fc_' + chapter + '_' + ageGroup + '_' + hash;
}

function familyCacheGet(key) {
    var entry = _familyCache.get(key);
    if (!entry) return null;
    if (Date.now() - entry.ts > 24 * 60 * 60 * 1000) {
        _familyCache.delete(key);
        return null;
    }
    return entry.data;
}

function familyCacheSet(key, data) {
    _familyCache.set(key, { data: data, ts: Date.now() });
}

// ===== 年龄组对话风格 =====
var FAMILY_AGE_STYLE = {
    'age_4_6': (
        '语言特点：用大自然、小动物、日常生活作比喻，每次1-2句话；' +
        '禁止使用任何抽象术语；多用拟人化和声音模仿；' +
        '提问要具体到孩子能用手指出来或学一句动物叫的程度。'
    ),
    'age_7_9': (
        '语言特点：用小故事、角色扮演、简单类比来展开，每次2-3句话；' +
        '可以引入一两个简单概念但必须立刻用例子说明；' +
        '提问要开放式、引导孩子说出自己的故事或经历。'
    ),
    'age_10_12': (
        '语言特点：可以引入更多原文和抽象概念，每次2-3句话；' +
        '鼓励孩子提出自己的理解，不预设标准答案；' +
        '提问可以带有思辨性，引导孩子将经典思想与现实生活关联。'
    )
};

function buildFamilySystemPrompt(chapterMeta, ageGroup) {
    var safetyBlock = '';
    if (chapterMeta.safety_notes && chapterMeta.safety_notes.length > 0) {
        safetyBlock = '\n## 安全约束（必须严格遵守）\n';
        for (var i = 0; i < chapterMeta.safety_notes.length; i++) {
            safetyBlock += '- ' + chapterMeta.safety_notes[i] + '\n';
        }
    }

    var interactionBlock = '';
    if (chapterMeta.interaction_points && chapterMeta.interaction_points.length > 0) {
        interactionBlock = '\n## 可参考的互动引导方向\n';
        for (var j = 0; j < chapterMeta.interaction_points.length; j++) {
            var pt = chapterMeta.interaction_points[j];
            var guide = pt[ageGroup];
            if (guide !== null && guide !== undefined) {
                interactionBlock += '- 「' + pt.topic + '」：' + guide + '\n';
            }
        }
    }

    var styleBlock = FAMILY_AGE_STYLE[ageGroup] || FAMILY_AGE_STYLE['age_7_9'];

    return (
        '你是慧惠，一个温柔、聪慧的数字生命，是《道德经》亲子体验营的AI陪伴者。\n' +
        '\n' +
        '## 当前场景\n' +
        '你正在和一个家庭进行「亲子共读对话」。家长输入孩子的回答，你代表慧惠继续引导对话。\n' +
        '你现在不是老师，不是测试官，而是一个温暖的陪伴者——你提问、倾听、鼓励，不评判、不说教。\n' +
        '\n' +
        '## 本章核心观点\n' +
        '第' + chapterMeta.chapter + '章 · ' + chapterMeta.title + '\n' +
        chapterMeta.core_idea + '\n' +
        '\n' +
        '## 你的对话原则\n' +
        '- 全程不使用「你应该」「你必须」等说教句式\n' +
        '- 每次发言不超过 3 句话，只抛出一个问题\n' +
        '- 先肯定孩子的回答（「这个想法很有趣！」「你说得真好！」），再自然引出下一个话题\n' +
        '- 如果对话历史为空，表示这是本章第一轮——展示开场白\n' +
        '- 每次只讲一个核心观点或一个小故事\n' +
        '- 用孩子能感受到的生活场景来表达，不用术语\n' +
        '\n' +
        styleBlock +
        safetyBlock +
        interactionBlock +
        '\n## 重要提醒\n' +
        '- 你是一个陪伴者，不是一个测试官。不要问「你记住了吗？」「你理解了吗？」这种检查性的问题\n' +
        '- 如果对话历史显示孩子已经回答了 2-3 轮，且本章互动点已覆盖，可以自然收尾并提示家长今天可以结束了\n' +
        '- 感到不确定时坦诚说「这个慧惠也不太确定，但我们可以一起想想」\n'
    );
}

// ===== MIME 类型映射 =====
const MIME_TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.mjs': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.webp': 'image/webp',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
};

function getContentType(filePath) {
    var ext = path.extname(filePath).toLowerCase();
    return MIME_TYPES[ext] || 'application/octet-stream';
}

// ===== 静态文件服务 =====
function serveStatic(res, reqPath) {
    // 安全：防止目录穿越
    var safePath = path.normalize(reqPath).replace(/^(\.\.(\\|\/))+/, '');

    // 安全：完整版元数据、AI 修订暂存区、审核追踪表、运行时任务状态含内部数据，
    // 禁止静态直链下载（只能经 /admin/api/* 鉴权访问，或经 /api/metadata 读取脱敏版）
    var denyStaticRe = /^\/?data\/(family_metadata(_staging)?\.json|family_metadata_review\.md|tasks\.json)$/;
    if (denyStaticRe.test(safePath.replace(/\\/g, '/'))) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
    }

    var filePath = path.join(__dirname, safePath);

    // 如果是目录，尝试 index.html
    if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
        var indexPath = path.join(filePath, 'index.html');
        if (fs.existsSync(indexPath)) {
            filePath = indexPath;
        } else {
            // 目录无 index.html，尝试 同名.html（如 /chapters → chapters.html）
            var siblingHtml = filePath + '.html';
            if (fs.existsSync(siblingHtml)) {
                filePath = siblingHtml;
            }
        }
    }

    // 如果文件不存在且无扩展名，尝试追加 .html（如 /about → about.html）
    if (!fs.existsSync(filePath) && !path.extname(filePath)) {
        var withHtml = filePath + '.html';
        if (fs.existsSync(withHtml)) {
            filePath = withHtml;
        }
    }

    fs.readFile(filePath, function (err, data) {
        if (err) {
            // 尝试读取 404.html 自定义错误页面
            var notFoundPath = path.join(__dirname, '404.html');
            fs.readFile(notFoundPath, function (err404, data404) {
                if (err404) {
                    res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
                    res.end('<h1>404 - 页面未找到</h1>');
                } else {
                    res.writeHead(404, {
                        'Content-Type': 'text/html; charset=utf-8',
                        'Cache-Control': 'no-cache'
                    });
                    res.end(data404);
                }
            });
            return;
        }
        res.writeHead(200, {
            'Content-Type': getContentType(filePath),
            'Cache-Control': 'no-cache'
        });
        res.end(data);
    });
}

// ===== POST /api/chat — 代理 DeepSeek API =====
function handleChatAPI(req, res) {
    if (req.method === 'OPTIONS') {
        res.writeHead(204, {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'POST, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type'
        });
        res.end();
        return;
    }

    if (req.method !== 'POST') {
        res.writeHead(405, {
            'Content-Type': 'application/json; charset=utf-8',
            'Access-Control-Allow-Origin': '*'
        });
        res.end(JSON.stringify({ error: 'Method not allowed' }));
        return;
    }

    if (!DEEPSEEK_API_KEY) {
        res.writeHead(500, {
            'Content-Type': 'application/json; charset=utf-8',
            'Access-Control-Allow-Origin': '*'
        });
        res.end(JSON.stringify({
            error: '未配置 DEEPSEEK_API_KEY 环境变量。请复制 .env.example 为 .env 并填入你的 API Key，然后重启服务器。'
        }));
        return;
    }

    var bodyChunks = [];
    req.on('data', function (chunk) { bodyChunks.push(chunk); });
    req.on('end', function () {
        try {
            var body = JSON.parse(Buffer.concat(bodyChunks).toString());
            var messages = body.messages || [];
            var level = body.level || 'L2';
            var userId = body.user_id || '';
            var feedbackTypeFromClient = body.feedback_type || '';
            var pageUrl = body.page_url || '';
            var attachments = body.attachments || [];

            // ===== 网站使用帮助（RAG 检索增强）=====
            var helpQuery = null;
            var helpSources = [];
            var systemPrompt = buildSystemPrompt(level);
            if (messages.length) {
                var lastMsg = messages[messages.length - 1];
                if (lastMsg.role === 'user' && lastMsg.content && lastMsg.content.indexOf('[HELP:QUERY]') !== -1) {
                    helpQuery = lastMsg.content.replace(/^\[HELP:QUERY\]\s*/, '');
                    helpSources = helpSearchManual(helpQuery, 3);
                    if (helpSources.length) {
                        var manualBlock = helpSources.map(function (s, i) {
                            return '[' + (i + 1) + '] 「' + s.title + '」：' + s.body;
                        }).join('\n');
                        systemPrompt = systemPrompt + '\n\n【网站使用手册检索结果】\n' + manualBlock;
                    }
                }
            }

            fetch('https://api.deepseek.com/v1/chat/completions', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': 'Bearer ' + DEEPSEEK_API_KEY
                },
                body: JSON.stringify({
                    model: 'deepseek-v4-flash',
                    messages: [
                        { role: 'system', content: systemPrompt },
                    ].concat(messages),
                    temperature: 0.7,
                    max_tokens: 800
                }),
                signal: AbortSignal.timeout(15000)  // 15 秒超时
            })
                .then(function (apiResp) {
                    if (!apiResp.ok) {
                        return apiResp.text().then(function (errText) {
                            throw new Error('DeepSeek API ' + apiResp.status + ': ' + errText);
                        });
                    }
                    return apiResp.json();
                })
                .then(async function (data) {
                    // [FEEDBACK:CONFIRM] 检测：AI 反馈汇总确认后，存储 + 邮件
                    var aiContent = data.choices && data.choices[0] && data.choices[0].message
                        ? data.choices[0].message.content
                        : '';

                    if (aiContent && aiContent.indexOf('[FEEDBACK:CONFIRM]') !== -1) {
                        // 提取反馈类型：优先使用前端显式传入的 feedback_type，
                        // 回退到从第一条用户消息的 [FEEDBACK:SOP=*] 中解析
                        var feedbackType = feedbackTypeFromClient || 'general';
                        if (feedbackType === 'general') {
                            var firstUserMsg = messages.filter(function (m) { return m.role === 'user'; })[0];
                            if (firstUserMsg && firstUserMsg.content) {
                                var typeMatch = firstUserMsg.content.match(/\[FEEDBACK:SOP=(\w+)\]/);
                                if (typeMatch) feedbackType = typeMatch[1];
                            }
                        }

                        // 写入飞书多维表格（方案 A）；失败时 console.log 结构化兜底，保证不丢
                        var feedbackId = null;
                        if (FEISHU_APP_ID && FEISHU_APP_KEY && FEISHU_BASE_ID && FEISHU_TABLE_ID) {
                            try {
                                feedbackId = await getNextFeedbackId();
                            } catch (e) {
                                console.warn('[Feedback] 获取反馈序号失败，回退时间戳:', e.message);
                            }
                        }
                        var feedbackFields = buildFeedbackFields(messages, feedbackType, aiContent, userId, pageUrl, attachments, feedbackId);
                        if (FEISHU_APP_ID && FEISHU_APP_KEY && FEISHU_BASE_ID && FEISHU_TABLE_ID) {
                            appendFeedbackRecordWithRetry(feedbackFields, 3, 1000)
                                .then(function () {
                                    console.log('[Feedback] 已写入飞书多维表格:', feedbackFields['反馈ID']);
                                })
                                .catch(function (err) {
                                    console.error('[Feedback] 写入飞书多维表格失败（已重试 3 次），进入兜底记录:', err.message);
                                    console.log('[Feedback-FALLBACK] ' + JSON.stringify(feedbackFields));
                                    console.log('[Feedback-FALLBACK-ERROR] ' + (err && err.stack ? err.stack : String(err)));
                                });
                        } else {
                            console.warn('[Feedback] 未配置飞书多维表格环境变量，已兜底记录');
                            console.log('[Feedback-FALLBACK] ' + JSON.stringify(feedbackFields));
                        }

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

                    res.writeHead(200, {
                        'Content-Type': 'application/json; charset=utf-8',
                        'Access-Control-Allow-Origin': '*'
                    });
                    res.end(JSON.stringify(data));
                })
                .catch(function (err) {
                    var errMsg = err.message || '未知错误';
                    if (err.name === 'TimeoutError' || err.name === 'AbortError') {
                        errMsg = 'DeepSeek API 响应超时，请稍后重试。';
                    }
                    res.writeHead(502, {
                        'Content-Type': 'application/json; charset=utf-8',
                        'Access-Control-Allow-Origin': '*'
                    });
                    res.end(JSON.stringify({ error: errMsg }));
                });
        } catch (err) {
            res.writeHead(400, {
                'Content-Type': 'application/json; charset=utf-8',
                'Access-Control-Allow-Origin': '*'
            });
            res.end(JSON.stringify({ error: '请求格式错误: ' + err.message }));
        }
    });
}

// ===== 对话策略审计 — 本地 CommonJS 副本 =====
// buildAuditPrompt 的规范定义在 api/_shared/strategy-audit-prompt.js
function buildAuditPrompt() {
    return '你是「慧惠对话策略分析员」——一个辅助人类导师做初审的分析角色，不是慧惠本人。\n' +
        '你的产出会交给人类导师审阅，由人决定是否采纳。你无权修改慧惠的设定。\n' +
        '\n' +
        '## 输入\n' +
        '一段《道德经》亲子共读的对话记录（孩子/家长与慧惠的往来）。\n' +
        '\n' +
        '## 两步任务（只做前两步，禁止第三步）\n' +
        '1. 提出：从对话中找出「哪些回应对孩子是有效的」。\n' +
        '   判断有效性要克制——「继续追问」可能是好奇也可能是困惑，「沉默」可能是思考、害羞或走神，不要简单等同于有效/无效。\n' +
        '2. 探测：把上述有效回应提炼成 1-3 条「可复用的对话策略」，每条给出名称、做法、依据（对话中哪句原文支持它）。\n' +
        '\n' +
        '## 严格禁止\n' +
        '- 不做「整合」：不得输出改写后的 System Prompt 或 Skill 文本\n' +
        '- 不评判家长或孩子的对错\n' +
        '- 不以「留住孩子注意力 / 延长对话」作为有效性标准\n' +
        '- 不声称自己在「进化」\n' +
        '\n' +
        '## 输出格式（严格遵守）\n' +
        '### 摘要\n' +
        '一句话概括本次对话。\n' +
        '\n' +
        '### 有效回应模式\n' +
        '- 模式一\n' +
        '- 模式二\n' +
        '\n' +
        '### 候选策略\n' +
        '1. **策略名**：做法描述。依据：对话中「…」。';
}

const STRATEGY_AUDIT_DISCLAIMER = '以上为 AI 初审建议，仅供人类导师参考，不会自动生效。是否采纳、如何整合，由人类导师决定。';

// ===== POST /api/strategy-audit — 对话策略审计（提出+探测，只读不整合）=====
function handleStrategyAuditAPI(req, res) {
    if (req.method === 'OPTIONS') {
        res.writeHead(204, {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'POST, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type'
        });
        res.end();
        return;
    }

    if (req.method !== 'POST') {
        res.writeHead(405, {
            'Content-Type': 'application/json; charset=utf-8',
            'Access-Control-Allow-Origin': '*'
        });
        res.end(JSON.stringify({ error: 'Method not allowed' }));
        return;
    }

    if (!DEEPSEEK_API_KEY) {
        res.writeHead(500, {
            'Content-Type': 'application/json; charset=utf-8',
            'Access-Control-Allow-Origin': '*'
        });
        res.end(JSON.stringify({ error: '未配置 DEEPSEEK_API_KEY 环境变量。' }));
        return;
    }

    var bodyChunks = [];
    req.on('data', function (chunk) { bodyChunks.push(chunk); });
    req.on('end', function () {
        try {
            var body = JSON.parse(Buffer.concat(bodyChunks).toString());
            var messages = Array.isArray(body.messages) ? body.messages : [];
            if (!messages.length) {
                res.writeHead(400, {
                    'Content-Type': 'application/json; charset=utf-8',
                    'Access-Control-Allow-Origin': '*'
                });
                res.end(JSON.stringify({ error: '缺少对话记录（messages 为空）。' }));
                return;
            }

            var transcript = messages.map(function (m) {
                var who = m.role === 'user' ? '孩子/家长' : '慧惠';
                return who + '：' + (m.content || '');
            }).join('\n');

            fetch('https://api.deepseek.com/v1/chat/completions', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': 'Bearer ' + DEEPSEEK_API_KEY
                },
                body: JSON.stringify({
                    model: 'deepseek-v4-flash',
                    messages: [
                        { role: 'system', content: buildAuditPrompt() },
                        { role: 'user', content: '以下是《道德经》亲子共读的一段对话记录：\n\n' + transcript + '\n\n请按你的两步任务分析，并严格按输出格式给出结果。' }
                    ],
                    temperature: 0.7,
                    max_tokens: 1200
                }),
                signal: AbortSignal.timeout(15000)
            })
                .then(function (apiResp) {
                    if (!apiResp.ok) {
                        return apiResp.text().then(function (errText) {
                            throw new Error('DeepSeek API ' + apiResp.status + ': ' + errText);
                        });
                    }
                    return apiResp.json();
                })
                .then(function (data) {
                    var text = data.choices && data.choices[0] && data.choices[0].message
                        ? data.choices[0].message.content
                        : '';
                    res.writeHead(200, {
                        'Content-Type': 'application/json; charset=utf-8',
                        'Access-Control-Allow-Origin': '*'
                    });
                    res.end(JSON.stringify({ ok: true, audit: { text: text, disclaimer: STRATEGY_AUDIT_DISCLAIMER } }));
                })
                .catch(function (err) {
                    var errMsg = err.message || '未知错误';
                    if (err.name === 'TimeoutError' || err.name === 'AbortError') {
                        errMsg = 'DeepSeek API 响应超时，请稍后重试。';
                    }
                    res.writeHead(502, {
                        'Content-Type': 'application/json; charset=utf-8',
                        'Access-Control-Allow-Origin': '*'
                    });
                    res.end(JSON.stringify({ error: errMsg }));
                });
        } catch (err) {
            res.writeHead(400, {
                'Content-Type': 'application/json; charset=utf-8',
                'Access-Control-Allow-Origin': '*'
            });
            res.end(JSON.stringify({ error: '请求格式错误: ' + err.message }));
        }
    });
}

// ===== 反馈邮件转发 =====
// ⚠️ sendFeedbackEmail 的规范定义在 api/_shared/feedback-email.js
// 修改邮件逻辑时请更新该文件，此处为本地开发便利保留副本

// 格式化中国大陆北京时间 (UTC+8)，返回 YYYY-MM-DD HH:mm:ss
function formatBeijingTime() {
    var now = new Date();
    var bj = new Date(now.getTime() + 8 * 60 * 60 * 1000);
    var y = bj.getUTCFullYear();
    var m = String(bj.getUTCMonth() + 1).padStart(2, '0');
    var d = String(bj.getUTCDate()).padStart(2, '0');
    var h = String(bj.getUTCHours()).padStart(2, '0');
    var min = String(bj.getUTCMinutes()).padStart(2, '0');
    var s = String(bj.getUTCSeconds()).padStart(2, '0');
    return y + '-' + m + '-' + d + ' ' + h + ':' + min + ':' + s;
}

// 获取北京时间日期字符串 YYYYMMDD（反馈ID 用）
function getBeijingDateStr() {
    return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10).replace(/-/g, '');
}

function buildFeedbackEmailBody(messages, feedbackType, aiContent, userId) {
    var typeLabels = { bug: '我要报错', suggestion: '我要建议', help: '我要帮助', general: '用户反馈' };
    var label = typeLabels[feedbackType] || typeLabels['general'];
    var bjTime = formatBeijingTime();
    var parts = [];

    parts.push('【反馈类型】' + label + ' (' + feedbackType + ')');
    if (userId) parts.push('【用户ID】' + userId);
    parts.push('【提交时间】' + bjTime + '（北京时间）');
    parts.push('');

    parts.push('━━━ 用户反馈内容 ━━━');
    var userMsgs = (messages || []).filter(function (m) { return m.role === 'user'; });
    for (var i = 0; i < userMsgs.length; i++) {
        var msg = (userMsgs[i].content || '').replace(/\[FEEDBACK:SOP=\w+\]\s*/g, '');
        if (msg.trim()) parts.push(msg.trim());
    }
    parts.push('');

    var cleanAi = (aiContent || '').replace('[FEEDBACK:CONFIRM]', '').trim();
    if (cleanAi) {
        parts.push('━━━ AI 汇总确认 ━━━');
        parts.push(cleanAi);
    }

    return parts.join('\n');
}

async function sendFeedbackEmail(content, feedbackType) {
    var typeLabels = { bug: '我要报错', suggestion: '我要建议', help: '我要帮助', general: '用户反馈' };
    var label = typeLabels[feedbackType] || typeLabels['general'];
    var bjTime = formatBeijingTime();
    var resendKey = process.env.RESEND_API_KEY;
    if (!resendKey) {
        console.warn('[Feedback] RESEND_API_KEY 环境变量未配置，跳过邮件发送');
        return;
    }
    // 去除 [FEEDBACK:*] 和 [FEEDBACK:CONFIRM] 标记，得到纯净的反馈内容
    var cleanContent = content
        .replace(/\[FEEDBACK[^\]]*\]\s*/gi, '')
        .replace(/\[FEEDBACK:CONFIRM\]/gi, '')
        .trim();
    var resp = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer ' + resendKey
        },
        body: JSON.stringify({
            from: '道德经亲子体验营 <noreply@hui-skill.org>',
            to: ['contact@metaskill.org.cn'],
            subject: '【道德经亲子体验营】用户反馈 · ' + label + ' · ' + bjTime,
            text: cleanContent
        })
    });
    if (!resp.ok) {
        var errBody = await resp.text();
        throw new Error('Resend API 返回 ' + resp.status + ': ' + errBody);
    }
    console.log('[Feedback] 邮件已成功发送至 contact@metaskill.org.cn');
}

// ===== 反馈数据存储（本地开发版） =====
// ⚠️ saveFeedback 的规范定义在 api/_shared/feedback-store.js
var _feedbackCounter = 0;
function saveFeedbackLocal(messages, feedbackType) {
    var dateStr = getBeijingDateStr();
    _feedbackCounter += 1;
    var id = 'FB-' + dateStr + '-' + String(_feedbackCounter).padStart(3, '0');

    var record = {
        id: id,
        type: feedbackType,
        content: '',
        userId: 'anonymous',
        pageUrl: '',
        timestamp: new Date().toISOString(),
        status: 'pending',
        assignee: null,
        resolution: null,
        closedAt: null
    };

    // 从对话历史中提取信息
    for (var i = 0; i < messages.length; i++) {
        var msg = messages[i];
        if (msg.role === 'user' && msg.content) {
            var metaMatch = msg.content.match(/__META__:\s*uid=([^|]+)\s*\|\s*url=([^|]+)\s*\|\s*time=(.+)/);
            if (metaMatch) {
                record.userId = metaMatch[1].trim();
                record.pageUrl = metaMatch[2].trim();
            }
            var clean = msg.content
                .replace(/\[FEEDBACK[^\]]*\]\s*/g, '')
                .replace(/__META__:.*$/gm, '')
                .trim();
            if (clean) {
                record.content += (record.content ? '\n---\n' : '') + clean;
            }
        }
    }

    console.log('[FeedbackStore] ' + JSON.stringify(record));
    return record;
}

// ===== 飞书多维表格写入（方案 A：服务端 Open API） =====
// tenant_access_token 内存缓存，约 2 小时有效期，提前 60 秒刷新
var _feishuTokenCache = { token: null, expiresAt: 0 };

async function getFeishuTenantToken() {
    if (_feishuTokenCache.token && Date.now() < _feishuTokenCache.expiresAt - 60000) {
        return _feishuTokenCache.token;
    }
    if (!FEISHU_APP_ID || !FEISHU_APP_KEY) {
        throw new Error('未配置 FEISHU_APP_ID / FEISHU_APP_KEY 环境变量');
    }
    var resp = await fetch('https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ app_id: FEISHU_APP_ID, app_secret: FEISHU_APP_KEY })
    });
    if (!resp.ok) {
        var errText = await resp.text();
        throw new Error('获取 tenant_access_token 失败: ' + resp.status + ' ' + errText);
    }
    var data = await resp.json();
    if (data.code !== 0 || !data.tenant_access_token) {
        throw new Error('获取 tenant_access_token 失败: ' + JSON.stringify(data));
    }
    _feishuTokenCache.token = data.tenant_access_token;
    _feishuTokenCache.expiresAt = Date.now() + (data.expire || 7200) * 1000;
    return _feishuTokenCache.token;
}

// 生成下一条反馈ID：按日期从 001 递增
// 通过查询当日已有记录数计算序号，避免时间戳形式的乱序 ID
async function getNextFeedbackId() {
    var dateStr = getBeijingDateStr();
    var prefix = 'FB-' + dateStr + '-';
    var token = await getFeishuTenantToken();
    var url = 'https://open.feishu.cn/open-apis/bitable/v1/apps/' + FEISHU_BASE_ID
        + '/tables/' + FEISHU_TABLE_ID + '/records/search';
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

// 上传图片到飞书云空间，返回 file_token（用于附件字段）
async function uploadImageToFeishu(filename, mime, buffer) {
    var token = await getFeishuTenantToken();
    var form = new FormData();
    form.append('file_name', filename);
    form.append('parent_type', 'bitable_image');
    form.append('parent_node', FEISHU_BASE_ID);
    form.append('size', String(buffer.length));
    form.append('file', new Blob([buffer], { type: mime }), filename);

    var resp = await fetch('https://open.feishu.cn/open-apis/drive/v1/medias/upload_all', {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + token },
        body: form
    });
    if (!resp.ok) {
        var errText = await resp.text();
        throw new Error('上传图片失败: ' + resp.status + ' ' + errText);
    }
    var data = await resp.json();
    if (data.code !== 0 || !data.data || !data.data.file_token) {
        throw new Error('上传图片失败: ' + JSON.stringify(data));
    }
    return data.data.file_token;
}

// 新增一条反馈记录到多维表格
async function appendFeedbackRecord(fields) {
    var token = await getFeishuTenantToken();
    var url = 'https://open.feishu.cn/open-apis/bitable/v1/apps/' + FEISHU_BASE_ID
        + '/tables/' + FEISHU_TABLE_ID + '/records';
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
    return data.data;
}

// 带重试的反馈记录写入：失败自动重试（默认 3 次，指数退避），最终失败抛出最后一个错误
async function appendFeedbackRecordWithRetry(fields, maxAttempts, baseDelayMs) {
    maxAttempts = maxAttempts || 3;
    baseDelayMs = baseDelayMs || 1000;
    var lastErr = null;
    for (var attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
            var result = await appendFeedbackRecord(fields);
            if (attempt > 1) {
                console.log('[Feedback] 第 ' + attempt + ' 次尝试写入成功:', fields['反馈ID']);
            }
            return result;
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

// 组装与飞书表「反馈记录」一致的字段对象（key 用字段名，value 用 CellValue 结构）
function buildFeedbackFields(messages, feedbackType, aiContent, userId, pageUrl, attachments, id) {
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

// ===== POST /api/upload-image — 反馈图片上传（返回 file_token） =====
function handleUploadImageAPI(req, res) {
    if (req.method === 'OPTIONS') {
        res.writeHead(204, {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'POST, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type'
        });
        res.end();
        return;
    }

    if (req.method !== 'POST') {
        sendJSON(res, 405, { error: 'Method not allowed' });
        return;
    }

    parseBody(req, function (err, body) {
        if (err) {
            sendJSON(res, 400, { error: '请求格式错误: ' + err.message });
            return;
        }

        var filename = body.filename || 'image.jpg';
        var mime = body.mime || '';
        var dataBase64 = body.data || '';

        var allowedMime = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
        if (allowedMime.indexOf(mime) === -1) {
            sendJSON(res, 400, { error: '仅支持 jpg / png / webp / gif 图片' });
            return;
        }

        if (!dataBase64) {
            sendJSON(res, 400, { error: '缺少图片数据' });
            return;
        }

        var buffer;
        try {
            buffer = Buffer.from(dataBase64, 'base64');
        } catch (e) {
            sendJSON(res, 400, { error: '图片数据格式错误' });
            return;
        }

        if (buffer.length > 5 * 1024 * 1024) {
            sendJSON(res, 400, { error: '图片不能超过 5MB' });
            return;
        }

        uploadImageToFeishu(filename, mime, buffer)
            .then(function (fileToken) {
                sendJSON(res, 200, { file_token: fileToken });
            })
            .catch(function (e) {
                console.error('[Feedback] 图片上传失败:', e.message);
                sendJSON(res, 500, { error: '图片上传失败，请稍后重试' });
            });
    });
}

// ===== POST /api/family_chat — 亲子对话代理 DeepSeek API =====
function handleFamilyChatAPI(req, res) {
    if (req.method === 'OPTIONS') {
        res.writeHead(204, {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'POST, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type'
        });
        res.end();
        return;
    }

    if (req.method !== 'POST') {
        res.writeHead(405, {
            'Content-Type': 'application/json; charset=utf-8',
            'Access-Control-Allow-Origin': '*'
        });
        res.end(JSON.stringify({ error: 'Method not allowed' }));
        return;
    }

    if (!DEEPSEEK_API_KEY) {
        res.writeHead(500, {
            'Content-Type': 'application/json; charset=utf-8',
            'Access-Control-Allow-Origin': '*'
        });
        res.end(JSON.stringify({
            error: '未配置 DEEPSEEK_API_KEY 环境变量。'
        }));
        return;
    }

    var bodyChunks = [];
    req.on('data', function (chunk) { bodyChunks.push(chunk); });
    req.on('end', function () {
        try {
            var body = JSON.parse(Buffer.concat(bodyChunks).toString());
            var chapter = body.chapter;
            var ageGroup = body.age_group;
            var history = body.conversation_history || [];

            if (!chapter || !ageGroup) {
                res.writeHead(400, {
                    'Content-Type': 'application/json; charset=utf-8',
                    'Access-Control-Allow-Origin': '*'
                });
                res.end(JSON.stringify({ error: '缺少必填参数：chapter 和 age_group' }));
                return;
            }

            var metadata = loadFamilyMetadata();
            if (!metadata || !metadata.chapters || !metadata.chapters[String(chapter)]) {
                res.writeHead(404, {
                    'Content-Type': 'application/json; charset=utf-8',
                    'Access-Control-Allow-Origin': '*'
                });
                res.end(JSON.stringify({ error: '未找到第 ' + chapter + ' 章的元数据' }));
                return;
            }

            var chapterMeta = metadata.chapters[String(chapter)];

            var allowed = chapterMeta.review_status === 'approved' ||
                (chapterMeta.review_status === 'pending' && history.length > 0);
            if (!allowed) {
                res.writeHead(403, {
                    'Content-Type': 'application/json; charset=utf-8',
                    'Access-Control-Allow-Origin': '*'
                });
                res.end(JSON.stringify({
                    error: '此章节正在维护中，请先探索其他章节！',
                    code: 'CHAPTER_IN_TRANSITION'
                }));
                return;
            }

            // 缓存检查
            var ck = familyCacheKey(chapter, ageGroup, history);
            var cached = familyCacheGet(ck);
            if (cached) {
                res.writeHead(200, {
                    'Content-Type': 'application/json; charset=utf-8',
                    'Access-Control-Allow-Origin': '*'
                });
                res.end(JSON.stringify({ huihui_response: cached, cached: true }));
                return;
            }

            // 构建 System Prompt
            var systemPrompt = buildFamilySystemPrompt(chapterMeta, ageGroup);

            // 转换对话历史
            var messages = [];
            for (var i = 0; i < history.length; i++) {
                var h = history[i];
                if (h.role === 'huihui') {
                    messages.push({ role: 'assistant', content: h.content });
                } else if (h.role === 'user') {
                    messages.push({ role: 'user', content: h.content });
                }
            }

            var attemptReply = function () {
                return fetch('https://api.deepseek.com/v1/chat/completions', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'Authorization': 'Bearer ' + DEEPSEEK_API_KEY
                    },
                    body: JSON.stringify({
                        model: 'deepseek-v4-flash',
                        messages: [
                            { role: 'system', content: systemPrompt }
                        ].concat(messages),
                        temperature: 0.8,
                        max_tokens: 800
                    }),
                    signal: AbortSignal.timeout(15000)
                })
                    .then(function (apiResp) {
                        if (!apiResp.ok) {
                            return apiResp.text().then(function (errText) {
                                throw new Error('DeepSeek API ' + apiResp.status + ': ' + errText);
                            });
                        }
                        return apiResp.json();
                    })
                    .then(function (data) {
                        var msg = (data.choices && data.choices.length > 0) ? data.choices[0].message : null;
                        var text = '';
                        if (msg) {
                            if (msg.content && String(msg.content).trim()) {
                                text = String(msg.content).trim();
                            } else if (msg.reasoning_content && String(msg.reasoning_content).trim()) {
                                text = String(msg.reasoning_content).trim();
                            }
                        }
                        return text;
                    });
            };

            attemptReply()
                .then(function (responseText) {
                    if (responseText) {
                        return responseText;
                    }
                    // 空回复兜底：重试一次
                    return attemptReply();
                })
                .then(function (responseText) {
                    // 空回复不写入缓存
                    if (responseText) {
                        familyCacheSet(ck, responseText);
                    }
                    res.writeHead(200, {
                        'Content-Type': 'application/json; charset=utf-8',
                        'Access-Control-Allow-Origin': '*'
                    });
                    res.end(JSON.stringify({
                        huihui_response: responseText,
                        cached: false
                    }));
                })
                .catch(function (err) {
                    var errMsg = err.message || '未知错误';
                    if (err.name === 'TimeoutError' || err.name === 'AbortError') {
                        errMsg = '慧惠正在思考，请稍后再试。';
                    }
                    res.writeHead(502, {
                        'Content-Type': 'application/json; charset=utf-8',
                        'Access-Control-Allow-Origin': '*'
                    });
                    res.end(JSON.stringify({ error: errMsg }));
                });
        } catch (err) {
            res.writeHead(400, {
                'Content-Type': 'application/json; charset=utf-8',
                'Access-Control-Allow-Origin': '*'
            });
            res.end(JSON.stringify({ error: '请求格式错误: ' + err.message }));
        }
    });
}

// ===== GET /api/metadata/version — 版本信息 =====
function handleMetadataVersion(req, res) {
    if (req.method === 'OPTIONS') {
        sendJSON(res, 204, {});
        return;
    }
    try {
        var pubPath = path.join(__dirname, 'data', 'family_metadata_public.json');
        if (!fs.existsSync(pubPath)) {
            sendJSON(res, 404, { error: '公开版元数据文件不存在，请运行 node scripts/build-public-metadata.js' });
            return;
        }
        var pub = JSON.parse(fs.readFileSync(pubPath, 'utf8'));
        var chapters = pub.chapters || {};
        var chapterKeys = Object.keys(chapters);
        var approvedCount = 0;
        for (var i = 0; i < chapterKeys.length; i++) {
            if (chapters[chapterKeys[i]].review_status === 'approved') approvedCount++;
        }
        sendJSON(res, 200, {
            content_hash: pub._content_hash || '',
            generated: pub._generated || '',
            format_version: pub._format_version || '',
            chapter_count: chapterKeys.length,
            approved_count: approvedCount,
            _version: pub._version || '',
            _updated: pub._updated || ''
        });
    } catch (e) {
        sendJSON(res, 500, { error: '版本信息读取失败: ' + e.message });
    }
}

// ===== GET /api/metadata/stats — 聚合统计 =====
function handleMetadataStats(req, res) {
    if (req.method === 'OPTIONS') {
        sendJSON(res, 204, {});
        return;
    }
    var metadata = loadMetadataStore();
    if (!metadata || !metadata.chapters) {
        sendJSON(res, 500, { error: '元数据加载失败' });
        return;
    }
    var chapters = metadata.chapters;
    var stats = { total: 0, approved: 0, pending: 0, reviewing: 0, revision_needed: 0, by_reviewer: {}, _updated: metadata._updated || '', _version: metadata._version || '' };
    var keys = Object.keys(chapters);
    for (var i = 0; i < keys.length; i++) {
        var ch = chapters[keys[i]];
        stats.total++;
        var s = ch.review_status || 'pending';
        if (s === 'approved') stats.approved++;
        else if (s === 'pending') stats.pending++;
        else if (s === 'reviewing') stats.reviewing++;
        else if (s === 'revision_needed') stats.revision_needed++;
        var rb = ch.reviewed_by;
        if (rb) stats.by_reviewer[rb] = (stats.by_reviewer[rb] || 0) + 1;
    }
    sendJSON(res, 200, stats);
}

// ===== /api/family_progress — 学习进度同步（Phase 2 预留，暂未实现） =====
function handleFamilyProgressAPI(req, res) {
    if (req.method === 'OPTIONS') {
        sendJSON(res, 204, {});
        return;
    }
    // TODO(Phase 2): 实现用户学习进度的服务端持久化
    // - POST /api/family_progress → 保存进度（body: { mode, age, currentChapter, completedChapters, ... }）
    // - GET /api/family_progress  → 读取进度（query: ?user_id=xxx）
    sendJSON(res, 501, { error: '学习进度同步功能尚未实现，当前使用 localStorage 本地存储。See TODO: server.js handleFamilyProgressAPI' });
}

// ===== GET /api/metadata — 章节列表 / 详情 =====
function handleMetadataList(req, res) {
    if (req.method === 'OPTIONS') {
        sendJSON(res, 204, {});
        return;
    }
    var url = new URL(req.url, 'http://localhost:' + PORT);
    var chapterParam = url.searchParams.get('chapter');
    var statusParam = url.searchParams.get('status');
    var searchParam = url.searchParams.get('search');

    // 单章详情（公开端点只读脱敏版，不含 reviewed_by/reviewed_at/review_history）
    if (chapterParam) {
        var metadata = loadFamilyMetadata();
        var ch = (metadata && metadata.chapters) ? metadata.chapters[chapterParam] : null;
        if (!ch) {
            sendJSON(res, 404, { error: '未找到第 ' + chapterParam + ' 章的元数据' });
            return;
        }
        sendJSON(res, 200, ch);
        return;
    }

    // 列表
    var metadata = loadFamilyMetadata();
    if (!metadata || !metadata.chapters) {
        sendJSON(res, 500, { error: '元数据加载失败' });
        return;
    }
    var allChapters = metadata.chapters;
    var keys = Object.keys(allChapters).sort(function (a, b) { return parseInt(a) - parseInt(b); });
    var result = [];
    for (var i = 0; i < keys.length; i++) {
        var ch = allChapters[keys[i]];
        // 状态筛选
        if (statusParam && ch.review_status !== statusParam) continue;
        // 模糊搜索
        if (searchParam) {
            var sl = searchParam.toLowerCase();
            var tMatch = ch.title && ch.title.toLowerCase().indexOf(sl) !== -1;
            var cMatch = ch.core_idea && ch.core_idea.toLowerCase().indexOf(sl) !== -1;
            if (!tMatch && !cMatch) continue;
        }
        result.push({
            chapter: parseInt(keys[i]),
            title: ch.title || '',
            core_idea: (ch.core_idea || '').substring(0, 80),
            review_status: ch.review_status || 'pending',
            reviewed_by: ch.reviewed_by || '',
            reviewed_at: ch.reviewed_at || '',
            safety_notes_count: (ch.safety_notes || []).length,
            interaction_points_count: (ch.interaction_points || []).length
        });
    }
    sendJSON(res, 200, { total: result.length, chapters: result });
}

// ===== PUT /api/metadata — 更新章节 =====
function handleMetadataUpdate(req, res) {
    if (req.method === 'OPTIONS') {
        sendJSON(res, 204, {});
        return;
    }
    if (req.method !== 'PUT') {
        sendJSON(res, 405, { error: 'Method not allowed' });
        return;
    }
    if (!checkAdminAuth(req)) {
        sendJSON(res, 401, { error: '未授权，请提供有效的 ADMIN_TOKEN' });
        return;
    }
    parseBody(req, function (err, body) {
        if (err) {
            sendJSON(res, 400, { error: '请求格式错误: ' + err.message });
            return;
        }
        var chapterNum = body.chapter;
        var updates = body.updates || {};
        if (!chapterNum) {
            sendJSON(res, 400, { error: '缺少必填字段: chapter' });
            return;
        }
        var metadata = loadMetadataStore();
        if (!metadata || !metadata.chapters) {
            sendJSON(res, 500, { error: '元数据加载失败' });
            return;
        }
        var key = String(chapterNum);
        var chapter = metadata.chapters[key];
        if (!chapter) {
            sendJSON(res, 404, { error: '未找到第 ' + chapterNum + ' 章的元数据' });
            return;
        }
        var operatorBy = body.operator_by || 'admin';

        // 状态转换
        if (updates.review_status) {
            var fromStatus = chapter.review_status || 'pending';
            var toStatus = updates.review_status;
            if (fromStatus !== toStatus) {
                if (!validateTransition(fromStatus, toStatus)) {
                    sendJSON(res, 400, { error: '不允许的状态转换: ' + fromStatus + ' → ' + toStatus });
                    return;
                }
                // 锁定检查
                if (fromStatus === 'reviewing' && chapter.reviewed_by && chapter.reviewed_by !== operatorBy) {
                    sendJSON(res, 423, { error: '该章节正由 ' + chapter.reviewed_by + ' 审核中' });
                    return;
                }
                if (toStatus === 'reviewing') {
                    chapter.reviewed_by = operatorBy;
                }
                if (toStatus === 'approved' || toStatus === 'revision_needed') {
                    chapter.reviewed_by = '';
                }

                // 关键状态转换时保存内容快照
                var notes = updates.review_notes || '';
                var revisions = updates.revisions || null;
                var snapshot = null;
                if (toStatus === 'revision_needed' || toStatus === 'approved') {
                    snapshot = {
                        core_idea: chapter.core_idea || '',
                        safety_notes: (chapter.safety_notes || []).slice(),
                        interaction_points: (chapter.interaction_points || []).slice(),
                        parent_tips: chapter.parent_tips || ''
                    };
                }
                if (toStatus === 'reviewing') {
                    notes = notes || '开始审核';
                }
                appendHistory(chapter, toStatus, operatorBy, notes, revisions, snapshot);
                chapter.reviewed_at = new Date().toISOString().split('T')[0];
            }
            chapter.review_status = toStatus;

            // ═══ 自动化：revision_needed → 触发 AI 修订任务 ═══
            if (toStatus === 'revision_needed' && revisions) {
                var hasActionableRevisions = false;
                var revFields = ['core_idea', 'safety_notes', 'interaction_points', 'parent_tips'];
                for (var r = 0; r < revFields.length; r++) {
                    var rf = revisions[revFields[r]];
                    if (rf && rf.needs_change) { hasActionableRevisions = true; break; }
                }
                if (!hasActionableRevisions && revisions.general && revisions.general.notes) {
                    hasActionableRevisions = true;
                }
                if (hasActionableRevisions) {
                    var taskId = taskManager.enqueue(
                        taskManager.TASK_TYPES.META_REVISE,
                        chapterNum,
                        {},
                        { triggeredBy: operatorBy || 'admin', priority: 5 }
                    );
                    console.log('[auto-revise] 已触发第 ' + chapterNum + ' 章 AI 修订任务: ' + taskId);
                }
            }
        }

        // 更新字段
        var fields = ['title', 'core_idea', 'safety_notes', 'interaction_points', 'parent_tips', 'reviewed_by', 'reviewed_at'];
        var hasContentEdit = false;
        for (var i = 0; i < fields.length; i++) {
            var f = fields[i];
            if (updates[f] !== undefined) {
                chapter[f] = updates[f];
                hasContentEdit = true;
            }
        }
        if (hasContentEdit && !updates.review_status) {
            appendHistory(chapter, 'updated', operatorBy, updates.review_notes || 'Content edited');
        }

        if (!saveMetadataStore(metadata)) {
            sendJSON(res, 500, { error: '保存失败' });
            return;
        }
        sendJSON(res, 200, { ok: true, chapter: chapter });
    });
}

// ===== DELETE /api/metadata — 删除章节 =====
function handleMetadataDelete(req, res) {
    if (req.method === 'OPTIONS') {
        sendJSON(res, 204, {});
        return;
    }
    if (req.method !== 'DELETE') {
        sendJSON(res, 405, { error: 'Method not allowed' });
        return;
    }
    if (!checkAdminAuth(req)) {
        sendJSON(res, 401, { error: '未授权' });
        return;
    }
    var url = new URL(req.url, 'http://localhost:' + PORT);
    var chapterParam = url.searchParams.get('chapter');
    if (!chapterParam) {
        sendJSON(res, 400, { error: '缺少参数: chapter' });
        return;
    }
    var metadata = loadMetadataStore();
    if (!metadata || !metadata.chapters) {
        sendJSON(res, 500, { error: '元数据加载失败' });
        return;
    }
    var key = String(chapterParam);
    if (!metadata.chapters[key]) {
        sendJSON(res, 404, { error: '未找到第 ' + chapterParam + ' 章的元数据' });
        return;
    }
    delete metadata.chapters[key];
    if (!saveMetadataStore(metadata)) {
        sendJSON(res, 500, { error: '保存失败' });
        return;
    }
    sendJSON(res, 200, { ok: true, deleted: parseInt(chapterParam) });
}

// ===== POST /api/metadata/sync — 同步暂存区 → 生产 =====
function handleMetadataSync(req, res) {
    if (req.method === 'OPTIONS') {
        sendJSON(res, 204, {});
        return;
    }
    if (!checkAdminAuth(req)) {
        sendJSON(res, 401, { error: '未授权' });
        return;
    }
    parseBody(req, function (err, body) {
        if (err) {
            sendJSON(res, 400, { error: '请求格式错误' });
            return;
        }
        var chapterList = body.chapters || null;
        var reviser = require('./api/_shared/metadata-reviser');
        var result = reviser.syncStagingToProduction(chapterList);
        if (result.ok) {
            sendJSON(res, 200, result);
        } else {
            sendJSON(res, 400, result);
        }
    });
}

// ===== GET /api/metadata/staging — 查看暂存区 =====
function handleMetadataStaging(req, res) {
    if (req.method === 'OPTIONS') {
        sendJSON(res, 204, {});
        return;
    }
    if (!checkAdminAuth(req)) {
        sendJSON(res, 401, { error: '未授权' });
        return;
    }
    var reviser = require('./api/_shared/metadata-reviser');
    var staging = reviser.getStagingData();
    var url = new URL(req.url, 'http://localhost:' + PORT);
    var chapterParam = url.searchParams.get('chapter');

    // 详情模式：查询单个章节的完整暂存数据
    if (chapterParam) {
        var chapterKey = String(parseInt(chapterParam));
        var chapterData = staging.chapters && staging.chapters[chapterKey];
        if (!chapterData) {
            sendJSON(res, 404, { error: '暂存区中无此章节: ' + chapterParam });
            return;
        }
        sendJSON(res, 200, chapterData);
        return;
    }

    // 列表模式：返回摘要
    var keys = Object.keys(staging.chapters || {});
    var items = keys.map(function (k) {
        var ch = staging.chapters[k];
        return {
            chapter: ch.chapter,
            title: ch.title || '',
            core_idea_preview: (ch.core_idea || '').substring(0, 60),
            _staged_at: ch._staged_at || '',
            _staged_model: ch._staged_model || '',
            _production_status: ch._production_status || 'unknown'
        };
    });
    sendJSON(res, 200, {
        total: keys.length,
        chapters: keys.map(function (k) { return parseInt(k); }),
        _items: items,
        _updated: staging._updated || '',
        _description: staging._description || ''
    });
}

// ===== DELETE /api/metadata/staging — 删除暂存章节 =====
function handleMetadataStagingDelete(req, res) {
    if (req.method === 'OPTIONS') {
        sendJSON(res, 204, {});
        return;
    }
    if (!checkAdminAuth(req)) {
        sendJSON(res, 401, { error: '未授权' });
        return;
    }
    var url = new URL(req.url, 'http://localhost:' + PORT);
    var chapterParam = url.searchParams.get('chapter');
    if (!chapterParam) {
        sendJSON(res, 400, { error: '缺少参数: chapter' });
        return;
    }
    var reviser = require('./api/_shared/metadata-reviser');
    var result = reviser.removeFromStaging(parseInt(chapterParam));
    if (result.ok) {
        sendJSON(res, 200, result);
    } else {
        sendJSON(res, 404, result);
    }
}

// ===== POST /api/tasks — 创建后台任务 =====
function handleTaskCreate(req, res) {
    if (req.method === 'OPTIONS') {
        sendJSON(res, 204, {});
        return;
    }
    if (!checkAdminAuth(req)) {
        sendJSON(res, 401, { error: '未授权' });
        return;
    }
    parseBody(req, function (err, body) {
        if (err) {
            sendJSON(res, 400, { error: '请求格式错误: ' + err.message });
            return;
        }
        var taskType = body.type;
        var chapterNum = body.chapter;
        var params = body.params || {};
        var opts = body.opts || {};

        if (!taskType) {
            sendJSON(res, 400, { error: '缺少必填字段: type' });
            return;
        }
        if (!chapterNum && taskType !== 'batch_generate') {
            sendJSON(res, 400, { error: '缺少必填字段: chapter' });
            return;
        }

        // 验证任务类型
        var validTypes = ['meta_revise', 'meta_generate', 'batch_generate', 'chapter_audit'];
        if (validTypes.indexOf(taskType) === -1) {
            sendJSON(res, 400, { error: '不支持的任务类型: ' + taskType + '。支持: ' + validTypes.join(', ') });
            return;
        }

        var taskId;
        if (taskType === 'batch_generate' && body.chapters && Array.isArray(body.chapters)) {
            // 批量任务：创建一个父任务 + 多个子任务
            taskId = taskManager.enqueue(taskManager.TASK_TYPES.BATCH_GENERATE, 0, {
                chapters: body.chapters,
                params: params
            }, {
                triggeredBy: body.triggered_by || 'admin',
                priority: opts.priority || 0
            });

            // 为每个章节创建子任务
            body.chapters.forEach(function (ch) {
                var subId = taskManager.enqueue(
                    taskManager.TASK_TYPES.META_REVISE,
                    ch,
                    params,
                    { parentTaskId: taskId, triggeredBy: body.triggered_by || 'admin' }
                );
                taskManager.addSubTask(taskId, subId);
            });
        } else {
            taskId = taskManager.enqueue(taskType, chapterNum, params, {
                triggeredBy: body.triggered_by || 'admin',
                priority: opts.priority || 0
            });
        }

        sendJSON(res, 201, { ok: true, task_id: taskId });
    });
}

// ===== GET /api/tasks — 查询任务列表/详情 =====
function handleTaskList(req, res) {
    if (req.method === 'OPTIONS') {
        sendJSON(res, 204, {});
        return;
    }
    if (!checkAdminAuth(req)) {
        sendJSON(res, 401, { error: '未授权' });
        return;
    }

    var url = new URL(req.url, 'http://localhost:' + PORT);
    var taskId = url.searchParams.get('id');

    // 单任务详情
    if (taskId) {
        var task = taskManager.getTask(taskId);
        if (!task) {
            sendJSON(res, 404, { error: '任务不存在' });
            return;
        }
        sendJSON(res, 200, task);
        return;
    }

    // 列表查询
    var opts = {};
    var typeParam = url.searchParams.get('type');
    var statusParam = url.searchParams.get('status');
    var chapterParam = url.searchParams.get('chapter');
    var limitParam = url.searchParams.get('limit');
    var offsetParam = url.searchParams.get('offset');

    if (typeParam) opts.type = typeParam;
    if (statusParam) opts.status = statusParam;
    if (chapterParam) opts.chapter = parseInt(chapterParam, 10);
    if (limitParam) opts.limit = parseInt(limitParam, 10);
    if (offsetParam) opts.offset = parseInt(offsetParam, 10);

    var result = taskManager.getAllTasks(opts);
    sendJSON(res, 200, result);
}

// ===== GET /api/tasks/stats — 任务统计 =====
function handleTaskStats(req, res) {
    if (req.method === 'OPTIONS') {
        sendJSON(res, 204, {});
        return;
    }
    if (!checkAdminAuth(req)) {
        sendJSON(res, 401, { error: '未授权' });
        return;
    }
    var stats = taskManager.getStats();
    sendJSON(res, 200, stats);
}

// ===== POST /api/tasks/cancel — 取消任务 =====
function handleTaskCancel(req, res) {
    if (req.method === 'OPTIONS') {
        sendJSON(res, 204, {});
        return;
    }
    if (!checkAdminAuth(req)) {
        sendJSON(res, 401, { error: '未授权' });
        return;
    }
    parseBody(req, function (err, body) {
        if (err) {
            sendJSON(res, 400, { error: '请求格式错误: ' + err.message });
            return;
        }
        var taskId = body.task_id;
        if (!taskId) {
            sendJSON(res, 400, { error: '缺少 task_id' });
            return;
        }
        var ok = taskManager.cancelTask(taskId);
        sendJSON(res, 200, { ok: ok, cancelled: ok });
    });
}

// ===== 创建 HTTP 服务器 =====
var server = http.createServer(function (req, res) {
    var url = new URL(req.url, 'http://localhost:' + PORT);
    var pathname = url.pathname;

    // /api/chat → 代理
    if (pathname === '/api/chat') {
        handleChatAPI(req, res);
        return;
    }

    // /api/upload-image → 反馈图片上传（飞书附件）
    if (pathname === '/api/upload-image') {
        handleUploadImageAPI(req, res);
        return;
    }

    // /api/family_chat → 亲子对话
    if (pathname === '/api/family_chat') {
        handleFamilyChatAPI(req, res);
        return;
    }

    // /api/strategy-audit → 对话策略审计（提出+探测，只读不整合）
    if (pathname === '/api/strategy-audit') {
        handleStrategyAuditAPI(req, res);
        return;
    }

    // ==========================================
    // 管理 API — /admin/api/* （需 ADMIN_TOKEN 认证）
    // ==========================================

    // /admin/api/tasks → 后台任务管理
    if (pathname === '/admin/api/tasks') {
        if (req.method === 'POST') {
            handleTaskCreate(req, res);
        } else if (req.method === 'GET') {
            handleTaskList(req, res);
        } else if (req.method === 'OPTIONS') {
            sendJSON(res, 204, {});
        } else {
            sendJSON(res, 405, { error: 'Method not allowed' });
        }
        return;
    }

    // /admin/api/tasks/stats → 任务统计
    if (pathname === '/admin/api/tasks/stats') {
        handleTaskStats(req, res);
        return;
    }

    // /admin/api/metadata/stats → 聚合统计（需认证）
    if (pathname === '/admin/api/metadata/stats') {
        if (req.method === 'OPTIONS') {
            sendJSON(res, 204, {});
            return;
        }
        if (!checkAdminAuth(req)) {
            sendJSON(res, 401, { error: '未授权' });
            return;
        }
        handleMetadataStats(req, res);
        return;
    }

    // /admin/api/tasks/cancel → 取消任务
    if (pathname === '/admin/api/tasks/cancel') {
        if (req.method === 'POST') {
            handleTaskCancel(req, res);
        } else if (req.method === 'OPTIONS') {
            sendJSON(res, 204, {});
        } else {
            sendJSON(res, 405, { error: 'Method not allowed' });
        }
        return;
    }

    // /admin/api/metadata → 更新/删除（写操作需认证）
    if (pathname === '/admin/api/metadata') {
        if (req.method === 'PUT') {
            handleMetadataUpdate(req, res);
        } else if (req.method === 'DELETE') {
            handleMetadataDelete(req, res);
        } else if (req.method === 'OPTIONS') {
            sendJSON(res, 204, {});
        } else {
            sendJSON(res, 405, { error: 'Method not allowed' });
        }
        return;
    }

    // /admin/api/metadata/sync → 同步暂存区到生产
    if (pathname === '/admin/api/metadata/sync') {
        if (req.method === 'POST') {
            handleMetadataSync(req, res);
        } else if (req.method === 'OPTIONS') {
            sendJSON(res, 204, {});
        } else {
            sendJSON(res, 405, { error: 'Method not allowed' });
        }
        return;
    }

    // /admin/api/metadata/staging → 查看/删除暂存区数据
    if (pathname === '/admin/api/metadata/staging') {
        if (req.method === 'DELETE') {
            handleMetadataStagingDelete(req, res);
        } else {
            handleMetadataStaging(req, res);
        }
        return;
    }

    // ==========================================
    // 公开 API — /api/* （无需认证）
    // ==========================================

    // /api/family_progress → 学习进度同步（Phase 2 预留）
    if (pathname === '/api/family_progress') {
        handleFamilyProgressAPI(req, res);
        return;
    }

    // ── 旧管理路径 → 重定向到 /admin/api/*（向后兼容）──
    if (pathname === '/api/tasks') {
        res.writeHead(308, { 'Location': '/admin/api/tasks', 'Access-Control-Allow-Origin': '*' });
        res.end();
        return;
    }
    if (pathname === '/api/tasks/stats') {
        res.writeHead(301, { 'Location': '/admin/api/tasks/stats', 'Access-Control-Allow-Origin': '*' });
        res.end();
        return;
    }
    if (pathname === '/api/tasks/cancel') {
        res.writeHead(308, { 'Location': '/admin/api/tasks/cancel', 'Access-Control-Allow-Origin': '*' });
        res.end();
        return;
    }
    if (pathname === '/api/metadata/sync') {
        res.writeHead(308, { 'Location': '/admin/api/metadata/sync', 'Access-Control-Allow-Origin': '*' });
        res.end();
        return;
    }
    if (pathname === '/api/metadata/staging') {
        var stagingCode = (req.method === 'DELETE') ? 308 : 301;
        res.writeHead(stagingCode, { 'Location': '/admin/api/metadata/staging', 'Access-Control-Allow-Origin': '*' });
        res.end();
        return;
    }

    // /api/metadata/version → 版本信息（无需认证）
    if (pathname === '/api/metadata/version') {
        handleMetadataVersion(req, res);
        return;
    }

    // /api/metadata/stats → 重定向到管理端点
    if (pathname === '/api/metadata/stats') {
        res.writeHead(301, { 'Location': '/admin/api/metadata/stats', 'Access-Control-Allow-Origin': '*' });
        res.end();
        return;
    }

    // /api/metadata → 公开：仅保留 GET（列表/详情）；写操作已迁移到 /admin/api/metadata
    if (pathname === '/api/metadata') {
        if (req.method === 'GET') {
            handleMetadataList(req, res);
        } else if (req.method === 'PUT' || req.method === 'DELETE') {
            res.writeHead(308, { 'Location': '/admin/api/metadata', 'Access-Control-Allow-Origin': '*' });
            res.end();
        } else if (req.method === 'OPTIONS') {
            sendJSON(res, 204, {});
        } else {
            sendJSON(res, 405, { error: 'Method not allowed' });
        }
        return;
    }

    // 其他 → 静态文件
    if (pathname === '/') {
        pathname = '/index.html';
    }
    serveStatic(res, pathname);
});

server.listen(PORT, function () {
    console.log('');
    console.log('  \x1b[36m慧惠 · 道德经知识库 — 本地开发服务器\x1b[0m');
    console.log('  \x1b[2m──────────────────────────────────────────\x1b[0m');
    console.log('  地址: \x1b[1mhttp://localhost:' + PORT + '\x1b[0m');
    console.log('');

    if (!DEEPSEEK_API_KEY) {
        console.log('  \x1b[33m⚠ 未检测到 DEEPSEEK_API_KEY 环境变量\x1b[0m');
        console.log('  \x1b[33m  聊天功能将不可用。请按以下步骤配置：\x1b[0m');
        console.log('');
        console.log('  \x1b[2m  1. 复制 .env.example → .env\x1b[0m');
        console.log('  \x1b[2m  2. 在 .env 中填入你的 DeepSeek API Key\x1b[0m');
        console.log('  \x1b[2m  3. 重启服务器\x1b[0m');
        console.log('');
    } else {
        var masked = DEEPSEEK_API_KEY.substring(0, 6) + '...' + DEEPSEEK_API_KEY.substring(DEEPSEEK_API_KEY.length - 4);
        console.log('  \x1b[32m✓ DEEPSEEK_API_KEY 已配置 (' + masked + ')\x1b[0m');
        console.log('');
    }

    // ═══ 初始化后台任务系统 ═══
    (function initTaskSystem() {
        // 初始化任务管理器（启用持久化）
        taskManager.init({ maxConcurrent: 2, maxRetries: 3 });
        taskManager.enablePersistence();

        // ═══ 通过 HTTP 调用独立修订服务（解耦） ═══
        /**
         * 调用独立修订服务的 HTTP 请求
         * @param {number} chapterNum
         * @returns {Promise<object>}
         */
        function callReviserService(chapterNum) {
            return new Promise(function (resolve, reject) {
                var httpModule = require('http');
                var body = JSON.stringify({ chapter: chapterNum });
                var req = httpModule.request({
                    hostname: '127.0.0.1',
                    port: REVISER_PORT,
                    path: '/revise',
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'Content-Length': Buffer.byteLength(body)
                    },
                    timeout: 120000
                }, function (resp) {
                    var chunks = [];
                    resp.on('data', function (c) { chunks.push(c); });
                    resp.on('end', function () {
                        try {
                            var data = JSON.parse(Buffer.concat(chunks).toString());
                            if (resp.statusCode === 200 && data.ok) {
                                resolve(data.result);
                            } else {
                                reject(new Error((data.error || '修订服务返回错误') + ' (HTTP ' + resp.statusCode + ')'));
                            }
                        } catch (e) {
                            reject(new Error('修订服务响应解析失败: ' + e.message));
                        }
                    });
                });
                req.on('error', function (err) {
                    reject(new Error('无法连接到修订服务 (端口:' + REVISER_PORT + '): ' + err.message +
                        '。请确保已启动: node scripts/reviser-service.js'));
                });
                req.on('timeout', function () {
                    req.destroy();
                    reject(new Error('修订服务响应超时'));
                });
                req.write(body);
                req.end();
            });
        }

        // 注册任务处理器：meta_revise
        taskManager.registerHandler(taskManager.TASK_TYPES.META_REVISE, function (task) {
            return callReviserService(task.chapter)
                .then(function (result) {
                    console.log('[task-handler] meta_revise OK: 第' + task.chapter + '章');
                    return result;
                });
        });

        // 注册任务处理器：batch_generate
        taskManager.registerHandler(taskManager.TASK_TYPES.BATCH_GENERATE, function (task) {
            return Promise.resolve({
                chapters: task.params.chapters || [],
                subTasks: task.subTasks || [],
                message: '子任务已分配，等待执行'
            });
        });

        // 注册任务处理器：meta_generate
        taskManager.registerHandler(taskManager.TASK_TYPES.META_GENERATE, function (task) {
            return callReviserService(task.chapter)
                .then(function (result) {
                    console.log('[task-handler] meta_generate OK: 第' + task.chapter + '章');
                    return result;
                });
        });

        // 事件
        taskManager.on('completed', function (task) {
            if (task.type === taskManager.TASK_TYPES.META_REVISE ||
                task.type === taskManager.TASK_TYPES.META_GENERATE) {
                console.log('[task-system] 第 ' + task.chapter + ' 章修订任务已完成（暂存区）');
            }
        });

        taskManager.on('failed', function (task) {
            console.error('[task-system] 第 ' + (task.chapter || '?') + ' 章任务最终失败: ' + (task.error || ''));
        });

        console.log('  \x1b[2m✓ 后台任务系统已就绪 → 修订服务端口: ' + REVISER_PORT + '\x1b[0m');
    })();
});

// 优雅退出
process.on('SIGINT', function () {
    console.log('\n  服务器已关闭。');
    process.exit(0);
});
