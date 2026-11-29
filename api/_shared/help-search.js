/**
 * 网站使用手册检索 — 规范定义
 * 用于「使用帮助页 / 聊天」的 RAG 检索：将用户问题匹配到手册分节。
 * 使用者：functions/api/chat.js（ESM）、api/chat.js（ESM）。
 * server.js（CommonJS）使用内联副本，见 server.js 内 helpSearchManual。
 */
import manual from '../../data/help-manual.json';

// 去掉标点、空白并转小写
function normalize(text) {
  return String(text || '').replace(/[\s，。！？、,.!?：:；;（）()【】\[\]""'']/g, '').toLowerCase();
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

function scoreSection(section, qNorm, qBigrams) {
  var score = 0;
  var title = normalize(section.title);
  var body = normalize(section.body);
  var keywords = (section.keywords || []);

  // 关键词命中（最高权重，关键词是精心挑选的）
  for (var i = 0; i < keywords.length; i++) {
    var kw = normalize(keywords[i]);
    if (kw && qNorm.indexOf(kw) !== -1) score += 10;
  }
  // 标题整体命中
  if (title && qNorm.indexOf(title) !== -1) score += 15;
  // 查询 bigram 与标题/正文重叠
  for (var j = 0; j < qBigrams.length; j++) {
    if (title.indexOf(qBigrams[j]) !== -1) score += 4;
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
  var qNorm = normalize(query);
  var qBigrams = bigrams(query);
  var sections = (manual && manual.sections) || [];
  limit = limit || 3;

  var scored = [];
  for (var i = 0; i < sections.length; i++) {
    var s = sections[i];
    var sc = scoreSection(s, qNorm, qBigrams);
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
