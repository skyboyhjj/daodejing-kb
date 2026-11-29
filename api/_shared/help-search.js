/**
 * 网站使用手册检索 — 规范定义
 * 用于「使用帮助页 / 聊天」的 RAG 检索：将用户问题匹配到手册分节。
 * 使用者：functions/api/chat.js（ESM）、api/chat.js（ESM）。
 * server.js（CommonJS）使用内联副本，见 server.js 内 helpSearchManual。
 *
 * 检索配置（停用词/同义词/权重）外部化到 data/rag-config.json，
 * 支持领域（Domain）+ 语境（Context）分层，实现无代码动态更新。
 */
import manual from '../../data/help-manual.json' with { type: 'json' };
import ragConfig from '../../data/rag-config.json' with { type: 'json' };

// 兜底默认权重（配置缺失时）
const DEFAULT_WEIGHTS = { keywordTitle: 12, keywordBody: 8, titleExact: 20, bigramTitle: 3, bigramBody: 1 };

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

// 解析领域 + 语境，合并出有效配置（领域默认 → 语境覆盖）
function resolveConfig(domainId, contextId) {
  var domains = (ragConfig && ragConfig.domains) || {};
  var domain = domains[domainId || (ragConfig && ragConfig.defaultDomain)] || {};
  var cfg = {
    stopwords: (domain.stopwords || []).slice(),
    synonyms: Object.assign({}, domain.synonyms || {}),
    weights: Object.assign({}, DEFAULT_WEIGHTS, domain.weights || {})
  };
  if (contextId && domain.contexts && domain.contexts[contextId]) {
    var ctx = domain.contexts[contextId];
    if (ctx.stopwords) cfg.stopwords = ctx.stopwords.slice();
    if (ctx.synonyms) cfg.synonyms = Object.assign({}, cfg.synonyms, ctx.synonyms);
    if (ctx.weights) cfg.weights = Object.assign({}, cfg.weights, ctx.weights);
  }
  return cfg;
}

// 剔除停用词（长词优先，避免子串误删）
function removeStopwords(text, stopwords) {
  var s = normalize(text);
  var sorted = stopwords.slice().sort(function (a, b) { return b.length - a.length; });
  for (var i = 0; i < sorted.length; i++) {
    s = s.split(sorted[i]).join('');
  }
  return s;
}

// 关键词扩展：返回关键词及其口语化同义变体
function expandKeyword(keyword, synonyms) {
  var norm = normalize(keyword);
  var variants = [norm];
  for (var colloquial in synonyms) {
    if (normalize(synonyms[colloquial]) === norm) {
      var v = normalize(colloquial);
      if (variants.indexOf(v) === -1) variants.push(v);
    }
  }
  return variants;
}

function scoreSection(section, qClean, qBigrams, cfg) {
  var W = cfg.weights;
  var score = 0;
  var title = normalize(section.title);
  var body = normalize(section.body);
  var keywords = section.keywords || [];

  // 1. 关键词命中（含同义词扩展），标题中命中权重更高
  for (var i = 0; i < keywords.length; i++) {
    var variants = expandKeyword(keywords[i], cfg.synonyms);
    var matched = false;
    for (var v = 0; v < variants.length; v++) {
      if (variants[v] && qClean.indexOf(variants[v]) !== -1) { matched = true; break; }
    }
    if (matched) {
      if (title.indexOf(normalize(keywords[i])) !== -1) score += W.keywordTitle;
      else score += W.keywordBody;
    }
  }

  // 2. 标题整句命中（主题最强信号）
  if (title && qClean.indexOf(title) !== -1) score += W.titleExact;

  // 3. bigram 重叠（模糊兜底）
  for (var j = 0; j < qBigrams.length; j++) {
    if (title.indexOf(qBigrams[j]) !== -1) score += W.bigramTitle;
    else if (body.indexOf(qBigrams[j]) !== -1) score += W.bigramBody;
  }

  return score;
}

/**
 * 检索手册分节
 * @param {string} query 用户问题
 * @param {number} limit 返回条数（默认 3）
 * @param {string} domainId 领域 ID（默认取配置的 defaultDomain）
 * @param {string} contextId 语境 ID（可选）
 * @returns {Array<{id,title,body,url,score}>}
 */
export function searchHelpManual(query, limit, domainId, contextId) {
  var cfg = resolveConfig(domainId, contextId);
  var qClean = removeStopwords(query, cfg.stopwords);
  var qBigrams = bigrams(qClean);
  var sections = (manual && manual.sections) || [];
  limit = limit || 3;

  var scored = [];
  for (var i = 0; i < sections.length; i++) {
    var s = sections[i];
    var sc = scoreSection(s, qClean, qBigrams, cfg);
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

// 导出配置读取函数，供管理页/调试复用
export function getRagConfig() {
  return ragConfig || { domains: {} };
}
