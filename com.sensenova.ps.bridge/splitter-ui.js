/* ============================================================
   splitter-ui.js —— 元素提取面板 UI
   阶段 C/D：轮廓预览、元素选择、顶点编辑、撤销/重做、确认提取
   依赖：window.SNBSplitter（splitter.js）、window.__SNB__（panel.js 暴露的桥）
   ============================================================ */
(function () {
  'use strict';
  var S = window.SNBSplitter;
  var ui = {
    all: [], mode: 'default_complete', selectedId: null, visible: {}, sel: {},
    history: null, ref: null, doc: null, img: null, busy: false, labels: true, previewDoc: ''
  };
  var drag = null, previewTimer = null, lastRaw1 = '', lastRaw2 = '';

  function $(id) { return document.getElementById(id); }
  function B() { return window.__SNB__ || null; }
  function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function setState(msg) { var el = $('ssState'); if (el) el.textContent = msg; }
  function curList() { return S.resolveMode(ui.all, ui.mode); }
  function selectedIds() {
    var out = [], list = curList();
    for (var i = 0; i < list.length; i++) if (ui.sel[list[i].id]) out.push(list[i].id);
    return out;
  }
  function byId(id) { var l = ui.all; for (var i = 0; i < l.length; i++) if (l[i].id === id) return l[i]; return null; }
  function snapshot() { return JSON.parse(JSON.stringify(ui.all)); }
  function restore(snap) {
    var keep = ui.selectedId, sel = ui.sel, vis = ui.visible;
    ui.all = snap;
    // 保持颜色与勾选/可见状态：按 id 对应
    var list = curList();
    for (var i = 0; i < list.length; i++) {
      var e = list[i];
      if (!(e.id in sel)) sel[e.id] = false;
      if (!(e.id in vis)) vis[e.id] = true;
    }
    if (keep && !byId(keep)) ui.selectedId = null;
    render();
    schedulePreview(0);
  }
  function commit() { if (ui.history) ui.history.push(snapshot()); render(); schedulePreview(); }
  function schedulePreview(delay) {
    if (previewTimer) clearTimeout(previewTimer);
    previewTimer = setTimeout(function () { previewTimer = null; refreshPreview().catch(function () { }); }, delay == null ? 400 : delay);
  }

  // ---------- 面板桥 ----------
  function setBusy(b) {
    ui.busy = !!b;
    var ids = ['ssAnalyze', 'ssCancel', 'ssExtract', 'ssExtractAll', 'ssUndo', 'ssRedo'];
    for (var i = 0; i < ids.length; i++) { var el = $(ids[i]); if (el) el.disabled = !!b; }
    if (!b) updateButtons();
  }
  function updateButtons() {
    var b = B(); if (b) b.setBusy(ui.busy);
    var list = curList(), sel = selectedIds(), withPoly = 0;
    for (var i = 0; i < sel.length; i++) { var e = byId(sel[i]); if (e && e.polygon_outline) withPoly++; }
    var ex = $('ssExtract'); if (ex) ex.disabled = ui.busy || !withPoly;
    var ea = $('ssExtractAll');
    if (ea) {
      var anyPoly = false;
      for (var k = 0; k < list.length; k++) {
        if (list[k].polygon_outline && S.validatePolygon(list[k].polygon_outline).ok) { anyPoly = true; break; }
      }
      ea.disabled = ui.busy || !anyPoly;
    }
    var u = $('ssUndo'), r = $('ssRedo');
    if (u) u.disabled = ui.busy || !ui.history || !ui.history.canUndo();
    if (r) r.disabled = ui.busy || !ui.history || !ui.history.canRedo();
    var c = $('ssCancel'); if (c) c.disabled = ui.busy || !ui.ref;
    var st = $('ssState'); if (st && !ui.busy && ui.all.length) st.textContent = withPoly + '/' + list.length + ' 个元素可提取';
  }

  // ---------- 分析：阶段 1 + 阶段 2 ----------
  async function analyze() {
    if (ui.busy) return;
    var b = B(); if (!b) return;
    if (!b.state.key) { b.setStatus('先填 API Key', 'bad'); return; }
    setBusy(true); setState('正在导出画面…');
    try {
      if (!(await b.refreshInfo())) { b.setStatus('先在 Photoshop 里打开一张图', 'bad'); return; }
      var d = b.state.doc;
      ui.doc = { docId: d.docId, srcLayerId: d.layerId, srcLayerName: d.layerName, w: d.w, h: d.h };
      var er = await b.exportForSplit(1600);
      if (!er.ok) { b.setStatus(er.msg, 'bad'); return; }
      ui.ref = er.ref;
      ui.img = await b.loadImageEl(er.ref.path);
      if (!ui.img) throw new Error('读不到导出的画面');
      var url = null;
      var j = await b.refJpeg(er.ref.path, 1280);
      if (j && j.url) url = j.url;
      if (!url) {
        var b64 = require('fs').readFileSync(er.ref.path).toString('base64');
        url = 'data:image/png;base64,' + b64;
      }
      // 阶段 1：元素识别
      setState('SenseNova 正在识别元素…');
      var out1 = await b.chatCall([
        { role: 'system', content: S.PLAN_SYSTEM },
        { role: 'user', content: [
          { type: 'text', text: '识别这张海报里的所有视觉元素，输出 JSON 对象。' },
          { type: 'image_url', image_url: { url: url } }
        ] }
      ], 3000, { model: 'sensenova-6.9-flash', noThink: true, tag: 'ss-plan' });
      lastRaw1 = out1.text || '';
      var raw1 = S.parseJsonLoose(lastRaw1);
      var els = S.normalizeElements(raw1);
      if (!els.length) throw new Error('模型没给出可用的元素清单（输出格式不对）');
      // 阶段 2：轮廓规划
      setState('SenseNova 正在规划多边形轮廓…');
      var brief = [];
      for (var i = 0; i < els.length; i++) {
        brief.push({ id: els[i].id, name: els[i].name, category: els[i].category, bbox: els[i].bbox, z_index: els[i].z_index, part_of: els[i].part_of, component_mode_only: els[i].component_mode_only });
      }
      var out2 = await b.chatCall([
        { role: 'system', content: S.OUTLINE_SYSTEM },
        { role: 'user', content: [
          { type: 'text', text: '元素清单：' + JSON.stringify(brief) + '\n为每个元素输出 polygon_outline，输出 JSON 对象。' },
          { type: 'image_url', image_url: { url: url } }
        ] }
      ], 6000, { model: 'sensenova-6.9-flash', noThink: true, tag: 'ss-outline' });
      lastRaw2 = out2.text || '';
      var raw2 = S.parseJsonLoose(lastRaw2);
      var merged = S.mergeOutlines(els, raw2);
      b.logLine('ss plan ' + els.length + ' elements, outlines merged ' + merged + ', raw2 ' + lastRaw2.length + ' chars');
      // 颜色、选择、可见状态
      for (var c = 0; c < els.length; c++) { els[c]._color = S.colorFor(c); ui.sel[els[c].id] = false; ui.visible[els[c].id] = true; }
      ui.all = els;
      ui.selectedId = null;
      ui.history = S.createHistory(80);
      ui.history.reset(snapshot());
      ui.labels = $('ssLabels') ? !!$('ssLabels').checked : true;
      setState('正在 Photoshop 中绘制轮廓预览…');
      await openPreview();
      render();
      var st = S.stats(ui.all, ui.mode);
      b.logLine('ss stats ' + JSON.stringify(st));
      b.setStatus('已识别 ' + st.modeTotal + ' 个元素（' + st.withPolygon + ' 个带轮廓）· 点击画布选择要拆的元素', 'ok');
    } catch (e) {
      b.logLine('ss err ' + (e && e.message ? e.message : e));
      b.setStatus('元素提取失败：' + (e && e.message ? e.message : e), 'bad');
    } finally {
      setBusy(false);
    }
  }

  // ---------- Photoshop 预览 ----------
  function previewPayload() {
    var list = curList(), out = [];
    for (var i = 0; i < list.length; i++) {
      var e = list[i];
      if (!e.polygon_outline) continue;
      if (ui.visible[e.id] === false) continue;
      out.push({
        id: e.id, name: e.name, category: e.category, color: e._color || S.colorFor(i),
        polygon_outline: e.polygon_outline, bbox: e.bbox,
        label: ui.labels ? (e.id + ' · ' + e.name) : ''
      });
    }
    return { docId: ui.doc.docId, elements: out };
  }
  async function openPreview() {
    var b = B();
    var raw = await b.hostEval('openOutlinePreview(' + JSON.stringify(JSON.stringify(previewPayload())) + ')', 60000);
    var r = b.parse(raw);
    if (r && r.ok) ui.previewDoc = r.previewDoc || '';
    else b.logLine('ss preview warn ' + String(raw).slice(0, 120));
  }
  async function refreshPreview() {
    if (!ui.doc || !ui.ref || ui.busy) return;
    var b = B();
    var raw = await b.hostEval('refreshOutlinePreview(' + JSON.stringify(JSON.stringify(previewPayload())) + ')', 60000);
    var r = b.parse(raw);
    if (!r || !r.ok) b.logLine('ss preview refresh warn ' + String(raw).slice(0, 120));
  }
  async function closePreview() {
    var b = B();
    await b.hostEval('closeOutlinePreview()', 15000);
    ui.previewDoc = '';
  }
  async function cancel() {
    if (ui.busy) return;
    await closePreview();
    ui.all = []; ui.ref = null; ui.img = null; ui.sel = {}; ui.visible = {}; ui.selectedId = null;
    if (ui.history) ui.history.reset([]);
    render(); setState('已取消');
    var b = B(); if (b) b.setStatus('轮廓预览已关闭');
  }

  // ---------- 渲染 ----------
  function render() {
    renderList(); renderCanvas(); updateButtons();
  }
  function renderList() {
    var box = $('ssList'); if (!box) return;
    var list = curList();
    if (!list.length) { box.innerHTML = '<div class="ss-empty">还没有元素。点「识别并预览轮廓」开始。</div>'; return; }
    var h = [];
    for (var i = 0; i < list.length; i++) {
      var e = list[i], on = !!ui.sel[e.id], vis = ui.visible[e.id] !== false;
      var badges = '';
      if (!e.polygon_outline) badges += '<span class="ss-badge bad">无轮廓</span>';
      if (e.uncertain) badges += '<span class="ss-badge warn">不确定</span>';
      if (e.alpha_complex) badges += '<span class="ss-badge info">透明</span>';
      if (e.component_mode_only || e.part_of) badges += '<span class="ss-badge">组件</span>';
      h.push('<div class="ss-row' + (ui.selectedId === e.id ? ' sel' : '') + '" data-id="' + esc(e.id) + '">' +
        '<input type="checkbox" class="ss-chk" data-act="chk" data-id="' + esc(e.id) + '"' + (on ? ' checked' : '') + ' />' +
        '<button class="ss-eye' + (vis ? ' on' : '') + '" data-act="eye" data-id="' + esc(e.id) + '" title="显示/隐藏轮廓">' + (vis ? '◉' : '○') + '</button>' +
        '<span class="ss-dot" style="background:' + (e._color || '#888') + '"></span>' +
        '<span class="ss-name">' + esc(e.name) + '</span>' +
        '<span class="ss-id">' + esc(e.id) + '</span>' +
        '<span class="ss-meta">' + esc(e.category) + ' · z' + e.z_index + ' · [' + e.bbox.join(',') + ']</span>' +
        badges + '</div>');
    }
    box.innerHTML = h.join('');
  }
  function renderCanvas() {
    var cv = $('ssCanvas'); if (!cv) return;
    var ctx = cv.getContext('2d');
    var W = cv.width, H = cv.height;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = '#1b1b1b'; ctx.fillRect(0, 0, W, H);
    if (ui.img) { try { ctx.drawImage(ui.img, 0, 0, W, H); } catch (e) { } }
    var list = curList();
    list.sort(function (a, b2) { return a.z_index - b2.z_index; });
    for (var i = 0; i < list.length; i++) {
      var e = list[i];
      if (ui.visible[e.id] === false || !e.polygon_outline) continue;
      var poly = e.polygon_outline, sel = ui.selectedId === e.id;
      ctx.beginPath();
      for (var k = 0; k < poly.length; k++) {
        var x = poly[k][0] / 1000 * W, y = poly[k][1] / 1000 * H;
        if (k === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.lineWidth = sel ? 3 : 1.6;
      ctx.strokeStyle = e._color || '#fff';
      ctx.stroke();
      if (sel) {
        ctx.fillStyle = 'rgba(255,255,255,0.10)'; ctx.fill();
        for (var v = 0; v < poly.length; v++) {
          var vx = poly[v][0] / 1000 * W, vy = poly[v][1] / 1000 * H;
          ctx.fillStyle = '#fff'; ctx.strokeStyle = '#000'; ctx.lineWidth = 1;
          ctx.beginPath(); ctx.arc(vx, vy, 4, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        }
      }
    }
    if (ui.labels) {
      ctx.font = '10px sans-serif'; ctx.textBaseline = 'top';
      for (var t = 0; t < list.length; t++) {
        var e2 = list[t];
        if (ui.visible[e2.id] === false) continue;
        var lbl = e2.name + ' · ' + e2.id;
        var tw = ctx.measureText(lbl).width + 6;
        var lx = Math.min(W - tw, Math.max(0, e2.bbox[0] / 1000 * W));
        var ly = Math.min(H - 14, Math.max(0, e2.bbox[1] / 1000 * H - 13));
        ctx.fillStyle = 'rgba(0,0,0,0.65)'; ctx.fillRect(lx, ly, tw, 13);
        ctx.fillStyle = e2._color || '#fff'; ctx.fillText(lbl, lx + 3, ly + 1);
      }
    }
  }
  function fitCanvas() {
    var cv = $('ssCanvas'); if (!cv) return;
    var wrap = $('ssCanvasWrap'); if (wrap) wrap.hidden = !ui.img;
    if (!ui.img) return;
    var maxW = 300;
    try { if (wrap && wrap.clientWidth > 40) maxW = wrap.clientWidth; } catch (e) { }
    var aspect = ui.img.naturalHeight / ui.img.naturalWidth;
    var W = Math.max(160, Math.min(360, maxW));
    var H = Math.round(W * aspect);
    if (H > 460) { H = 460; W = Math.round(H / aspect); }
    cv.width = W; cv.height = H;
    cv.style.width = W + 'px'; cv.style.height = H + 'px';
  }

  // ---------- 画布交互 ----------
  function canvasPos(ev) {
    var cv = $('ssCanvas'), r = cv.getBoundingClientRect();
    var x = (ev.clientX - r.left) / r.width * 1000;
    var y = (ev.clientY - r.top) / r.height * 1000;
    return [Math.max(0, Math.min(1000, x)), Math.max(0, Math.min(1000, y))];
  }
  function pxTol() {
    var cv = $('ssCanvas');
    return 9 / cv.getBoundingClientRect().width * 1000;
  }
  function bindCanvas() {
    var cv = $('ssCanvas'); if (!cv) return;
    cv.addEventListener('mousedown', function (ev) {
      if (ui.busy) return;
      var p = canvasPos(ev), tol = pxTol();
      var selE = ui.selectedId ? byId(ui.selectedId) : null;
      if (selE && selE.polygon_outline) {
        var vi = S.nearestVertex(selE.polygon_outline, p[0], p[1], tol);
        if (vi >= 0) { drag = { id: selE.id, idx: vi, before: snapshot() }; ev.preventDefault(); return; }
        if (ev.altKey || ev.ctrlKey) {
          var ne = S.nearestEdge(selE.polygon_outline, p[0], p[1]);
          if (ne && ne.dist <= tol) {
            S.insertPoint(selE.polygon_outline, ne.index, ne.px, ne.py);
            ui.selectedId = selE.id; ui.sel[selE.id] = true; commit(); ev.preventDefault(); return;
          }
        }
      }
      var hit = S.elementAt(curList(), p[0], p[1]);
      if (hit) {
        // 单击 = 只选当前元素（清掉其他勾选）；Ctrl/Shift 点击 = 加选
        if (!ev.ctrlKey && !ev.shiftKey) { ui.sel = {}; }
        ui.selectedId = hit.id; ui.sel[hit.id] = true;
        if (ui.visible[hit.id] === false) { ui.visible[hit.id] = true; schedulePreview(); }
        render();
      }
    });
    cv.addEventListener('mousemove', function (ev) {
      if (!drag) return;
      var p = canvasPos(ev), e = byId(drag.id);
      if (!e || !e.polygon_outline) return;
      S.movePoint(e.polygon_outline, drag.idx, p[0], p[1]);
      renderCanvas(); schedulePreview(600);
    });
    window.addEventListener('mouseup', function () {
      if (!drag) return;
      var before = drag.before; drag = null;
      var now = snapshot();
      if (JSON.stringify(before) !== JSON.stringify(now)) { ui.history.push(now); }
      render(); schedulePreview(0);
    });
    cv.addEventListener('dblclick', function (ev) {
      if (ui.busy) return;
      var p = canvasPos(ev), tol = pxTol();
      var e = ui.selectedId ? byId(ui.selectedId) : null;
      if (!e || !e.polygon_outline) return;
      var ne = S.nearestEdge(e.polygon_outline, p[0], p[1]);
      if (ne && ne.dist <= tol * 1.6) {
        S.insertPoint(e.polygon_outline, ne.index, ne.px, ne.py);
        commit(); ev.preventDefault();
      }
    });
    cv.addEventListener('contextmenu', function (ev) {
      if (ui.busy) return;
      var p = canvasPos(ev), tol = pxTol();
      var e = ui.selectedId ? byId(ui.selectedId) : null;
      if (e && e.polygon_outline) {
        var vi = S.nearestVertex(e.polygon_outline, p[0], p[1], tol);
        if (vi >= 0) {
          if (S.removePoint(e.polygon_outline, vi)) commit();
          ev.preventDefault();
        }
      }
    });
  }
  function bindList() {
    var box = $('ssList'); if (!box) return;
    box.addEventListener('click', function (ev) {
      var t = ev.target;
      if (t && t.getAttribute && t.getAttribute('data-act') === 'eye') {
        var id = t.getAttribute('data-id');
        ui.visible[id] = !(ui.visible[id] !== false);
        schedulePreview(0); renderList();
        B().hostEval('setOutlineVisibility(' + JSON.stringify(JSON.stringify({ id: id, visible: ui.visible[id] })) + ')', 15000).catch(function () { });
        return;
      }
      var row = t && t.closest ? t.closest('.ss-row') : null;
      if (!row) return;
      var rid = row.getAttribute('data-id');
      ui.selectedId = rid;
      render();
    });
    box.addEventListener('change', function (ev) {
      var t = ev.target;
      if (!t || !t.getAttribute || t.getAttribute('data-act') !== 'chk') return;
      var id = t.getAttribute('data-id');
      ui.sel[id] = !!t.checked;
      if (t.checked) ui.selectedId = id;
      render();
    });
  }

  // ---------- 确认提取 ----------
  // ids 省略 = 用勾选的元素；传入 ids = 按指定元素集合提取（「全部提取」用）
  async function extract(ids) {
    if (ui.busy) return;
    var b = B(); if (!b) return;
    var sel = S.extractionSelection(ui.all, ui.mode, ids || selectedIds());
    if (!sel.length) { b.setStatus('先勾选至少一个带轮廓的元素', 'bad'); return; }
    var f = $('ssFeather') ? Number($('ssFeather').value) || 0 : 0;
    setBusy(true); setState('正在按轮廓提取原图像素…');
    try {
      var payload = {
        docId: ui.doc.docId,
        srcLayerId: ui.doc.srcLayerId,
        srcLayerName: ui.doc.srcLayerName,
        feather: Math.max(0, Math.min(40, f)),
        elements: sel
      };
      var raw = await b.hostEval('extractElementsFromOutlines(' + JSON.stringify(JSON.stringify(payload)) + ')', 240000);
      var r = b.parse(raw);
      if (!r || !r.ok) throw new Error('提取失败：' + String(raw).slice(0, 160));
      b.logLine('ss extract ok ' + r.n + ' layers in ' + r.group + (r.warns ? ' | ' + r.warns : ''));
      await closePreview();
      ui.all = []; ui.ref = null; ui.img = null; ui.sel = {}; ui.visible = {}; ui.selectedId = null;
      if (ui.history) ui.history.reset([]);
      render();
      $('ssState').textContent = '已提取 ' + r.n + ' 层';
      var listBox = $('ssList');
      if (listBox) listBox.innerHTML = '<div class="ss-empty">已提取 ' + r.n + ' 层到「' + esc(r.group) + '」。重新识别请点「识别并预览轮廓」。</div>';
      b.setStatus('已提取 ' + r.n + ' 层（' + r.group + '）· 原图作为隐藏参考层保留', 'ok');
      b.refreshInfo();
    } catch (e) {
      b.logLine('ss extract err ' + (e && e.message ? e.message : e));
      b.setStatus('提取失败：' + (e && e.message ? e.message : e), 'bad');
    } finally {
      setBusy(false);
    }
  }

  // 全部提取：把当前模式下所有带合法轮廓的元素各自提取成独立图层（默认模式下不含组件）
  async function extractAll() {
    if (ui.busy) return;
    var b = B(); if (!b) return;
    var list = curList(), ids = [];
    for (var i = 0; i < list.length; i++) {
      if (list[i].polygon_outline && S.validatePolygon(list[i].polygon_outline).ok) ids.push(list[i].id);
    }
    if (!ids.length) { b.setStatus('没有带轮廓的元素可提取', 'bad'); return; }
    b.logLine('ss extract all ' + ids.length + ' elements: ' + ids.join(','));
    await extract(ids);
  }

  // ---------- 初始化 ----------
  function init() {
    var a = $('ssAnalyze'); if (!a) return;
    a.onclick = analyze;
    $('ssCancel').onclick = cancel;
    $('ssExtract').onclick = function () { extract(); };
    if ($('ssExtractAll')) $('ssExtractAll').onclick = extractAll;
    $('ssUndo').onclick = function () { if (ui.busy) return; var s = ui.history.undo(); if (s) restore(s); };
    $('ssRedo').onclick = function () { if (ui.busy) return; var s = ui.history.redo(); if (s) restore(s); };
    $('ssModeComplete').onchange = function () { if (this.checked) switchMode('default_complete'); };
    $('ssModeComponent').onchange = function () { if (this.checked) switchMode('component'); };
    if ($('ssLabels')) $('ssLabels').onchange = function () { ui.labels = !!this.checked; schedulePreview(0); renderCanvas(); };
    bindCanvas(); bindList();
    render();
  }
  function switchMode(mode) {
    if (ui.busy) return;
    ui.mode = mode;
    var list = curList();
    for (var i = 0; i < list.length; i++) { if (!(list[i].id in ui.sel)) ui.sel[list[i].id] = false; if (!(list[i].id in ui.visible)) ui.visible[list[i].id] = true; }
    if (ui.selectedId && !byId(ui.selectedId)) ui.selectedId = null;
    render(); schedulePreview(0);
    var b = B(); if (b) b.logLine('ss mode ' + mode + ' (' + list.length + ' elements)');
  }

  // 每次分析后需要重新 fit 画布：渲染时检查
  var _renderCanvas = renderCanvas;
  renderCanvas = function () { fitCanvas(); _renderCanvas(); };

  window.SNBSplitterUI = { init: init, analyze: analyze, extract: extract, extractAll: extractAll, cancel: cancel, state: ui, render: render };
})();
