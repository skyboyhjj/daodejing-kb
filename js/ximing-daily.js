/* 每日袭明 · 弹窗渲染层
   数据：window.__DAILY__（内容仓 tools/daily_publish.py 生成，首屏直出、无 fetch）
   版式：对齐《每日袭明_原型.html》——同一时刻只显示一部经典，右上角按钮切换对读
   边界：不碰 canvases/original；笔记仅 localStorage（版本化键），不上传 */
(function () {
  "use strict";

  var doc = window.__DAILY__;
  var mount = document.getElementById("ximing-daily");
  var wrap = document.getElementById("ximing-entry-wrap");
  var entry = document.getElementById("ximing-entry");
  if (!mount || !doc || !doc.dao || !doc.lun) return;

  var STORE = "ximing:v1:" + (doc.date || "unknown");
  var canon = "daodejing";                 // 默认显示道德经；点「论语对读」才切到论语
  var lastFocus = null;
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
  function tip(q, d, l, reason) {
    var tpl = QUAD_TPL[q] || QUAD_TPL["找自己"];
    return tpl.replace("{{tag}}", tagOf(d, reason))
      .replace("{{dao}}", "「" + short(d.original, 11) + "」")
      .replace("{{lun}}", "「" + short(l.original, 11) + "」");
  }

  /* 底本：从 item.source 抽「原文据…」后的底本名，完整句挂 title */
  function editionOf(item) {
    var m = /原文据([^（(；;]+)/.exec((item && item.source) || "");
    return m ? m[1].trim() : "";
  }
  /* 白话：超过 40 字按前端截断（优先在句读处断）并标记「已节选」（不改数据原文） */
  function plainOf(item) {
    var t = String(item.plain || ""), max = 40;
    if (t.length <= max) return { text: t, cut: !!item.plain_truncated };
    var head = t.slice(0, max);
    var m = Math.max(head.lastIndexOf("。"), head.lastIndexOf("；"), head.lastIndexOf("，"));
    var cut = m >= 12 ? m + 1 : max;
    return { text: t.slice(0, cut) + "…", cut: true };
  }

  /* ── 单部经典的正文（道：白话 + 慧惠说；儒：白话 + 义理·后人引申 + 存疑） ── */
  function canonBlock() {
    var isDao = canon === "daodejing";
    var item = isDao ? doc.dao : doc.lun;
    var ed = editionOf(item);
    var h = "";
    h += '<p class="ximing-src">' + (isDao ? "道德经" : "论语") + " · " + esc(item.chapter || item.id) +
      (ed ? '<span class="ximing-edition" title="' + esc(item.source) + '">' + esc(ed) + "</span>" : "") + "</p>";
    h += '<p class="ximing-origin">' + esc(item.original) + "</p>";
    if (item.plain) {
      var pl = plainOf(item);
      h += '<p class="ximing-seg"><span class="ximing-pill"' + (isDao ? "" : ' data-canon="lunyu"') + ">白话</span>" +
        esc(pl.text) + (pl.cut ? '<span class="ximing-cut">已节选</span>' : "") +
        (pl.cut && isDao
          ? '<a class="ximing-full" href="chapters/' + esc(String(item.id)) + '.html" target="_blank" rel="noopener">完整读解 →</a>'
          : "") + "</p>";
    }
    if (isDao) {
      if (item.insight) {
        h += '<p class="ximing-seg"><span class="ximing-pill">慧惠说</span>' + esc(item.insight) + "</p>";
      }
    } else {
      if (item.insight) {
        h += '<p class="ximing-seg"><span class="ximing-pill" data-canon="lunyu">义理 · 后人引申</span>' + esc(item.insight) + "</p>";
      }
      if (item.doubt) h += '<div class="ximing-doubt">存疑：' + esc(item.doubt) + "</div>";
    }
    return h;
  }

  /* ── 已审四段（对读层面的整体内容，两种视图下都显示） ── */
  function interpBlock(c) {
    var df = c.diff || {}, jb = c.jing_bian || {};
    var h = '<div class="ximing-interp">';
    if (c.gap) h += '<div class="ximing-seg"><span class="ximing-pill">找差距</span>' + esc(c.gap) + "</div>";
    // 找差异必须两侧同看：仅在「论语对读」视图显示
    if (df.text && canon === "lunyu") h += '<div class="ximing-seg"><span class="ximing-pill">找差异</span>' + esc(df.text) + "</div>";
    if (jb.jing) h += '<div class="ximing-seg"><span class="ximing-pill">经</span>' + esc(jb.jing) + "</div>";
    if (jb.bian) h += '<div class="ximing-seg"><span class="ximing-pill">变</span>' + esc(jb.bian) + "</div>";
    if (c.doubt) h += '<div class="ximing-doubt">存疑：' + esc(c.doubt) + "</div>";
    return h + "</div>";
  }

  var q = doc.quadrant || "找自己";
  var c = doc.content && doc.content.gap ? doc.content : null;

  function bodyHTML() {
    var h = "";
    h += canonBlock();
    if (c) h += interpBlock(c);
    h += '<hr class="ximing-divider">';
    h += '<p class="ximing-ask"><b>今日一问 · </b>' +
      esc(c && c.question ? c.question : tip(q, doc.dao, doc.lun, doc.reason)) + "</p>";
    h += '<div class="ximing-actions">';
    h += '<textarea id="ximing-note" placeholder="今日一得……仅存本机，不上传"></textarea>';
    h += '<div class="ximing-btns">';
    h += '<button class="ximing-keep" id="ximing-keep" type="button">记下这一得</button>';
    h += '<button class="ximing-doubtbtn" id="ximing-doubt" type="button">说不出，存疑</button>';
    h += "</div>";
    h += '<p class="ximing-privacy">仅存本机 · 不上传 · <button class="ximing-clear" id="ximing-clear" type="button">清空本机记录</button></p>';
    h += "</div>";
    return h;
  }

  /* ── 弹窗骨架 ── */
  mount.removeAttribute("hidden");
  mount.className = "ximing-modal";
  mount.setAttribute("role", "dialog");
  mount.setAttribute("aria-modal", "true");
  mount.setAttribute("aria-label", "每日袭明 " + (doc.date || "") + " 详情");
  mount.innerHTML =
    '<div class="ximing-mask" data-close="1"></div>' +
    '<div class="ximing-dialog">' +
      '<div class="ximing-dlg-head">' +
        '<span class="ximing-dlg-title">每日袭明 · ' + esc(doc.date || "") + "</span>" +
        '<button class="ximing-switch" id="ximing-switch" type="button">论语对读</button>' +
        '<button class="ximing-close" id="ximing-close" type="button" aria-label="关闭">✕</button>' +
      "</div>" +
      '<div class="ximing-dlg-body" id="ximing-body"></div>' +
    "</div>";

  var body = document.getElementById("ximing-body");
  var switchBtn = document.getElementById("ximing-switch");
  var dlgEl = mount.querySelector(".ximing-dialog");   // 滚动容器：结构固定，缓存一次

  function paint() {
    body.innerHTML = bodyHTML();
    // 按钮文字即无障碍名称（不另加 aria-label，避免读屏播报与可见文字不一致）
    switchBtn.textContent = canon === "daodejing" ? "论语对读" : "道德经对读";
    bindNote();
  }

  var noteEl = null, toastEl = null, toastTimer = null;
  function toast(msg) {
    if (!toastEl) {
      toastEl = document.createElement("div");
      toastEl.className = "ximing-toast";
      document.body.appendChild(toastEl);
    }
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
  function bindNote() {
    noteEl = document.getElementById("ximing-note");
    if (!noteEl) return;
    noteEl.value = load("note");
    document.getElementById("ximing-keep").addEventListener("click", function () {
      var v = noteEl.value.trim();
      save("note", v);
      toast(v ? "已记下 · 仅存本机" : "留空也很好 · 今天到此为止");
    });
    document.getElementById("ximing-doubt").addEventListener("click", function () {
      save("doubt", noteEl.value.trim());
      toast("已存入「存疑」· 仅存本机 · 说不出不丢人");
    });
    document.getElementById("ximing-clear").addEventListener("click", function () {
      try {
        localStorage.removeItem(STORE + ":note");
        localStorage.removeItem(STORE + ":doubt");
      } catch (e) { /* 隐私模式：忽略 */ }
      noteEl.value = "";
      toast("已清空本机记录");
    });
  }

  /* ── 开关与滚动锁 ── */
  var scrollY = 0;
  /* 两侧各自记住滚动位置：切走时保存、切回时恢复；首次进入某侧为 0 */
  var scrollMemo = { daodejing: 0, lunyu: 0 };
  function dialogEl() { return dlgEl; }
  /* 实时记录当前这一侧读到哪儿：不依赖点击瞬间读取，避免时序问题。
     恢复滚动期间（restoring）忽略 scroll 事件，否则重建内容时的归零会覆盖记忆值。 */
  var restoring = false;
  if (dlgEl) {
    dlgEl.addEventListener("scroll", function () {
      if (!restoring) scrollMemo[canon] = dlgEl.scrollTop;
    }, { passive: true });
  }
  function setDialogScroll(top) {
    restoring = true;
    function apply() {
      var d = dialogEl();
      if (!d) return;
      d.style.scrollBehavior = "auto";
      d.scrollTop = top;
    }
    apply();
    requestAnimationFrame(apply);
    requestAnimationFrame(function () { requestAnimationFrame(apply); });
    /* 解锁窗口要覆盖「内容重建 → 布局完成 → 归零事件」全过程，慢网络下可能远超 200ms */
    setTimeout(function () { apply(); }, 200);
    setTimeout(function () { apply(); restoring = false; }, 600);
  }
  function lock() {
    scrollY = window.scrollY || window.pageYOffset || 0;
    document.body.style.position = "fixed";
    document.body.style.top = -scrollY + "px";
    document.body.style.left = "0";
    document.body.style.right = "0";
    document.body.style.width = "100%";
  }
  function unlock() {
    document.body.style.position = "";
    document.body.style.top = "";
    document.body.style.left = "";
    document.body.style.right = "";
    document.body.style.width = "";
    window.scrollTo(0, scrollY);
  }
  function open() {
    lastFocus = entry || null;
    scrollMemo = { daodejing: 0, lunyu: 0 };   // 每次打开都从各自顶部开始
    paint();
    setDialogScroll(0);
    mount.classList.add("open");
    lock();
    entry && entry.setAttribute("aria-expanded", "true");
    document.getElementById("ximing-close").focus();
  }
  function close() {
    mount.classList.remove("open");
    unlock();
    entry && entry.setAttribute("aria-expanded", "false");
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }

  if (wrap && entry) {
    wrap.hidden = false;
    var meta = document.getElementById("ximing-entry-meta");
    if (meta) meta.textContent = doc.date || "";
    entry.addEventListener("click", open);
    switchBtn.addEventListener("click", function () {
      var d = dialogEl();
      if (d) scrollMemo[canon] = d.scrollTop;        // 记住当前这一侧读到哪里
      canon = canon === "daodejing" ? "lunyu" : "daodejing";
      paint();
      setDialogScroll(scrollMemo[canon]);            // 回到另一侧上次的位置（首次为 0）
    });
    document.getElementById("ximing-close").addEventListener("click", close);
    mount.addEventListener("click", function (e) {
      if (e.target.getAttribute && e.target.getAttribute("data-close")) close();
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && mount.classList.contains("open")) close();
    });
  }
})();
