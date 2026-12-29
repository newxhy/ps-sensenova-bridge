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
    history: null, ref: null, doc: null, img: null, busy: false, labels: true, previewDoc: '',
    engine: 'pixel', bg: 'keep', preflight: []
  };
  var drag = null, previewTimer = null, lastRaw1 = '', lastRaw2 = '';
  var LOCAL_PORT = 17862;

  function $(id) { return document.getElementById(id); }
  function B() { return window.__SNB__ || null; }
  function postLocal(path, obj, timeoutMs) {
    return new Promise(function (resolve, reject) {
      var http = require('http');
      var body = JSON.stringify(obj);
      var req = http.request({
        host: '127.0.0.1', port: LOCAL_PORT, path: path, method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
      }, function (res) {
        var buf = '';
        res.on('data', function (c) { buf += c; });
        res.on('end', function () {
          try {
            var j = JSON.parse(buf);
            if (!j.ok) reject(new Error(j.msg || '本地服务出错'));
            else resolve(j);
          } catch (e) { reject(new Error('本地服务返回异常: ' + buf.slice(0, 140))); }
        });
      });
      req.setTimeout(timeoutMs || 180000, function () { req.destroy(new Error('本地服务超时')); });
      req.on('error', reject);
      req.write(body); req.end();
    });
  }
  function getLocalHealth() {
    return new Promise(function (resolve, reject) {
      var http = require('http');
      var req = http.get({ host: '127.0.0.1', port: LOCAL_PORT, path: '/health' }, function (res) {
        var buf = '';
        res.on('data', function (c) { buf += c; });
        res.on('end', function () {
          try { var j = JSON.parse(buf); resolve(j.ok ? j : { ok: false }); }
          catch (e) { resolve({ ok: false }); }
        });
      });
      req.setTimeout(3000, function () { req.destroy(new Error('timeout')); });
      req.on('error', function () { resolve({ ok: false }); });
    });
  }
  function maskFile(id) {
    var path = require('path');
    var safe = String(id).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 60);
    return path.join(B().state.tmp || require('os').tmpdir(), 'ss_mask_' + Date.now() + '_' + safe + '.png');
  }
  function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function setState(msg) { var el = $('ssState'); if (el) el.textContent = msg; }
  function isPixelEngine() { return !$('ssEnginePixel') || !!$('ssEnginePixel').checked; }
  function keepBg() { return !$('ssBgMode') || $('ssBgMode').value === 'keep'; }
  // 小印刷体打活字（默认开）；手写/艺术大字由 isSmallPrint 硬闸拦住，永不重建
  function extractText() { return !!($('ssLiveText') && $('ssLiveText').checked); }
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
    var ids = ['ssAnalyze', 'ssPreview', 'ssCancel', 'ssExtract', 'ssExtractAll', 'ssUndo', 'ssRedo'];
    for (var i = 0; i < ids.length; i++) { var el = $(ids[i]); if (el) el.disabled = !!b; }
    if (!b) updateButtons();
  }
  function updateButtons() {
    var b = B(); if (b) b.setBusy(ui.busy);
    var list = curList(), sel = selectedIds(), withPoly = 0;
    var ex = $('ssExtract');
    if (isPixelEngine()) {
      // 像素蒙版档不产多边形：只要元素有 bbox 即可提取；未勾选＝提取全部
      var nSel = 0, nAll = 0;
      for (var s = 0; s < sel.length; s++) { if (S.pixelExtractable(byId(sel[s]), keepBg(), extractText())) nSel++; }
      for (var k = 0; k < list.length; k++) { if (S.pixelExtractable(list[k], keepBg(), extractText())) nAll++; }
      if (ex) ex.disabled = ui.busy || !(nSel || nAll);
      var stp = $('ssState');
      if (stp && !ui.busy && ui.all.length) {
        var nArt = 0, nPrint = 0;
        for (var t = 0; t < list.length; t++) {
          var te = list[t];
          if (S.isDisplayText(te)) { nArt++; continue; }
          if (S.isSmallPrint(te)) nPrint++;
        }
        stp.textContent = '可提取 ' + nAll + ' 个元素 · ' + (nSel ? '已勾 ' + nSel + ' 个（只拆勾中的）' : '未勾选（拆全部）') +
          (extractText() && nPrint ? ' · 小字活字 ' + nPrint + ' 个' : '') + (nArt ? ' · 背景大字 ' + nArt + ' 个回贴' : '');
      }
    } else {
      for (var i = 0; i < sel.length; i++) { var e = byId(sel[i]); if (e && e.polygon_outline) withPoly++; }
      var anyPoly = false;
      for (var j = 0; j < list.length; j++) {
        if (list[j].polygon_outline && S.validatePolygon(list[j].polygon_outline).ok) { anyPoly = true; break; }
      }
      if (ex) ex.disabled = ui.busy || !(withPoly || (anyPoly && !sel.length));
      var st = $('ssState');
      if (st && !ui.busy && ui.all.length) st.textContent = list.length + ' 个元素 · ' + (withPoly ? '已勾 ' + withPoly + ' 个（只拆勾中的）' : '未勾选（拆全部可提取）');
    }
    var u = $('ssUndo'), r = $('ssRedo');
    if (u) u.disabled = ui.busy || !ui.history || !ui.history.canUndo();
    if (r) r.disabled = ui.busy || !ui.history || !ui.history.canRedo();
    var c = $('ssCancel'); if (c) c.disabled = ui.busy || !ui.ref;
  }

  // ---------- 分析：统一一次识别（像素蒙版档跳过多边形规划） ----------
  async function analyze(autoExtract) {
    if (ui.busy) return;
    var b = B(); if (!b) return;
    if (!b.state.key) { b.setStatus('先填 API Key', 'bad'); return; }
    ui.engine = $('ssEnginePixel') && $('ssEnginePixel').checked ? 'pixel' : 'poly';
    ui.bg = $('ssBgMode') ? $('ssBgMode').value : 'keep';
    if (ui.engine === 'pixel') {
      var h = await getLocalHealth();
      if (!h.ok) { b.setStatus('本地蒙版服务未启动：先运行 start_biref.cmd', 'bad'); return; }
    }
    setBusy(true); setState('正在导出画面…');
    var done = false;
    try {
      if (!(await b.refreshInfo())) { b.setStatus('先在 Photoshop 里打开一张图', 'bad'); return; }
      var d = b.state.doc;
      ui.doc = { docId: d.docId, srcLayerId: d.layerId, srcLayerName: d.layerName, w: d.w, h: d.h };
      // 像素蒙版档按原尺寸导出，保证蒙版与 PS 文档 1:1 对齐
      var er = await b.exportForSplit(ui.engine === 'pixel' ? 0 : 1600);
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
      // 阶段 1：统一元素识别
      setState('SenseNova 正在识别元素…');
      var out1 = await b.chatCall([
        { role: 'system', content: ui.engine === 'pixel' ? S.PLAN_SYSTEM_V2 : S.PLAN_SYSTEM },
        { role: 'user', content: [
          { type: 'text', text: '识别这张海报里的所有视觉元素，输出 JSON 对象。' },
          { type: 'image_url', image_url: { url: url } }
        ] }
      ], 3000, { model: 'sensenova-6.9-flash', noThink: true, tag: 'ss-plan' });
      lastRaw1 = out1.text || '';
      var raw1 = S.parseJsonLoose(lastRaw1);
      var els = S.normalizeElements(raw1);
      if (!els.length) throw new Error('模型没给出可用的元素清单（输出格式不对）');

      if (ui.engine === 'pixel') {
        // 结构预检 + 用 bbox 矩形复用现有预览/勾选链路（不再调第二次大模型）
        var errs = S.validateOcclusionGraph(els);
        ui.preflight = errs;
        if (errs.length) b.logLine('ss preflight ' + errs.length + ': ' + errs.join(' | '));
        for (var r = 0; r < els.length; r++) {
          var bb = els[r].bbox;
          els[r].polygon_outline = [[bb[0], bb[1]], [bb[2], bb[1]], [bb[2], bb[3]], [bb[0], bb[3]]];
          els[r]._bboxOnly = true;
        }
        b.logLine('ss plan ' + els.length + ' elements (pixel mask mode, preflight ' + errs.length + ' warns)');
      } else {
        // 阶段 2：旧版轮廓多边形规划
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
      }
      // 颜色、选择、可见状态
      for (var c = 0; c < els.length; c++) { els[c]._color = S.colorFor(c); ui.sel[els[c].id] = false; ui.visible[els[c].id] = true; }
      ui.all = els;
      ui.selectedId = null;
      ui.history = S.createHistory(80);
      ui.history.reset(snapshot());
      ui.labels = $('ssLabels') ? !!$('ssLabels').checked : true;
      setState('正在 Photoshop 中绘制预览…');
      await openPreview();
      render();
      var st = S.stats(ui.all, ui.mode);
      b.logLine('ss stats ' + JSON.stringify(st));
      b.setStatus('已识别 ' + st.modeTotal + ' 个元素（' + (ui.engine === 'pixel' ? '像素蒙版档' : st.withPolygon + ' 个带轮廓') + '）· 点击画布选择要拆的元素', 'ok');
      done = true;
    } catch (e) {
      b.logLine('ss err ' + (e && e.message ? e.message : e));
      b.setStatus('元素提取失败：' + (e && e.message ? e.message : e), 'bad');
    } finally {
      setBusy(false);
    }
    // 一键模式：识别预览完成后立即按当前设置提取全部可提取元素（勾选为空＝全部）
    if (done && autoExtract) await extract();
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
    if (!list.length) { box.innerHTML = '<div class="ss-empty">还没有元素。点「识别并提取」或「仅预览」开始。</div>'; return; }
    var h = [];
    for (var i = 0; i < list.length; i++) {
      var e = list[i], on = !!ui.sel[e.id], vis = ui.visible[e.id] !== false;
      var badges = '';
      if (!isPixelEngine() && !e.polygon_outline) badges += '<span class="ss-badge bad">无轮廓</span>';
      if (isPixelEngine() && extractText() && S.isSmallPrint(e)) {
        badges += '<span class="ss-badge info">活字</span>';
      }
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
      if (ui.visible[e.id] === false) continue;
      var sel = ui.selectedId === e.id;
      if (isPixelEngine()) {
        var bb = e.bbox;
        if (!bb) continue;
        var bx = bb[0] / 1000 * W, by = bb[1] / 1000 * H;
        var bw = (bb[2] - bb[0]) / 1000 * W, bh = (bb[3] - bb[1]) / 1000 * H;
        ctx.beginPath(); ctx.rect(bx, by, bw, bh);
        ctx.lineWidth = sel ? 3 : 1.6;
        ctx.strokeStyle = e._color || '#fff';
        ctx.stroke();
        if (sel) { ctx.fillStyle = 'rgba(255,255,255,0.10)'; ctx.fill(); }
        continue;
      }
      if (!e.polygon_outline) continue;
      var poly = e.polygon_outline;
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

  // ---------- 像素蒙版档：BiRefNet 软边 + 文字活字 + PS AI 兜底 + 可选 U1.6 背景 ----------
  async function extractPixel(sel, f) {
    var b = B();
    var h = await getLocalHealth();
    if (!h.ok) throw new Error('本地蒙版服务未启动：先运行 start_biref.cmd');
    var size = [ui.doc.w, ui.doc.h];
    var liveText = extractText();
    var psAIFallback = !!($('ssPSAI') && $('ssPSAI').checked);
    var elements = [], warns = [];
    for (var i = 0; i < sel.length; i++) {
      var it = sel[i];
      // U1.6 重构底时背景类统一交给 U1.6；「保留原图」档连山/背景纸也各自拆成原像素层
      if (!S.pixelExtractable(it, keepBg(), extractText())) {
        // 预期内分流，不算警告：只写日志，不进红字提醒
        var isTxt = String(it.category).toLowerCase() === 'text' || it.production === 'ocr_text';
        var isDisplay = S.isDisplayText(it);
        b.logLine('ss note ' + it.id + (isDisplay ? ' 主视觉/背景大字，按原像素回贴到底图' :
          (isTxt ? ' 艺术/大字或已关闭活字，并入背景不拆层（保原字体）' : ' 为背景区域，已由底图统一处理')));
        continue;
      }
      var mp = maskFile(it.id);
      setState('正在提取 ' + (i + 1) + '/' + sel.length + ' · ' + it.name + '…');
      // 只有小号规整印刷体才建活字；手写毛笔/艺术大字走原像素或并入背景
      var isText = liveText && S.isSmallPrint(it);
      // 背景类元素（山/天空/背景纸）不能过 BiRefNet：显著性模型只会抠出人物主体，背景层必须直接取 bbox 原像素
      var isBg = String(it.category || '').toLowerCase() === 'background' || it.production === 'rebuild_bg';
      // 活字层是重建的可编辑文字，不需要显著性蒙版；只备一份 bbox 原像素矩形，
      // 供 host.jsx 建字失败时回退。直接走 rect，避免「显著性为空」这类无意义告警。
      var isRect = isBg || it.production === 'shape' || (it.category === 'text' && !isText) || isText;
      var modeUsed = isRect ? 'rect' : 'intersect';
      var sr = null;
      try {
        sr = await postLocal('/segment', {
          image: ui.ref.path, bbox: it.bbox, mode: modeUsed,
          target_size: size, out_rgba_mask: mp
        }, 120000);
      } catch (eSeg) {
        // 单个元素本地服务异常不中断整批：留下 bbox 交给 PS 矩形兜底
        warns.push(it.id + ' 蒙版服务异常，改用矩形');
        sr = { out_rgba_mask: '', fg_ratio: 0, ms: 0 };
      }
      var isEmpty = !(sr.fg_ratio > 0.005);
      var bboxArea = ((it.bbox[2] - it.bbox[0]) / 1000) * ((it.bbox[3] - it.bbox[1]) / 1000);
      var suspicious = sr.fg_ratio > 0.78 && bboxArea < 0.4;
      // PS AI 只在蒙版确实失败时才启用：VLM 的 uncertain 只是提示，不能让它覆盖好蒙版
      var usePSAI = psAIFallback && !isRect && !isText && it.production === 'preserve' &&
                    (isEmpty || suspicious);
      // 显著性为空/文字活字时，先备一份原像素矩形蒙版做最终兜底
      if (!isRect && (isEmpty || isText)) {
        try {
          sr = await postLocal('/segment', {
            image: ui.ref.path, bbox: it.bbox, mode: 'rect',
            target_size: size, out_rgba_mask: mp
          }, 120000);
          modeUsed += '+rect(backup)';
          if (isEmpty) warns.push(it.id + ' 显著性为空，改用 bbox 矩形原像素');
        } catch (eRect) {
          warns.push(it.id + ' 矩形蒙版失败，改用 PS 选区兜底');
          sr = { out_rgba_mask: '', fg_ratio: 0, ms: 0 };
        }
      }
      if (usePSAI) modeUsed += '+psAI';
      b.logLine('ss mask ' + it.id + ' ' + modeUsed + ' ' + sr.ms + 'ms fg=' + sr.fg_ratio);
      var entry = {
        id: it.id, name: it.name, mask_path: sr.out_rgba_mask,
        feather: isRect || isText ? 0 : f, bbox: it.bbox, psAI: usePSAI, psAIOnly: usePSAI
      };
      if (isText) {
        var box = S.bboxToPixels(it.bbox, size[0], size[1]);
        entry.textLayer = true;
        entry.text = it.text_content;
        entry.style = it.text_style || '';
        entry.color = it.text_color || '';
        entry.x = box[0]; entry.y = box[1];
        entry.w = box[2] - box[0]; entry.h = box[3] - box[1];
        b.logLine('ss liveText ' + it.id + ' "' + String(it.text_content).slice(0, 60) + '"');
      }
      elements.push(entry);
    }
    var bgPath = '';
    if (ui.bg !== 'keep') {
      setState('U1.6 正在重建背景…');
      // 所有文字 bbox 都传给服务端做二次擦除：U1.6 常留小字残影；
      // 已拆成活字的由文字层重建；主视觉大字不擦，单独走 keep_boxes 原像素回贴
      var eraseBoxes = [], keepBoxes = [];
      for (var eb = 0; eb < ui.all.length; eb++) {
        var te = ui.all[eb];
        if (!te || !te.bbox) continue;
        if (S.isDisplayText(te)) { keepBoxes.push(te.bbox); continue; }
        if (String(te.category).toLowerCase() === 'text' || te.production === 'ocr_text') eraseBoxes.push(te.bbox);
      }
      var br = await postLocal('/background', {
        image: ui.ref.path, bg_mode: ui.bg, target_size: size,
        erase_boxes: eraseBoxes, keep_boxes: keepBoxes, out_bg: maskFile('bg_' + ui.bg)
      }, 180000);
      bgPath = br.out_bg;
      b.logLine('ss background ' + ui.bg + ' ' + bgPath);
    }
    var hasBgElement = false;
    for (var g = 0; g < elements.length; g++) {
      var srcEl = byId(elements[g].id);
      if (srcEl && String(srcEl.category).toLowerCase() === 'background') { hasBgElement = true; break; }
    }
    var payload = {
      docId: ui.doc.docId, srcLayerId: ui.doc.srcLayerId,
      srcLayerName: ui.doc.srcLayerName, bgPath: bgPath,
      hasBgElement: hasBgElement, elements: elements
    };
    var raw = await b.hostEval('extractElementsWithMasks(' + JSON.stringify(JSON.stringify(payload)) + ')', 240000);
    return { raw: raw, warns: warns.join(' | ') };
  }

  // ---------- 提取图层（唯一按钮） ----------
  // ids 省略 = 用勾选的元素；一个都没勾时自动提取当前模式下全部可提取元素
  async function extract(ids) {
    if (ui.busy) return;
    var b = B(); if (!b) return;
    ui.engine = isPixelEngine() ? 'pixel' : 'poly';
    ui.bg = $('ssBgMode') ? $('ssBgMode').value : 'keep';
    var pick = ids || selectedIds();
    if (ui.engine === 'pixel') {
      if (!pick.length) {
        var flat = curList();
        for (var q = 0; q < flat.length; q++) if (S.pixelExtractable(flat[q], keepBg(), extractText())) pick.push(flat[q].id);
      } else {
        var kept = [];
        for (var p = 0; p < pick.length; p++) if (S.pixelExtractable(byId(pick[p]), keepBg(), extractText())) kept.push(pick[p]);
        pick = kept;
      }
    } else if (!pick.length) {
      var flat2 = curList();
      for (var q2 = 0; q2 < flat2.length; q2++) {
        if (flat2[q2].polygon_outline && S.validatePolygon(flat2[q2].polygon_outline).ok) pick.push(flat2[q2].id);
      }
    }
    var sel = ui.engine === 'pixel'
      ? S.pixelSelection(ui.all, ui.mode, pick)
      : S.extractionSelection(ui.all, ui.mode, pick);
    if (!sel.length) { b.setStatus('没有可提取的元素（文字类默认并入背景，要拆文字层请勾「拆文字层（活字）」）', 'bad'); return; }
    var f = $('ssFeather') ? Number($('ssFeather').value) || 0 : 0;
    f = Math.max(0, Math.min(40, f));
    setBusy(true);
    setState(ui.engine === 'pixel' ? '正在生成像素蒙版…' : '正在按轮廓提取原图像素…');
    try {
      var raw, extraWarns = '';
      if (ui.engine === 'pixel') {
        var pr = await extractPixel(sel, f);
        raw = pr.raw; extraWarns = pr.warns;
      } else {
        var payload = {
          docId: ui.doc.docId,
          srcLayerId: ui.doc.srcLayerId,
          srcLayerName: ui.doc.srcLayerName,
          feather: f,
          elements: sel
        };
        raw = await b.hostEval('extractElementsFromOutlines(' + JSON.stringify(JSON.stringify(payload)) + ')', 240000);
      }
      var r = b.parse(raw);
      if (!r || !r.ok) throw new Error('提取失败：' + String(raw).slice(0, 160));
      if (extraWarns) r.warns = [r.warns, extraWarns].filter(Boolean).join(' | ');
      b.logLine('ss extract ok ' + r.n + ' layers in ' + r.group + (r.dbg ? ' [' + r.dbg + ']' : '') +
        (r.ai ? ' | ai:' + r.ai : '') + (r.warns ? ' | ' + r.warns : ''));
      await closePreview();
      ui.all = []; ui.ref = null; ui.img = null; ui.sel = {}; ui.visible = {}; ui.selectedId = null;
      if (ui.history) ui.history.reset([]);
      render();
      $('ssState').textContent = '已提取 ' + r.n + ' 层';
      var listBox = $('ssList');
      // 处理提醒默认折叠成一行，不再铺满整个清单区；展开才看具体条目
      var warnHtml = r.warns
        ? '<details style="margin:6px 2px;color:#9aa;font-size:11px;line-height:1.5"><summary style="cursor:pointer">' +
          String(r.warns).split('|').length + ' 条处理提醒（正常兜底信息，可展开）</summary>' +
          '<div style="color:#d99;padding:6px 4px;word-break:break-all">' + esc(String(r.warns).slice(0, 400)) + '</div></details>'
        : '';
      if (listBox) listBox.innerHTML = '<div class="ss-empty">已提取 ' + r.n + ' 层到「' + esc(r.group) + '」。重新识别请点「识别并提取」。</div>' + warnHtml;
      var extras = [];
      if (r.text) extras.push('活字 ' + String(r.text).split('|').length);
      if (r.ai) extras.push('PS AI ' + String(r.ai).split('|').length);
      b.setStatus('已提取 ' + r.n + ' 层（' + r.group + '）' + (extras.length ? ' · ' + extras.join(' / ') : '') +
        ' · 原图作为隐藏参考层保留' + (r.warns ? ' · 有 ' + String(r.warns).split('|').length + ' 条提醒' : ''), r.n ? 'ok' : 'bad');
      b.refreshInfo();
    } catch (e) {
      b.logLine('ss extract err ' + (e && e.message ? e.message : e));
      b.setStatus('提取失败：' + (e && e.message ? e.message : e), 'bad');
    } finally {
      setBusy(false);
    }
  }

  // 全部提取：像素档取所有可提取元素；轮廓档取所有带合法轮廓的元素
  async function extractAll() {
    if (ui.busy) return;
    var b = B(); if (!b) return;
    var list = curList(), ids = [], pixel = isPixelEngine();
    for (var i = 0; i < list.length; i++) {
      if (pixel ? S.pixelExtractable(list[i], keepBg(), extractText()) : (list[i].polygon_outline && S.validatePolygon(list[i].polygon_outline).ok)) {
        ids.push(list[i].id);
      }
    }
    if (!ids.length) { b.setStatus(pixel ? '没有可提取的元素，请先识别' : '没有带轮廓的元素可提取', 'bad'); return; }
    b.logLine('ss extract all ' + ids.length + ' elements: ' + ids.join(','));
    await extract(ids);
  }

  // ---------- 初始化 ----------
  function init() {
    var a = $('ssAnalyze'); if (!a) return;
    a.onclick = function () { analyze(true); };
    if ($('ssPreview')) $('ssPreview').onclick = function () { analyze(false); };
    $('ssCancel').onclick = cancel;
    $('ssExtract').onclick = function () { extract(); };
    if ($('ssExtractAll')) $('ssExtractAll').onclick = extractAll;
    $('ssUndo').onclick = function () { if (ui.busy) return; var s = ui.history.undo(); if (s) restore(s); };
    $('ssRedo').onclick = function () { if (ui.busy) return; var s = ui.history.redo(); if (s) restore(s); };
    $('ssModeComplete').onchange = function () { if (this.checked) switchMode('default_complete'); };
    $('ssModeComponent').onchange = function () { if (this.checked) switchMode('component'); };
    if ($('ssLabels')) $('ssLabels').onchange = function () { ui.labels = !!this.checked; schedulePreview(0); renderCanvas(); };
    function syncEngineUI() {
      var isPixel = $('ssEnginePixel') && $('ssEnginePixel').checked;
      var hint = $('ssHint'), tools = $('ssToolsHint');
      if (hint) hint.textContent = isPixel
        ? '像素蒙版档：点「识别并提取」一键完成 识别 → BiRefNet 软边 / PS AI / 矩形兜底 → 原图像素回写。小号印刷体（两侧英文、括号小字、副标题）默认打成可编辑活字层；手写毛笔/艺术大字（POP / THE MOMENT 等）不拆层，按原像素回贴到背景层、保原字体。想先看清单勾选就点「仅预览」。底选「保留原图（原场景）」时背景类也各 1 层；「空背景」由 U1.6 重绘空底。需先运行 start_biref.cmd。'
        : '轮廓多边形档：识别并提取（或仅预览 → 勾选/修点 → 按勾选提取）。轮廓只是规划线，不是 Mask；玻璃、液体等软边需在 PS 里精修。';
      if (tools) tools.textContent = isPixel
        ? '点选/勾选元素 · 矩形为 bbox 定位，实际边界由像素蒙版 / PS AI 决定'
        : '点选元素 · 拖顶点移动 · 双击边加点 · 右键顶点删点 · Alt+点击边加点';
      if (ui.all.length) render();
    }
    if ($('ssEnginePixel')) $('ssEnginePixel').onchange = syncEngineUI;
    if ($('ssEnginePoly')) $('ssEnginePoly').onchange = syncEngineUI;
    syncEngineUI();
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
