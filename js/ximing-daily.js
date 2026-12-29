/* 每日袭明 · 阶段 1 渲染层（双卡配对）
   数据：window.__DAILY__（由内容仓 tools/gen_daily.py --js 生成，首屏直出、无 fetch）
   边界：不碰 canvases/original，只渲染；存疑/笔记仅 localStorage（版本化键），不上传 */
(function () {
  "use strict";

  var doc = window.__DAILY__;
  var mount = document.getElementById("ximing-daily");
  if (!mount) return;
  if (!doc || !doc.dao || !doc.lun) return; // 数据缺失则不渲染，页面其余部分不受影响

  var STORE = "ximing:v1:" + (doc.date || "unknown");
  var QUAD_TPL = {
    "找差距": "这两条都在说 {{tag}}，我的言行离这个标准差在哪一步？",
    "找差异": "道家说 {{dao}}，儒家落在 {{lun}}，我更缺哪一种？",
    "找达变": "从知道到做到，今天最小的一步是什么？",
    "找自己": "哪一句戳到我近期处境？写 1 句即可。"
  };

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function short(s, n) {
    var t = String(s || "").replace(/[「」『』]/g, "");
    return t.length > n ? t.slice(0, n) + "…" : t;
  }
  function tagOf(item, reason) {
    var m = /共现标签：(.+)$/.exec(reason || "");
    if (m) return m[1].split("、").slice(0, 2).join("、");
    var t = (item && item.tags) || [];
    return t.slice(0, 2).join("、") || "这一句";
  }
  function tip(q, dao, lun, reason) {
    var tpl = QUAD_TPL[q] || QUAD_TPL["找自己"];
    return tpl
      .replace("{{tag}}", tagOf(dao, reason))
      .replace("{{dao}}", "「" + short(dao.original, 11) + "」")
      .replace("{{lun}}", "「" + short(lun.original, 11) + "」");
  }
  function card(item, canon) {
    var name = canon === "daodejing" ? "道德经" : "论语";
    var h = '<article class="ximing-card" data-canon="' + canon + '">';
    h += '<div class="ximing-src">' + name + " · " + esc(item.chapter || item.id) + "</div>";
    h += '<p class="ximing-origin">' + esc(item.original) + "</p>";
    if (item.plain) h += '<p class="ximing-plain"><span class="ximing-lbl">白话</span>' + esc(item.plain) +
      (item.plain_truncated ? '<span class="ximing-cut">已节选</span>' : "") + "</p>";
    if (item.insight) h += '<p class="ximing-insight"><span class="ximing-lbl">引申</span>' + esc(item.insight) + "</p>";
    if (item.doubt) h += '<div class="ximing-doubt">存疑：' + esc(item.doubt) + "</div>";
    return h + "</article>";
  }

  var q = doc.quadrant || "找自己";
  var c = doc.content && doc.content.gap ? doc.content : null;   // 有已审四段才渲染
  var html = "";
  html += '<div class="ximing-head"><h2>每日袭明</h2>' +
    (doc.source === "active" ? '<span class="ximing-reviewed">已审核</span>' : "") +
    '<span class="ximing-date">' + esc(doc.date) + "</span></div>";
  html += '<div class="ximing-quad"><span class="ximing-badge" data-q="' + esc(q) + '">' + esc(q) + "</span>";
  if (!c) html += '<p class="ximing-tip">' + esc(tip(q, doc.dao, doc.lun, doc.reason)) + "</p>";
  html += "</div>";
  html += '<div class="ximing-cards">';
  html += card(doc.dao, "daodejing");
  if (doc.reason && doc.reason.indexOf("无共现标签") !== 0) html += '<div class="ximing-reason">' + esc(doc.reason) + "</div>";
  html += card(doc.lun, "lunyu");
  html += "</div>";
  if (c) {
    var df = c.diff || {}, jb = c.jing_bian || {};
    html += '<div class="ximing-interp">';
    if (c.gap) html += '<div class="ximing-seg"><span class="ximing-lbl">找差距</span>' + esc(c.gap) + "</div>";
    if (df.text) html += '<div class="ximing-seg"><span class="ximing-lbl">找差异</span>' + esc(df.text) + "</div>";
    if (jb.jing) html += '<div class="ximing-seg"><span class="ximing-lbl">经</span>' + esc(jb.jing) + "</div>";
    if (jb.bian) html += '<div class="ximing-seg"><span class="ximing-lbl">变</span>' + esc(jb.bian) + "</div>";
    if (c.question) html += '<div class="ximing-seg ximing-q"><span class="ximing-lbl">今日一问</span>' + esc(c.question) + "</div>";
    if (c.doubt) html += '<div class="ximing-doubt">存疑：' + esc(c.doubt) + "</div>";
    html += "</div>";
  }
  html += '<div class="ximing-actions">';
  html += '<textarea id="ximing-note" placeholder="今日一得……可以只写半句，也可以留空。"></textarea>';
  html += '<div class="ximing-btns">';
  html += '<button class="ximing-keep" id="ximing-keep" type="button">记下这一得</button>';
  html += '<button class="ximing-doubtbtn" id="ximing-doubt" type="button">说不出，存疑</button>';
  html += "</div>";
  html += '<p class="ximing-hint">仅本机保存 · 不上传、不统计、不显示连续天数</p>';
  html += "</div>";

  mount.innerHTML = html;
  mount.hidden = true;                       // 默认折叠：首页只显示入口链接

  var wrap = document.getElementById("ximing-entry-wrap");
  var entry = document.getElementById("ximing-entry");
  if (wrap && entry) {
    wrap.hidden = false;                     // 有当日数据才露出入口
    entry.addEventListener("click", function () {
      var open = entry.getAttribute("aria-expanded") === "true";
      entry.setAttribute("aria-expanded", open ? "false" : "true");
      mount.hidden = open;
    });
  }

  var note = document.getElementById("ximing-note");
  var toastEl = document.createElement("div");
  toastEl.className = "ximing-toast";
  document.body.appendChild(toastEl);
  var toastTimer = null;
  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add("show");
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.remove("show"); }, 1600);
  }
  function save(key, value) {
    try { localStorage.setItem(STORE + ":" + key, JSON.stringify({ text: value, ts: Date.now() })); }
    catch (e) { /* 隐私模式等写入失败：静默，不打断阅读 */ }
  }
  function load(key) {
    try {
      var raw = localStorage.getItem(STORE + ":" + key);
      return raw ? (JSON.parse(raw).text || "") : "";
    } catch (e) { return ""; }
  }

  note.value = load("note");
  document.getElementById("ximing-keep").addEventListener("click", function () {
    var v = note.value.trim();
    save("note", v);
    toast(v ? "已记下 · 仅存本机" : "留空也很好 · 今天到此为止");
  });
  document.getElementById("ximing-doubt").addEventListener("click", function () {
    save("doubt", note.value.trim());
    toast("已存入「存疑」· 仅存本机 · 说不出不丢人");
  });
})();
