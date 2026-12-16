/* ============================================================
   日日新 · 生图回填 v0.2.2
   面板 → Node(https) → 日日新 API → 本地 PNG → PS(JSX) 智能对象回填
   ============================================================ */
(function () {
  'use strict';

  var fs = require('fs');
  var pathMod = require('path');
  var os = require('os');
  var https = require('https');
  var http = require('http');
  var tls = require('tls');
  var cp = require('child_process');
  var Buffer = require('buffer').Buffer;

  var API_HOST = 'token.sensenova.cn';
  var MODEL = 'sensenova-u1.6-lite';
  var POWERSHELL = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
  var EXT = '';
  var KEY_STORE = 'snb_key';
  var TMP = pathMod.join(os.tmpdir(), 'SenseNovaBridge');

  var RATIOS = [
    { label: '自动', w: 0, h: 0 },
    { label: '1:1', w: 1, h: 1 },
    { label: '4:3', w: 4, h: 3 },
    { label: '3:4', w: 3, h: 4 },
    { label: '16:9', w: 16, h: 9 },
    { label: '9:16', w: 9, h: 16 },
    { label: '3:2', w: 3, h: 2 },
    { label: '2:3', w: 2, h: 3 }
  ];

  var PRESETS = [
    '保持主体完全不变，换成纯白无缝背景，柔光，电商主图',
    '只新增指定元素，其余像素、背景、光影、颗粒完全不变，不要重绘已有内容',
    '保持构图与主体，背景换成浅灰渐变，高级质感',
    '去掉画面里的杂乱元素，保留产品细节，干净通透'
  ];

  var state = {
    key: '',
    ref: null,          // {path,w,h,x,y,rw,rh}
    ratio: 0,
    sizeClass: '2K',
    sizeMode: 'fit',
    enhance: false,
    matchTex: true,
    stretch: true,
    watermark: false,
    busy: false,
    tmp: '',
    doc: null,
    proxy: '',
    layerOnly: true,
    autoAlign: true
  };
  var statusBase = '';
  var statusKind = '';

  // ---------- 基础 ----------
  function $(id) { return document.getElementById(id); }

  var BUSY_IDS = ['key', 'saveKey', 'testKey', 'clearKey', 'refSel', 'refDoc', 'refClear',
    'layerOnly', 'autoAlign', 'prompt', 'stretch', 'wm', 'enhance', 'matchTex', 'feather', 'run'];
  // 长任务期间把全部参数控件锁住：避免等待 20–40 秒时改 Key/图层/对齐/质感，导致请求与回填参数不一致
  function setBusy(b) {
    state.busy = !!b;
    for (var i = 0; i < BUSY_IDS.length; i++) {
      var el = $(BUSY_IDS[i]);
      if (el) el.disabled = !!b;
    }
    var btn = $('run');
    if (btn) {
      btn.disabled = !!b;
      btn.classList.toggle('busy', !!b);
    }
  }

  function setStatus(msg, kind) {
    statusBase = msg;
    statusKind = kind || '';
    var el = $('status');
    el.textContent = msg;
    el.className = 'status' + (kind ? ' ' + kind : '');
  }

  function setDot(kind) {
    $('dot').className = 'dot' + (kind ? ' ' + kind : '');
  }

  // 关键步骤落一行日志，出问题时能回溯（不含 Key）
  function logLine(s) {
    try {
      if (!state.tmp) return;
      var logFile = pathMod.join(state.tmp, 'log.txt');
      fs.appendFileSync(logFile,
        new Date().toISOString() + ' ' + s + '\r\n');
      // 长期使用不能无限涨：超过 2MB 就只留尾部约 1.2MB
      var st = fs.statSync(logFile);
      if (st.size > 2 * 1024 * 1024) {
        var old = fs.readFileSync(logFile, 'utf8');
        fs.writeFileSync(logFile, old.slice(-Math.floor(1.2 * 1024 * 1024)), 'utf8');
      }
    } catch (e) { }
  }

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  // 读 PNG 头拿真实像素尺寸：判断有没有被缩放
  function pngDim(buf) {
    try {
      if (buf && buf.length > 24 && buf.toString('ascii', 12, 16) === 'IHDR') {
        return buf.readUInt32BE(16) + 'x' + buf.readUInt32BE(20);
      }
    } catch (e) { }
    return '?';
  }

  // ---------- 自动对齐：模型重绘会让内容轻微缩放/平移，回填前用配准把生成图对回参考图 ----------
  function imageGrayFrom(path, tw, th) {
    return new Promise(function (resolve) {
      try {
        var b64 = fs.readFileSync(path).toString('base64');
        var img = new Image();
        img.onload = function () {
          try {
            var cv = document.createElement('canvas');
            cv.width = tw; cv.height = th;
            var ctx = cv.getContext('2d');
            ctx.drawImage(img, 0, 0, tw, th);
            var px = ctx.getImageData(0, 0, tw, th).data;
            var g = new Float32Array(tw * th);
            for (var i = 0, j = 0; i < px.length; i += 4, j++) {
              g[j] = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
            }
            resolve({ w: tw, h: th, g: g });
          } catch (e) { resolve(null); }
        };
        img.onerror = function () { resolve(null); };
        img.src = 'data:image/png;base64,' + b64;
      } catch (e) { resolve(null); }
    });
  }

  // 在缩小图上做小块匹配 + RANSAC，求相似变换：生成图坐标 = s × 参考图坐标 + t
  function estimateAlign(refPath, outPath, W, H) {
    return new Promise(function (resolve) {
      var tw = Math.min(223, W);
      if (tw < 80) { resolve(null); return; }
      var th = Math.round(tw * H / W);
      if (th > 360) { tw = Math.max(80, Math.round(tw * 360 / th)); th = 360; }
      if (th < 60) { resolve(null); return; }
      Promise.all([imageGrayFrom(refPath, tw, th), imageGrayFrom(outPath, tw, th)]).then(function (rr) {
        try {
          if (!rr[0] || !rr[1]) { resolve(null); return; }
          var A = rr[0].g, B = rr[1].g;
          var PS = 24, HALF = 12, STEP = 16, SR = 6, NN = PS * PS;
          var patch = new Float32Array(NN);
          var matches = [];
          for (var cy = HALF; cy + HALF <= th; cy += STEP) {
            for (var cx = HALF; cx + HALF <= tw; cx += STEP) {
              var sum = 0, sum2 = 0, k = 0;
              for (var py = -HALF; py < HALF; py++) {
                var base = (cy + py) * tw + cx - HALF;
                for (var px = 0; px < PS; px++) { var v = A[base + px]; patch[k++] = v; sum += v; sum2 += v * v; }
              }
              var d0 = sum2 - sum * sum / NN;
              if (d0 < 36 * NN) continue;
              var best = -2, bdx = 0, bdy = 0;
              for (var dy = -SR; dy <= SR; dy++) {
                var y0 = cy + dy - HALF; if (y0 < 0 || y0 + PS > th) continue;
                for (var dx = -SR; dx <= SR; dx++) {
                  var x0 = cx + dx - HALF; if (x0 < 0 || x0 + PS > tw) continue;
                  var qs = 0, qs2 = 0, cross = 0, k2 = 0;
                  for (var yy = 0; yy < PS; yy++) {
                    var off = (y0 + yy) * tw + x0;
                    for (var xx = 0; xx < PS; xx++) {
                      var q = B[off + xx]; qs += q; qs2 += q * q; cross += q * patch[k2++];
                    }
                  }
                  var qd = qs2 - qs * qs / NN;
                  if (qd <= 1e-6) continue;
                  var corr = (cross - qs * sum / NN) / Math.sqrt(d0 * qd);
                  if (corr > best) { best = corr; bdx = dx; bdy = dy; }
                }
              }
              if (best > 0.93) matches.push([cx, cy, bdx, bdy]);
            }
          }
          if (matches.length < 10) { resolve(null); return; }
          var seed = 1234567;
          function rnd() { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; }
          var bestS = 1, bestTx = 0, bestTy = 0, bestCount = 0;
          var iters = Math.min(3000, matches.length * matches.length * 3);
          for (var it = 0; it < iters; it++) {
            var i1 = Math.floor(rnd() * matches.length), i2 = Math.floor(rnd() * matches.length);
            if (i1 === i2) continue;
            var m1 = matches[i1], m2 = matches[i2];
            var vx = m1[0] - m2[0], vy = m1[1] - m2[1]; var vd = vx * vx + vy * vy; if (vd < 64) continue;
            var s = ((m1[0] + m1[2] - m2[0] - m2[2]) * vx + (m1[1] + m1[3] - m2[1] - m2[3]) * vy) / vd;
            if (!(s > 0.95 && s < 1.05)) continue;
            var tx = m1[0] + m1[2] - s * m1[0], ty = m1[1] + m1[3] - s * m1[1];
            var cnt = 0;
            for (var i3 = 0; i3 < matches.length; i3++) {
              var m3 = matches[i3];
              if (Math.abs(s * m3[0] + tx - m3[0] - m3[2]) <= 1.2 && Math.abs(s * m3[1] + ty - m3[1] - m3[3]) <= 1.2) cnt++;
            }
            if (cnt > bestCount) { bestCount = cnt; bestS = s; bestTx = tx; bestTy = ty; }
          }
          if (bestCount < 10) { resolve(null); return; }
          var inl = [], s2 = bestS, tx2 = bestTx, ty2 = bestTy;
          for (var round = 0; round < 3; round++) {
            inl = [];
            for (var i4 = 0; i4 < matches.length; i4++) {
              var m4 = matches[i4];
              if (Math.abs(s2 * m4[0] + tx2 - m4[0] - m4[2]) <= 1.3 && Math.abs(s2 * m4[1] + ty2 - m4[1] - m4[3]) <= 1.3) inl.push(m4);
            }
            if (inl.length < 8) { resolve(null); return; }
            var mx = 0, my = 0, mu = 0, mv = 0;
            for (var i5 = 0; i5 < inl.length; i5++) { var m5 = inl[i5]; mx += m5[0]; my += m5[1]; mu += m5[0] + m5[2]; mv += m5[1] + m5[3]; }
            mx /= inl.length; my /= inl.length; mu /= inl.length; mv /= inl.length;
            var num = 0, den = 0;
            for (var i6 = 0; i6 < inl.length; i6++) {
              var m6 = inl[i6]; var rx = m6[0] - mx, ry = m6[1] - my;
              var ru = m6[0] + m6[2] - mu, rv = m6[1] + m6[3] - mv;
              num += rx * ru + ry * rv; den += rx * rx + ry * ry;
            }
            if (den < 1) { resolve(null); return; }
            s2 = num / den; tx2 = mu - s2 * mx; ty2 = mv - s2 * my;
          }
          var txF = tx2 * (W / tw), tyF = ty2 * (H / th);
          if (Math.abs(1 - s2) > 0.06 || Math.abs(txF) > W * 0.08 || Math.abs(tyF) > H * 0.08) { resolve(null); return; }
          resolve({ s: s2, tx: txF, ty: tyF, inliers: inl.length, matches: matches.length });
        } catch (e) { resolve(null); }
      }).catch(function () { resolve(null); });
    });
  }

  function hostEval(js, timeout) {
    return new Promise(function (resolve) {
      if (!window.__adobe_cep__) { resolve('ERR:no-cep'); return; }
      var done = false;
      var timer = setTimeout(function () {
        if (done) return;
        done = true;
        resolve('ERR:timeout');
      }, timeout || 15000);
      try {
        window.__adobe_cep__.evalScript(js, function (r) {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolve(String(r));
        });
      } catch (e) {
        clearTimeout(timer);
        if (!done) { done = true; resolve('ERR:' + e.message); }
      }
    });
  }

  function parse(raw) {
    if (!raw || typeof raw !== 'string') return null;
    var s = raw.trim();
    if (s.charAt(0) !== '{') return null;
    try { return JSON.parse(s); } catch (e) { return null; }
  }

  // ---------- Key ----------
  function loadKey() {
    try {
      state.key = localStorage.getItem(KEY_STORE) || '';
      $('key').value = state.key;
      $('keyState').textContent = state.key ? '已保存' : '未保存';
    } catch (e) { }
  }

  function saveKey() {
    var v = String($('key').value || '').trim();
    if (!/^sk-[A-Za-z0-9_\-]{8,}$/.test(v)) {
      setStatus('Key 格式不对：应以 sk- 开头', 'bad');
      return false;
    }
    state.key = v;
    try { localStorage.setItem(KEY_STORE, v); } catch (e) { }
    $('keyState').textContent = '已保存';
    setStatus('Key 已保存在本机面板里', 'ok');
    return true;
  }

  // ---------- 文档信息 / 回填区 ----------
  function fillRect() {
    if (!state.doc) return null;
    // 回填区跟着「取参考图」时的矩形走：取完参考图后再改选区/切层，也不会让参考图和落点错位
    if (state.ref && state.ref.rw > 0 && state.ref.rh > 0) {
      return { x: state.ref.x, y: state.ref.y, w: state.ref.rw, h: state.ref.rh };
    }
    if (state.doc.sel && state.doc.sel.w > 0 && state.doc.sel.h > 0) return state.doc.sel;
    if (state.layerOnly) {
      var lb = state.doc.layerBox;
      if (lb && lb.w > 0 && lb.h > 0) return lb;
      return { x: 0, y: 0, w: 0, h: 0 };
    }
    return { x: 0, y: 0, w: state.doc.w, h: state.doc.h };
  }

  function renderFill() {
    var f = fillRect();
    var el = $('fillInfo');
    if (!f) { el.textContent = '未就绪'; return; }
    var tag = state.ref
      ? (state.ref.mode === 'selection' ? '（选区）' : (state.ref.layerOnly ? '（当前层）' : '（整幅）'))
      : (state.doc && state.doc.sel ? '（选区）' : (state.layerOnly ? '（当前层）' : '（整幅）'));
    el.textContent = f.w + '×' + f.h + tag;
  }

  async function refreshInfo() {
    var raw = await hostEval('getInfo()', 8000);
    var info = parse(raw);
    if (!info || !info.doc) {
      state.doc = null;
      setDot('bad');
      $('fillInfo').textContent = '没有打开的文档';
      return false;
    }
    state.doc = info;
    setDot('ok');
    renderFill();
    return true;
  }

  // ---------- 参考图 ----------
  async function grabRef(mode) {
    if (state.busy) return;
    setBusy(true);
    try {
      var okDoc = await refreshInfo();
      if (!okDoc) { setStatus('先在 Photoshop 里打开一张图', 'bad'); return; }
      if (mode === 'selection' && !(state.doc.sel && state.doc.sel.w > 1)) {
        setStatus('当前没有选区：用选框工具拉一个，或点「取整幅」', 'bad');
        return;
      }
      if (state.layerOnly && !state.doc.layerBox) {
        setStatus('当前图层是空的，选一个有内容的图层再取图', 'bad');
        return;
      }
      setStatus(state.layerOnly ? '正在导出当前图层（不拍其他层）…' : '正在导出参考图…');
      if (!state.tmp) state.tmp = String(await hostEval('tempDir()', 6000));
      var out = pathMod.join(state.tmp, 'ref_' + Date.now() + '.png');
      var raw = await hostEval(
        'exportRef(' + JSON.stringify(mode) + ',' + JSON.stringify(out) + ',2048,' +
          (state.layerOnly ? 'true' : 'false') + ')',
        30000
      );
      var r = parse(raw);
      if (!r || !r.ok) {
        setStatus('导出失败：' + (r ? '返回异常' : String(raw).slice(0, 120)), 'bad');
        return;
      }
      r.mode = mode;
      state.ref = r;
      renderFill();
      $('refState').textContent = r.w + '×' + r.h;
      $('refThumb').innerHTML = '';
      var img = document.createElement('img');
      img.src = 'file:///' + String(r.path).replace(/\\/g, '/').replace(/^\//, '');
      $('refThumb').appendChild(img);
      setStatus('参考图已就绪' + (r.layerOnly ? '（仅当前图层）' : '') + '：' + r.w + '×' + r.h, 'ok');
    } finally {
      setBusy(false);
    }
  }

  function clearRef() {
    state.ref = null;
    $('refState').textContent = '无（走文生图）';
    $('refThumb').innerHTML = '<span>有参考图时走 /images/edits，没有则走 /images/generations</span>';
    renderFill();
  }

  // ---------- 尺寸 ----------
  function gcd(a, b) { while (b) { var t = a % b; a = b; b = t; } return a; }

  function pxSize() {
    // 跟选区：按回填区实际像素出图，避免「2K 出图 → 缩小一半」带来的二次锐化
    if (state.sizeMode === 'fit') {
      var f = fillRect();
      if (!f || f.w < 1 || f.h < 1) return null;
      // 在 API 允许的合法尺寸里找「比例最接近回填区」的那个：
      // 宽高都是 32 的倍数，512..4096，长宽比 <=3:1。
      // 不能把两边单独 clamp 到 512（小选区会被拉扁/拉长：446×684 以前被
      // 凑成 512×672，比例差 17%，回填后冰块左右全压扁、位置全偏）。
      // 例：944×1680 → 1888×3360（2×，误差 0）；446×684 → 960×1472（误差 0.02%）。
      // 面积上限 6×（至少给到 512²），避免小选区被选到 4096 级大图烧时间。
      var bestW = 0, bestH = 0, bestErr = 1e9, bestDiff = 1e9;
      var ar = f.w / f.h;
      var maxArea = Math.max(512 * 512, f.w * f.h * 6);
      for (var cw = 512; cw <= 4096; cw += 32) {
        var ch = Math.round(cw * f.h / f.w / 32) * 32;
        if (ch < 512 || ch > 4096) continue;
        if (Math.max(cw, ch) > 3 * Math.min(cw, ch)) continue;
        var area = cw * ch;
        if (area > maxArea) continue;
        var err = Math.abs((cw / ch) / ar - 1);
        var diff = Math.abs(Math.log(area / (f.w * f.h)));
        if (err < bestErr - 1e-12 || (Math.abs(err - bestErr) <= 1e-12 && diff < bestDiff)) {
          bestW = cw; bestH = ch; bestErr = err; bestDiff = diff;
        }
      }
      if (bestW) return bestW + 'x' + bestH;
      // 理论上不会走到：回填区比例 >3:1 时才可能没有合法尺寸，交回 server 报错更清楚
      var fw = Math.max(512, Math.min(4096, Math.round(f.w / 32) * 32));
      var fh = Math.max(512, Math.min(4096, Math.round(f.h / 32) * 32));
      return fw + 'x' + fh;
    }
    var r = RATIOS[state.ratio];
    if (!r || !r.w) return null;
    var long = state.sizeClass === '4K' ? 4096 : 2048;
    var w, h;
    if (r.w >= r.h) { w = long; h = long * r.h / r.w; }
    else { h = long; w = long * r.w / r.h; }
    w = Math.round(w / 32) * 32;
    h = Math.round(h / 32) * 32;
    w = Math.max(512, Math.min(4096, w));
    h = Math.max(512, Math.min(4096, h));
    return w + 'x' + h;
  }

  function renderChips() {
    var box = $('ratios');
    box.innerHTML = '';
    RATIOS.forEach(function (r, i) {
      var c = document.createElement('span');
      c.className = 'chip' + (i === state.ratio ? ' on' : '');
      c.textContent = r.label;
      c.onclick = function () { if (state.busy) return; state.ratio = i; renderChips(); };
      box.appendChild(c);
    });
    $('ratioHint').textContent = RATIOS[state.ratio].label;

    var sb = $('sizes');
    sb.innerHTML = '';
    [{ k: 'fit', l: '跟选区' }, { k: '2K', l: '2K' }, { k: '4K', l: '4K' }].forEach(function (m) {
      var c = document.createElement('span');
      c.className = 'chip' + (m.k === state.sizeMode ? ' on' : '');
      c.textContent = m.l;
      c.title = m.k === 'fit' ? '优先用与回填区完全同比例的合法尺寸，再精确缩回' : ('长边 ' + m.k);
      c.onclick = function () {
        if (state.busy) return;
        state.sizeMode = m.k;
        if (m.k !== 'fit') state.sizeClass = m.k;
        renderChips();
      };
      sb.appendChild(c);
    });
  }

  // ---------- HTTP ----------
  function apiError(status, body) {
    var msg = '';
    try {
      var j = JSON.parse(body);
      msg = (j.error && (j.error.message || j.error.code)) || j.message || '';
    } catch (e) { msg = String(body || '').slice(0, 160); }
    if (status === 401 || status === 403) return 'Key 无效或没有权限（HTTP ' + status + '）';
    if (status === 429) return '触发限流或额度用完（HTTP 429）' + (msg ? '：' + msg : '');
    return 'HTTP ' + status + (msg ? '：' + msg : '');
  }

  function apiPostNode(endpoint, body) {
    return new Promise(function (resolve, reject) {
      var payload = Buffer.from(JSON.stringify(body), 'utf8');
      var req = https.request({
        hostname: API_HOST,
        port: 443,
        path: '/v1/images/' + endpoint,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': payload.length,
          'Authorization': 'Bearer ' + state.key
        }
      }, function (res) {
        var chunks = [];
        res.on('data', function (c) { chunks.push(c); });
        res.on('end', function () {
          var text = Buffer.concat(chunks).toString('utf8');
          if (res.statusCode >= 200 && res.statusCode < 300) {
            try { resolve(JSON.parse(text)); }
            catch (e) {
              var e1 = new Error('返回不是 JSON：' + text.slice(0, 120));
              e1.apiError = true;
              reject(e1);
            }
          } else {
            var e2 = new Error(apiError(res.statusCode, text));
            e2.apiError = true;
            reject(e2);
          }
        });
      });
      req.setTimeout(240000, function () { req.destroy(new Error('请求超时（240s）')); });
      req.on('error', function (e) { reject(e); });
      req.write(payload);
      req.end();
    });
  }

  // 本机安全软件会按进程拦网：CEP 直连报 EACCES，而系统进程能通
  function apiBlocked(e) {
    var c = e && e.code;
    return c === 'EACCES' || c === 'EPERM' || c === 'ENETUNREACH' ||
      c === 'EHOSTUNREACH' || c === 'ECONNREFUSED' || c === 'ECONNRESET';
  }

  // 备用通道：交给 powershell 子进程发请求，Key 只放环境变量，不进命令行
  function apiPostPs(endpoint, body) {
    return new Promise(function (resolve, reject) {
      if (!state.tmp) { reject(new Error('临时目录未就绪')); return; }
      var ext = EXT;
      if (!ext) {
        try { ext = String(window.__adobe_cep__.getSystemPath('extension')); } catch (e) { }
      }
      if (!ext) { reject(new Error('取不到插件目录')); return; }

      var tag = Date.now() + '_' + Math.floor(Math.random() * 1000);
      var bf = pathMod.join(state.tmp, 'api_' + tag + '.json');
      var of = pathMod.join(state.tmp, 'api_' + tag + '.out');

      fs.writeFileSync(bf, JSON.stringify(body), 'utf8');
      try { logLine('ps post ' + endpoint + ' body=' + fs.statSync(bf).size + 'B'); } catch (e) { }

      var env = Object.assign({}, process.env);
      env.SNB_KEY = state.key;

      var p;
      try {
        p = cp.spawn(POWERSHELL, [
          '-NoProfile', '-ExecutionPolicy', 'Bypass',
          '-File', pathMod.join(ext, 'api.ps1'),
          '-Endpoint', endpoint,
          '-BodyFile', bf,
          '-OutFile', of
        ], { windowsHide: true, env: env });
      } catch (eSpawn) {
        try { fs.unlinkSync(bf); } catch (e0) { }
        reject(new Error('拉不起系统通道：' + eSpawn.message));
        return;
      }

      var timer = setTimeout(function () {
        try { p.kill(); } catch (e) { }
        reject(new Error('系统通道超时（300s）'));
      }, 300000);

      p.on('error', function (e) {
        clearTimeout(timer);
        try { fs.unlinkSync(bf); } catch (e0) { }
        reject(new Error('拉不起系统通道：' + e.message));
      });

      p.on('close', function (exitCode) {
        clearTimeout(timer);
        try { fs.unlinkSync(bf); } catch (e) { }

        var errFile = of + '.err';
        var outSize = -1;
        try { if (fs.existsSync(of)) outSize = fs.statSync(of).size; } catch (e) { }
        logLine('ps ' + endpoint + ' exit=' + exitCode + ' out=' + outSize);

        if (fs.existsSync(errFile)) {
          var raw = '';
          try { raw = fs.readFileSync(errFile, 'utf8').replace(/^\uFEFF/, ''); } catch (e) { }
          try { fs.unlinkSync(errFile); } catch (e) { }
          var i = raw.indexOf('|');
          var code = parseInt(raw.slice(0, i), 10) || 0;
          var msg = i >= 0 ? raw.slice(i + 1) : raw;
          logLine('ps err code=' + code + ' msg=' + msg.slice(0, 200));
          if (code) reject(new Error(apiError(code, msg)));
          else reject(new Error(msg || '系统通道失败'));
          return;
        }

        if (outSize < 0) {
          var why = (exitCode === 0 || exitCode === 1)
            ? '系统通道没产出文件（exit=' + exitCode + '）'
            : '系统通道被拦截（exit=' + exitCode + '）：安全软件禁止面板启动子进程';
          reject(new Error(why));
          return;
        }

        try {
          var txt = fs.readFileSync(of, 'utf8').replace(/^\uFEFF/, '').trim();
          fs.unlinkSync(of);
          if (!txt) {
            reject(new Error('系统通道返回空内容（exit=' + exitCode + '）'));
            return;
          }
          try {
            resolve(JSON.parse(txt));
          } catch (e3) {
            reject(new Error('系统通道返回的不是 JSON：' + txt.slice(0, 120)));
          }
        } catch (e4) {
          reject(new Error('系统通道读取失败：' + e4.message));
        }
      });
    });
  }

  // ---------- 代理隧道通道 ----------
  // 安全软件按进程拦外网时，连本机代理通常是放行的；让代理去建 443 隧道。
  function proxyCandidates() {
    var out = [];
    [process.env.HTTPS_PROXY, process.env.https_proxy,
     process.env.HTTP_PROXY, process.env.http_proxy].forEach(function (v) {
      if (!v) return;
      var m = String(v).match(/(?:https?:\/\/)?([^:\/]+):(\d+)/);
      if (m) out.push([m[1], parseInt(m[2], 10)]);
    });
    [['127.0.0.1', 10808], ['127.0.0.1', 7890], ['127.0.0.1', 10809], ['127.0.0.1', 7897]]
      .forEach(function (p) {
        for (var i = 0; i < out.length; i++) if (out[i][0] === p[0] && out[i][1] === p[1]) return;
        out.push(p);
      });
    return out;
  }

  function dechunk(buf) {
    var parts = [];
    var i = 0;
    while (i < buf.length) {
      var j = buf.indexOf('\r\n', i);
      if (j < 0) break;
      var size = parseInt(buf.slice(i, j).toString('ascii'), 16);
      if (!isFinite(size) || size <= 0) break;
      parts.push(buf.slice(j + 2, j + 2 + size));
      i = j + 2 + size + 2;
    }
    return parts.length ? Buffer.concat(parts) : buf;
  }

  function proxyPost(host, port, endpoint, body) {
    return new Promise(function (resolve, reject) {
      var payload = Buffer.from(JSON.stringify(body), 'utf8');
      var req = http.request({
        host: host, port: port, method: 'CONNECT',
        path: API_HOST + ':443'
      }, function () { });
      var settled = false;
      function fail(e) { if (settled) return; settled = true; reject(e); }

      req.setTimeout(4000, function () { req.destroy(); fail(new Error('代理连接超时')); });

      req.on('connect', function (res, socket) {
        if (res.statusCode !== 200) {
          socket.destroy();
          fail(new Error('代理拒绝 CONNECT ' + res.statusCode));
          return;
        }
        var s = tls.connect({ socket: socket, servername: API_HOST }, function () {
          var head = 'POST /v1/images/' + endpoint + ' HTTP/1.1\r\n' +
            'Host: ' + API_HOST + '\r\n' +
            'Authorization: Bearer ' + state.key + '\r\n' +
            'Content-Type: application/json\r\n' +
            'Content-Length: ' + payload.length + '\r\n' +
            'Connection: close\r\n\r\n';
          s.write(head);
          s.write(payload);
        });

        var chunks = [];
        s.on('data', function (d) { chunks.push(d); });
        s.on('error', fail);
        s.on('end', function () {
          if (settled) return;
          var raw = Buffer.concat(chunks);
          var sep = raw.indexOf('\r\n\r\n');
          if (sep < 0) { fail(new Error('代理返回格式异常')); return; }
          var headTxt = raw.slice(0, sep).toString('utf8');
          var bodyBuf = raw.slice(sep + 4);
          var lines = headTxt.split('\r\n');
          var status = parseInt((lines[0] || '').split(' ')[1], 10) || 0;
          var chunked = /transfer-encoding:\s*chunked/i.test(headTxt);
          if (chunked) bodyBuf = dechunk(bodyBuf);
          var text = bodyBuf.toString('utf8');
          settled = true;
          if (status >= 200 && status < 300) {
            try { resolve(JSON.parse(text)); }
            catch (e) { reject(new Error('返回不是 JSON：' + text.slice(0, 120))); }
          } else {
            var err = new Error(apiError(status, text));
            err.apiError = true;
            reject(err);
          }
        });
      });

      req.on('error', fail);
      req.end();
    });
  }

  function proxyGet(host, port, url) {
    return new Promise(function (resolve, reject) {
      var u;
      try { u = new URL(url); } catch (e) { reject(new Error('图片地址无效')); return; }

      var req = http.request({
        host: host, port: port, method: 'CONNECT',
        path: u.hostname + ':443'
      }, function () { });
      var settled = false;
      function fail(e) { if (!settled) { settled = true; reject(e); } }

      req.setTimeout(4000, function () { req.destroy(); fail(new Error('代理连接超时')); });

      req.on('connect', function (res, socket) {
        if (res.statusCode !== 200) { socket.destroy(); fail(new Error('代理拒绝 CONNECT')); return; }
        var s = tls.connect({ socket: socket, servername: u.hostname }, function () {
          s.write('GET ' + u.pathname + (u.search || '') + ' HTTP/1.1\r\n' +
            'Host: ' + u.hostname + '\r\n' +
            'Accept: image/*\r\n' +
            'Connection: close\r\n\r\n');
        });
        var chunks = [];
        s.on('data', function (d) { chunks.push(d); });
        s.on('error', fail);
        s.on('end', function () {
          if (settled) return;
          var raw = Buffer.concat(chunks);
          var sep = raw.indexOf('\r\n\r\n');
          if (sep < 0) { fail(new Error('代理返回格式异常')); return; }
          var headTxt = raw.slice(0, sep).toString('utf8');
          var status = parseInt((headTxt.split('\r\n')[0] || '').split(' ')[1], 10) || 0;
          var body = raw.slice(sep + 4);
          if (/transfer-encoding:\s*chunked/i.test(headTxt)) body = dechunk(body);
          settled = true;
          if (status === 200 && body.length) resolve(body);
          else reject(new Error('下载失败 HTTP ' + status));
        });
      });

      req.on('error', fail);
      req.end();
    });
  }

  function apiPostProxy(endpoint, body) {    var list = state.proxy ? [state.proxy] : proxyCandidates();
    var chain = Promise.reject(new Error('no proxy'));
    list.forEach(function (cand) {
      var h = typeof cand === 'string' ? cand.split(':')[0] : cand[0];
      var p = typeof cand === 'string' ? parseInt(cand.split(':')[1], 10) : cand[1];
      chain = chain.catch(function (err) {
        // 401/400 这类是接口答复，不是代理不可用，直接上抛，别继续换端口
        if (err && err.apiError) throw err;
        return proxyPost(h, p, endpoint, body).then(function (r) {
          state.proxy = h + ':' + p;
          logLine('proxy ok ' + h + ':' + p);
          return r;
        });
      });
    });
    return chain;
  }

  function apiPost(endpoint, body) {
    return apiPostNode(endpoint, body).catch(function (e) {
      if (e && e.apiError) throw e;
      if (!apiBlocked(e)) throw e;
      logLine('direct blocked ' + (e.code || e.message));
      setStatus('直连被拦，走本机代理等待出图…（约 10–60 秒）');
      return apiPostProxy(endpoint, body).catch(function (e2) {
        if (e2 && e2.apiError) throw e2;
        logLine('proxy fail ' + (e2 && e2.message));
        setStatus('代理不通，改走系统通道等待出图…');
        return apiPostPs(endpoint, body);
      });
    });
  }

  // 成片只给临时链接时：直连被拦就交给系统通道下载
  function downloadBinary(url) {
    return httpsGetBinary(url).catch(function (e) {
      if (!apiBlocked(e)) throw e;
      logLine('download blocked ' + (e.code || e.message));
      var list = state.proxy ? [state.proxy] : proxyCandidates();
      var chain = Promise.reject(new Error('no proxy'));
      list.forEach(function (cand) {
        var h = typeof cand === 'string' ? cand.split(':')[0] : cand[0];
        var p = typeof cand === 'string' ? parseInt(cand.split(':')[1], 10) : cand[1];
        chain = chain.catch(function () { return proxyGet(h, p, url); });
      });
      return chain.catch(function (e2) {
        logLine('download proxy fail ' + (e2 && e2.message));
        return downloadViaPs(url);
      });
    });
  }

  function downloadViaPs(url) {
    return new Promise(function (resolve, reject) {
      if (!state.tmp) { reject(new Error('临时目录未就绪')); return; }
      var ext = EXT;
      if (!ext) {
        try { ext = String(window.__adobe_cep__.getSystemPath('extension')); } catch (e2) { }
      }
      if (!ext) { reject(new Error('取不到插件目录')); return; }

      var out = pathMod.join(state.tmp, 'dl_' + Date.now() + '.bin');
      var timer = null;
      var p = null;
      var settled = false;
      function cleanOut() {
        try { if (fs.existsSync(out)) fs.unlinkSync(out); } catch (e) { }
      }
      function fail(msg) {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        cleanOut();
        reject(new Error(msg));
      }

      try {
        p = cp.spawn(POWERSHELL, [
          '-NoProfile', '-ExecutionPolicy', 'Bypass',
          '-File', pathMod.join(ext, 'api.ps1'),
          '-Url', url,
          '-OutFile', out
        ], { windowsHide: true });
      } catch (eSpawn) {
        fail('拉不起系统通道：' + eSpawn.message);
        return;
      }

      timer = setTimeout(function () {
        try { p.kill(); } catch (e3) { }
        fail('系统通道下载超时（300s）');
      }, 300000);

      p.on('error', function (e4) {
        fail('拉不起系统通道：' + e4.message);
      });

      p.on('close', function (exitCode) {
        if (settled) return;
        clearTimeout(timer);
        var errFile = out + '.err';
        if (fs.existsSync(errFile)) {
          var msg = '';
          try { msg = fs.readFileSync(errFile, 'utf8'); } catch (e5) { }
          try { fs.unlinkSync(errFile); } catch (e6) { }
          fail('下载失败：' + String(msg || '（无错误详情）').slice(0, 120));
          return;
        }
        // 不能假设失败时一定有 .err：先看退出码与产物，再读盘，否则会把真正的错误吞成“异常”
        if (exitCode !== 0) {
          fail('系统通道下载失败（exit=' + exitCode + '）');
          return;
        }
        if (!fs.existsSync(out)) {
          fail('系统通道下载失败：没有产出文件（exit=' + exitCode + '）');
          return;
        }
        var buf;
        try {
          buf = fs.readFileSync(out);
        } catch (e7) {
          fail('系统通道下载读取失败：' + e7.message);
          return;
        }
        cleanOut();
        if (buf.length < 20000) { settled = true; reject(new Error('图片数据异常（' + buf.length + ' 字节）')); return; }
        settled = true;
        resolve(buf);
      });
    });
  }

  function httpsGetBinary(url) {
    return new Promise(function (resolve, reject) {
      var u;
      try { u = new URL(url); } catch (e) { reject(new Error('图片地址无效')); return; }
      https.get({
        hostname: u.hostname,
        path: u.pathname + (u.search || ''),
        headers: { 'Accept': 'image/*' }
      }, function (res) {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          httpsGetBinary(res.headers.location).then(resolve, reject);
          return;
        }
        if (res.statusCode !== 200) { reject(new Error('下载图片失败 HTTP ' + res.statusCode)); return; }
        var chunks = [];
        res.on('data', function (c) { chunks.push(c); });
        res.on('end', function () { resolve(Buffer.concat(chunks)); });
      }).on('error', reject);
    });
  }

  // ---------- 主流程 ----------
  function buildBody(prompt, ref) {
    var hasRef = !!ref;
    var size = pxSize();
    var body = {
      model: MODEL,
      prompt: prompt,
      n: 1,
      watermark: state.watermark,
      prompt_extend: !!state.enhance,
      response_format: 'b64_json'
    };
    if (hasRef) {
      var b64 = fs.readFileSync(ref.path).toString('base64');
      body.images = [{ image_url: 'data:image/png;base64,' + b64 }];
      body.size = size || 'auto';
    } else {
      body.size = size || (state.sizeClass === '4K' ? '4K' : '2K');
    }
    return { body: body, hasRef: hasRef };
  }

  async function run() {
    if (state.busy) { setStatus('上一步还在跑，稍等'); return; }
    if (!state.key) { setStatus('先填 API Key', 'bad'); return; }
    var prompt = String($('prompt').value || '').trim();
    if (!prompt) { setStatus('提示词是空的', 'bad'); return; }
    if (!(await refreshInfo())) { setStatus('没有打开的文档', 'bad'); return; }
    if (state.layerOnly && state.ref && state.ref.layerOnly && state.ref.layerId &&
        state.doc.layerId !== state.ref.layerId) {
      setStatus('当前选中的图层和参考图不是同一层，请重新点「取整幅／取选区」', 'bad');
      return;
    }

    // 本次任务使用独立快照：等待出图期间即使界面状态变化，也不会中途换参考图/对齐/回填参数
    var task = {
      ref: state.ref,
      layerOnly: state.layerOnly,
      autoAlign: state.autoAlign,
      stretch: state.stretch,
      matchTex: state.matchTex,
      docId: state.doc.docId,
      docW: state.doc.w,
      docH: state.doc.h
    };
    var feather = parseInt($('feather').value, 10);
    if (!isFinite(feather) || feather < 0) feather = 0;
    if (feather > 80) feather = 80;
    setBusy(true);
    var tick = null;
    try {
      if (!state.tmp) state.tmp = String(await hostEval('tempDir()', 6000));
      // 开始就固定回填区：等图期间 PS 里换选区/换活动层都不会让回填错位
      var fill = fillRect();
      if (!fill || !(fill.w > 0 && fill.h > 0)) {
        throw new Error('当前图层是空的，或没有可回填的区域');
      }
      var aboveId = (task.layerOnly && task.ref && task.ref.layerOnly && task.ref.layerId) ? task.ref.layerId : 0;
      var built = buildBody(prompt, task.ref);
      var endpoint = built.hasRef ? 'edits' : 'generations';
      setStatus((built.hasRef ? '正在按参考图改图' : '正在文生图') + '（' + (built.body.size) + '）…');

      var t0 = Date.now();
      // 等待模型时每秒显示已等待秒数，别让「改走代理…」看起来像卡住
      tick = setInterval(function () {
        if (statusKind) return;
        $('status').textContent = statusBase + ' · ' + Math.round((Date.now() - t0) / 1000) + 's';
      }, 1000);
      var res = await apiPost(endpoint, built.body);
      var item = res && res.data && res.data[0];
      if (!item) throw new Error('返回里没有图片');

      var buf;
      if (item.b64_json) {
        buf = Buffer.from(item.b64_json, 'base64');
      } else if (item.url) {
        setStatus('已出图，正在下载…');
        buf = await downloadBinary(item.url);
      } else {
        throw new Error('返回里既没有 b64_json 也没有 url');
      }
      if (!buf || buf.length < 20000) throw new Error('图片数据异常（' + (buf ? buf.length : 0) + ' 字节）');

      var file = pathMod.join(state.tmp, 'shot_' + Date.now() + '.png');
      fs.writeFileSync(file, buf);
      setStatus('已出图，正在对齐并回填 Photoshop…');

      // 记录出图像素与回填区尺寸：两者一致说明没有缩放，锐度就只来自模型本身
      logLine('img ' + pngDim(buf) + ' | fill ' + fill.w + 'x' + fill.h +
        ' | feather ' + feather + ' | tex ' + (task.matchTex ? 1 : 0));

      // 自动对齐：模型重绘常有 1~2% 的整体缩放/平移，直接回填会在羽化边界露接缝。
      // 匹配出 s,t 后，不再按原 fill 矩形拉伸整张图，而是把整个图乘以 1/s
      // 并平移到对齐位置（少掉的那几像素边缘由原图补上，所以不会留白）。
      var pf = { x: fill.x, y: fill.y, w: fill.w, h: fill.h };
      var alignNote = '';
      if (task.autoAlign && task.ref) {
        setStatus('已出图，正在自动对齐回填…');
        try {
          // estimateAlign 会把两张图都压到回填区的 W:H。stretch=true 时这个非等比拉伸也会
          // 真实发生在回填里，坐标一致；stretch=false 则是「等比覆盖、居中裁切」，比例不同时
          // 不能拿被拉伸过的配准结果去算缩放/位移，宁可跳过对齐，也不能错位。
          var od = pngDim(buf).split('x');
          var oW = parseInt(od[0], 10) || 0;
          var oH = parseInt(od[1], 10) || 0;
          var aspectMismatch = !task.stretch && oW > 0 && oH > 0 &&
            Math.abs((oW / oH) / (fill.w / fill.h) - 1) > 0.005;
          if (aspectMismatch) {
            logLine('align skip: stretch=false and output aspect ' + oW + 'x' + oH +
              ' differs from fill ' + fill.w + 'x' + fill.h);
          } else {
            var al = await estimateAlign(task.ref.path, file, fill.w, fill.h);
            if (al) {
              pf = { x: fill.x - al.tx / al.s, y: fill.y - al.ty / al.s,
                     w: fill.w / al.s, h: fill.h / al.s };
              alignNote = ' · 对齐×' + al.s.toFixed(3);
              logLine('align ok s=' + al.s.toFixed(4) + ' tx=' + al.tx.toFixed(2) +
                ' ty=' + al.ty.toFixed(2) + ' inliers=' + al.inliers + '/' + al.matches);
            } else {
              logLine('align skip');
            }
          }
        } catch (eAl) { logLine('align err ' + eAl.message); }
      }

      // 等待期间的文档切换/画布缩放保护：回填坐标是按开始时的文档算的，不对就绝不落层
      var nowInfo = parse(await hostEval('getInfo()', 8000));
      if (!nowInfo || !nowInfo.doc || nowInfo.docId !== task.docId ||
          nowInfo.w !== task.docW || nowInfo.h !== task.docH) {
        throw new Error('等待期间 Photoshop 文档或画布已变化，已停止回填');
      }

      var raw = await hostEval(
        'placeImage(' + JSON.stringify(file) + ',' +
        pf.x + ',' + pf.y + ',' + pf.w + ',' + pf.h + ',' +
        (task.stretch ? 'true' : 'false') + ',' + feather + ',' +
        (task.matchTex ? 'true' : 'false') + ',' + aboveId + ')',
        60000
      );
      var r = parse(raw);
      if (!r || !r.ok) throw new Error('回填失败：' + String(raw).slice(0, 120));
      logLine('mask ' + (r.masked ? 'ok' : (r.maskError ? 'FAIL ' + r.maskError : 'off')));

      setStatus('完成 · ' + r.layer + ' · ' + r.w + '×' + r.h +
        (r.masked ? ' · 羽化' : '') + (r.textured ? ' · 质感匹配' : '') +
        (r.maskError ? ' · 羽化失败：' + String(r.maskError).slice(0, 60) : '') +
        alignNote +
        ' · 用时 ' + ((Date.now() - t0) / 1000).toFixed(1) + 's', 'ok');
      trimTemp();
    } catch (e) {
      setStatus('失败：' + e.message, 'bad');
    } finally {
      if (tick) clearInterval(tick);
      setBusy(false);
    }
  }

  async function testKey() {
    if (state.busy) return;
    if (!saveKey()) return;
    setBusy(true);
    setStatus('正在测试 Key（会消耗 1 次生成额度）…');
    try {
      var res = await apiPost('generations', {
        model: MODEL,
        prompt: '纯灰色背景，无任何文字',
        n: 1,
        size: '512x512',
        watermark: true,
        prompt_extend: false,
        response_format: 'b64_json'
      });
      var ok = !!(res && res.data && res.data[0]);
      setStatus(ok ? 'Key 可用，接口正常' : '返回异常，检查 Key', ok ? 'ok' : 'bad');
    } catch (e) {
      setStatus('测试失败：' + e.message, 'bad');
    } finally {
      setBusy(false);
    }
  }

  // ---------- 临时文件 ----------
  function trimTemp() {
    try {
      if (!state.tmp || !fs.existsSync(state.tmp)) return;
      var files = fs.readdirSync(state.tmp).filter(function (n) {
        return /\.(png|jpg|jpeg|bin|json|out|err)$/i.test(n);
      });
      files.sort();
      var imgs = files.filter(function (n) { return /\.(png|jpg|jpeg)$/i.test(n); });
      var over = imgs.length - 30;
      for (var i = 0; i < files.length; i++) {
        var full = pathMod.join(state.tmp, files[i]);
        var st = fs.statSync(full);
        var old = Date.now() - st.mtimeMs > 6 * 3600 * 1000;
        var isImage = /\.(png|jpg|jpeg)$/i.test(files[i]);
        var overCount = isImage && imgs.indexOf(files[i]) < over;
        if (isImage ? (overCount || old) : old) {
          try { fs.unlinkSync(full); } catch (e) { }
        }
      }
    } catch (e) { }
  }

  // ---------- 启动 ----------
  async function boot() {
    loadKey();
    renderChips();
    $('pLen').textContent = '0 字';

    $('prompt').addEventListener('input', function () {
      $('pLen').textContent = String($('prompt').value || '').length + ' 字';
    });

    if (!window.__adobe_cep__) {
      setStatus('不在 Photoshop 面板里：请先按 README 安装，再从「窗口 → 扩展功能」打开', 'bad');
      setDot('bad');
      return;
    }

    // 每次面板加载都重新 eval host.jsx：插件更新后 ExtendScript 全局可能还留着旧函数
    var ext = '';
    try { ext = String(window.__adobe_cep__.getSystemPath('extension')).replace(/\\/g, '/'); } catch (e) { }
    if (ext) {
      EXT = ext;
      await hostEval('$.evalFile(File(' + JSON.stringify(ext + '/host.jsx') + '))', 20000);
    }
    var probe = await hostEval('typeof getInfo', 6000);
    if (probe !== 'function') {
      setStatus('host.jsx 没加载上：确认插件目录里有这个文件', 'bad');
      setDot('bad');
      return;
    }

    var td = await hostEval('tempDir()', 6000);
    if (/^ERR/.test(td)) { setStatus('临时目录创建失败：' + td, 'bad'); return; }
    state.tmp = td;

    await refreshInfo();
    setStatus('就绪 · 只取当前图层（勾选），有选区按选区');

    $('run').onclick = run;
    $('saveKey').onclick = saveKey;
    $('testKey').onclick = testKey;
    $('clearKey').onclick = function () {
      state.key = '';
      try { localStorage.removeItem(KEY_STORE); } catch (e) { }
      $('key').value = '';
      $('keyState').textContent = '未保存';
      setStatus('已清除 Key');
    };
    $('refSel').onclick = function () { grabRef('selection'); };
    $('refDoc').onclick = function () { grabRef('document'); };
    $('refClear').onclick = clearRef;
    $('layerOnly').onchange = function () {
      state.layerOnly = $('layerOnly').checked;
      if (state.ref) clearRef();
      refreshInfo();
      setStatus('取图范围已切换，请重新取参考图');
    };
    $('autoAlign').onchange = function () { state.autoAlign = $('autoAlign').checked; };
    $('stretch').onchange = function () { state.stretch = $('stretch').checked; };
    $('wm').onchange = function () { state.watermark = $('wm').checked; };
    $('enhance').onchange = function () { state.enhance = $('enhance').checked; };
    $('matchTex').onchange = function () { state.matchTex = $('matchTex').checked; };

    PRESETS.forEach(function (p) {
      var c = document.createElement('span');
      c.className = 'chip';
      c.textContent = p.length > 14 ? p.slice(0, 14) + '…' : p;
      c.title = p;
      c.onclick = function () {
        $('prompt').value = p;
        $('pLen').textContent = p.length + ' 字';
      };
      $('presets').appendChild(c);
    });

    setInterval(function () { if (!state.busy) refreshInfo(); }, 5000);
    setTimeout(trimTemp, 2000);
  }

  boot();
})();
