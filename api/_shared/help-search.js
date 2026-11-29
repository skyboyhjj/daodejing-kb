/**
 * 网站使用手册检索 — 规范定义
 * 用于「使用帮助页 / 聊天」的 RAG 检索：将用户问题匹配到手册分节。
 * 使用者：functions/api/chat.js（ESM）、api/chat.js（ESM）。
 * server.js（CommonJS）使用内联副本，见 server.js 内 helpSearchManual。
 *
 * 优化（v2）：停用词过滤 + 同义词扩展 + 标题加权，提升口语化长句召回与精度。
 */
import manual from '../../data/help-manual.json' with { type: 'json' };

// ===== 停用词（口语化虚词/语气词，匹配前剔除，降低长句噪声）=====
const STOPWORDS = [
  // 多字口语虚词/客套（安全）
  '我们', '你们', '他们', '她们', '它们',
  '怎么', '怎样', '怎么样', '如何', '什么', '为什么', '为啥', '知道',
  '请问', '麻烦', '帮忙', '谢谢', '你好',
  '想要', '可以', '能够', '应该', '需要', '希望', '打算',
  '一下', '给我', '告诉', '变成',
  '这个', '那个', '这些', '那些', '关于', '还有', '以及',
  // 安全单字（人称 + 句末语气 + 常见虚词，均不构成域内关键词的子串）
  '我', '你', '他', '她', '它',
  '的', '了', '吗', '呢', '啊', '吧', '呀', '哦', '嗯', '嘛', '咯',
  '是', '有', '在', '和', '与', '或', '就', '都', '还', '很', '太', '这', '那', '个',
  '想', '要', '能', '会'
];

// 按长度降序排列，先替换长词避免子串误删（如「怎么样」先于「怎么」）
const STOPWORDS_SORTED = STOPWORDS.slice().sort(function (a, b) { return b.length - a.length; });

// ===== 同义词（口语化/近义 → 规范关键词，规范词见 help-manual.json 各节 keywords）=====
const SYNONYM_MAP = {
  // 搜索类
  '搜': '搜索', '查': '搜索', '检索': '搜索', '查找': '搜索',
  // 层级类
  '难度': '层级', '深度': '层级', '档': '层级', '档位': '层级',
  // 儿童类
  '小孩': '儿童', '娃': '儿童', '宝贝': '儿童', '孩子': '儿童', '小朋友': '儿童',
  // 聊天类
  '提问': '聊天', '对话': '聊天', '请教': '聊天', '问答': '聊天',
  // 报错类
  '出错': '报错', '出问题': '报错', '坏了': '报错', '故障': '报错', '不能用': '报错',
  // 建议类
  '意见': '建议',
  // 成长类
  '进步': '成长', '升级': '成长', '阶段': '成长',
  // 切换类
  '换': '切换', '改': '切换', '变换': '切换', '更换': '切换',
  // 使用类
  '用': '使用', '操作': '使用', '怎么用': '使用', '用法': '使用',
  // 读解类
  '解读': '读解', '释义': '读解', '读法': '读解'
};

// 去掉标点、空白并转小写
function normalize(text) {
  return String(text || '').replace(/[\s，。！？、,.!?：:；;（）()【】\[\]""'']/g, '').toLowerCase();
}

// 剔除停用词
function removeStopwords(text) {
  var s = normalize(text);
  for (var i = 0; i < STOPWORDS_SORTED.length; i++) {
    s = s.split(STOPWORDS_SORTED[i]).join('');
  }
  return s;
}

// 生成字符 bigram（中文无空格分词，用二元组做模糊匹配）
function bigrams(text) {
  var s = normalize(text);
  var out = [];
  for (var i = 0; i < s.length - 1; i++) {
    out.push(s.substring(i, i + 2));
  }
  return out;
}

// 关键词扩展：返回关键词及其口语化同义变体
function expandKeyword(keyword) {
  var norm = normalize(keyword);
  var variants = [norm];
  for (var colloquial in SYNONYM_MAP) {
    if (normalize(SYNONYM_MAP[colloquial]) === norm) {
      var v = normalize(colloquial);
      if (variants.indexOf(v) === -1) variants.push(v);
    }
  }
  return variants;
}

function scoreSection(section, qClean, qBigrams) {
  var score = 0;
  var title = normalize(section.title);
  var body = normalize(section.body);
  var keywords = section.keywords || [];

  // 1. 关键词命中（含同义词扩展），标题中命中权重更高
  for (var i = 0; i < keywords.length; i++) {
    var variants = expandKeyword(keywords[i]);
    var matched = false;
    for (var v = 0; v < variants.length; v++) {
      if (variants[v] && qClean.indexOf(variants[v]) !== -1) { matched = true; break; }
    }
    if (matched) {
      if (title.indexOf(normalize(keywords[i])) !== -1) score += 12;
      else score += 8;
    }
  }

  // 2. 标题整句命中（主题最强信号）
  if (title && qClean.indexOf(title) !== -1) score += 20;

  // 3. bigram 重叠（模糊兜底）
  for (var j = 0; j < qBigrams.length; j++) {
    if (title.indexOf(qBigrams[j]) !== -1) score += 3;
    else if (body.indexOf(qBigrams[j]) !== -1) score += 1;
  }

  return score;
}

/**
 * 检索手册分节
 * @param {string} query 用户问题
 * @param {number} limit 返回条数（默认 3）
 * @returns {Array<{id,title,body,url,score}>}
 */
export function searchHelpManual(query, limit) {
  var qClean = removeStopwords(query);
  var qBigrams = bigrams(qClean);
  var sections = (manual && manual.sections) || [];
  limit = limit || 3;

  var scored = [];
  for (var i = 0; i < sections.length; i++) {
    var s = sections[i];
    var sc = scoreSection(s, qClean, qBigrams);
    if (sc > 0) {
      scored.push({ id: s.id, title: s.title, body: s.body, url: s.url || '', score: sc });
    }
  }
  scored.sort(function (a, b) { return b.score - a.score; });
  return scored.slice(0, limit);
}

export function getAllManualSections() {
  return (manual && manual.sections) || [];
}
