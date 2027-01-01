/* ============================================================
   日日新 · 生图回填 v0.17.1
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
  var PLAN_MODEL = 'sensenova-6.9-flash';   // 拆层规划专用：关思考后实测稳定输出 JSON 数组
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
    { label: '只改文字', text: '只修改画面中的文字：把「<原文字>」改为「<新文字>」，字号、字体、排版位置、光影、材质、背景完全不变，不重绘其他内容。' },
    { label: '换纯白底', text: '保持产品主体、角度、标签文字完全不变，背景换成纯白无缝底，柔光棚拍，底部保留极浅的接触阴影。' },
    { label: '换场景打光', text: '保持产品主体、标签文字和比例不变，背景换成<场景描述>，光线改成<光位与色温>，产品光影与新环境自然融合。' },
    { label: '去杂物补背景', text: '去掉画面里的杂物和多余元素，用周围背景自然补齐，保留产品与文字，构图、光影和色调不变。' },
    { label: '风格迁移', text: '把这张照片转换成<风格>：保留主体、构图、姿态和画幅比例不变，只改变画风与材质表现。' },
    { label: '产品入场景', text: '把第一张图里的产品放进当前场景：保持产品外观、标签文字和比例不变，光影与场景透视匹配。' }
  ];

  // 自检修正：视觉模型找文字问题，优先结构化 JSON（has_error 明确，不受措辞影响）
  var FIX_SYSTEM = [
    '你是图像校对员。只看画面里的文字，不评价风格、构图、配色。',
    '逐条检查：错字、乱码、缺笔、糊成一团、重复字、被裁断的字、和原提示词不一致的文字。',
    '只输出一个 JSON 对象，不要 Markdown 代码块、不要解释、不要输出其他内容：',
    '{"has_error":false,"issues":[]} 或 {"has_error":true,"issues":[{"position":[x0,y0,x1,y1],"wrong":"错误文字","right":"正确文字"}]}',
    'position 用 0-1000 归一化坐标（相对整图宽高），x0,y0 是左上，x1,y1 是右下。',
    '完全没问题就输出 {"has_error":false,"issues":[]}。'
  ].join(String.fromCharCode(10));

  var state = {
    key: '',
    ref: null,          // 主参考图 {path,w,h,x,y,rw,rh}
    extraRefs: [],      // 辅助参考图，按加入顺序随主图一起送 edits
    ratio: 0,
    sizeClass: '2K',
    sizeMode: 'fit',
    aiExpand: false,     // 生成前先用对话模型扩写短提示词
    matchTex: false,
    stretch: true,
    watermark: false,
    busy: false,
    tmp: '',
    doc: null,
    proxy: '',
    layerOnly: true,
    autoAlign: true,
    ratioCustom: null,  // 模板原生画幅 {w,h,label}
    selfFix: false,     // 生成后自检修正
    nativeFix: true,    // 平台原生自修正（self_correction，默认开；关掉走外部 VLM 循环）
    debug: false,       // 调试落盘：请求体/响应体写 %TEMP%\SenseNovaBridge\debug
    cost: 0,            // 本次会话累计估算费用（元）
    pending: null,      // 已生成但还没回填成功的结果（重试回填用）
    copyTpl: null,      // 海报模板原文（带占位符），文案输入框据此重建
    lastPrompt: '',     // 本次实际使用的提示词
    fixCount: 0,        // 纠错重绘次数
    origin: null,       // 用户最初写的提示词（第一次 AI 改写前快照）
    lastShot: null,     // 本次生成 {path,w,h,layer}
    canceled: false,
    req: null,          // 直连请求，供取消
    psProc: null        // 系统通道子进程，供取消
  };
  var statusBase = '';
  var statusKind = '';

  // ---------- 基础 ----------
  function $(id) { return document.getElementById(id); }

  var BUSY_IDS = ['key', 'saveKey', 'testKey', 'clearKey', 'refSel', 'refDoc', 'refClear',
    'layerOnly', 'autoAlign', 'prompt', 'stretch', 'wm', 'aiExpand', 'matchTex', 'feather', 'run',
    'expandPrompt', 'refAdd', 'refAddSel', 'splitLayers', 'splitRebuild', 'selfFix', 'nativeFix', 'dbg', 'fixRedraw',
    'ssAnalyze', 'ssCancel', 'ssExtract', 'ssExtractAll', 'ssUndo', 'ssRedo', 'ssFeather',
    'ssModeComplete', 'ssModeComponent', 'ssLabels',
    'styleSearch', 'sdFill', 'sdFillEn', 'sdUndo', 'sdClear', 'revPrompt', 'revUndo'];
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
    if (typeof updateResultBtns === 'function') updateResultBtns();
    if (typeof updateRetryBtn === 'function') updateRetryBtn();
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

  function dbgSafeText(s) {
    try {
      return String(s)
        // 响应正文常被 JSON.stringify 过一层，引号会变成 \" ，两种都要能脱敏
        // 结尾引号允许缺失：超长 base64 可能已被截断，不能因为找不到收尾就漏脱敏
        .replace(/(\\?"b64_json\\?"\s*:\s*\\?")[A-Za-z0-9+/=]+(\\?")?/g, function (m, a, b) { b = b || ''; return a + '<base64 ' + (m.length - a.length - b.length) + 'B>' + b; })
        .replace(/data:image\/[a-z+]+;base64,[A-Za-z0-9+/=]+/g, function (m) { return '<base64 ' + m.length + 'B>'; })
        .replace(/sk-[A-Za-z0-9_-]{8,}/g, 'sk-***');
    } catch (e) { return ''; }
  }

  // 调试落盘：开了「调试落盘」才写，出 400 时能直接看到原始请求体和响应体（不含 Key / 不含 base64）
  function dbgDump(kind, path, obj) {
    if (!state.debug) return;
    try {
      if (!state.tmp) return;
      var dir = pathMod.join(state.tmp, 'debug');
      if (!fs.existsSync(dir)) fs.mkdirSync(dir);
      var s = typeof obj === 'string' ? obj : JSON.stringify(obj);
      s = dbgSafeText(s);
      if (s.length > 400000) s = s.slice(0, 400000) + '\n…(截断)';
      fs.writeFileSync(pathMod.join(dir, kind + '-' + Date.now() + '.json'), s, 'utf8');
      var list = fs.readdirSync(dir).filter(function (n) { return /\.json$/.test(n); }).sort();
      while (list.length > 20) {
        try { fs.unlinkSync(pathMod.join(dir, list.shift())); } catch (e2) { }
      }
    } catch (e) { }
  }

  // 用量/费用：按返回的 usage 估算（SD 标清约 0.1 元/张、HD 高清约 0.2 元/张、图片输入约 0.02 元/张）
  function noteUsage(res) {
    try {
      var u = res && res.usage;
      if (!u) return '';
      var out = parseInt(u.output_image_count || u.images_count || 1, 10) || 1;
      var typ = String(u.output_image_type || '').toUpperCase();
      var per = typ === 'HD' ? 0.2 : 0.1;
      var imgIn = parseInt(u.input_image_count || 0, 10) || 0;
      var cost = out * per + imgIn * 0.02;
      state.cost = (state.cost || 0) + cost;
      var note = '本次约 ¥' + cost.toFixed(2) + (typ ? '（' + typ + '）' : '') +
        ' · 累计 ¥' + state.cost.toFixed(2);
      var el = $('costInfo');
      if (el) el.textContent = note;
      logLine('usage ' + JSON.stringify(u).slice(0, 300));
      return note;
    } catch (e) { return ''; }
  }

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  // 尺寸解析：PNG(IHDR) / JPEG(SOF) / WebP(VP8X|VP8 |VP8L)。
  // 名字沿用 pngDim（调用点多），但已支持 U1.6 可能返回的 JPEG/WebP，避免退回 size:'auto'。
  function pngDim(buf) {
    try {
      if (!buf || buf.length < 24) return '?';
      var mime = imageMime(buf);
      if (mime === 'image/png') {
        return buf.toString('ascii', 12, 16) === 'IHDR'
          ? buf.readUInt32BE(16) + 'x' + buf.readUInt32BE(20) : '?';
      }
      if (mime === 'image/jpeg') {
        var i = 2;
        while (i + 9 < buf.length) {
          if (buf[i] !== 0xff) { i++; continue; }
          var mk = buf[i + 1];
          if (mk === 0xd8 || mk === 0x01 || (mk >= 0xd0 && mk <= 0xd7) || mk === 0xff) { i += 2; continue; }
          var len = buf.readUInt16BE(i + 2);
          if (len < 2) { i += 2; continue; }
          // SOF 段：段内 i+5 是高度、i+7 是宽度
          if ((mk >= 0xc0 && mk <= 0xcf) && mk !== 0xc4 && mk !== 0xc8 && mk !== 0xcc) {
            return buf.readUInt16BE(i + 7) + 'x' + buf.readUInt16BE(i + 5);
          }
          i += 2 + len;
        }
        return '?';
      }
      if (mime === 'image/webp') {
        var fourcc = buf.toString('ascii', 12, 16);
        if (fourcc === 'VP8X' && buf.length >= 30) {
          return (1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16))) + 'x' +
                 (1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16)));
        }
        if (fourcc === 'VP8 ' && buf.length >= 30 && buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
          return (buf.readUInt16LE(26) & 0x3fff) + 'x' + (buf.readUInt16LE(28) & 0x3fff);
        }
        if (fourcc === 'VP8L' && buf.length >= 25 && buf[20] === 0x2f) {
          var bits = buf.readUInt32LE(21);
          return ((bits & 0x3fff) + 1) + 'x' + (((bits >> 14) & 0x3fff) + 1);
        }
      }
    } catch (e) { }
    return '?';
  }

  // 返回图校验：按文件头认 PNG / JPEG / WebP，别再用「≥20000 字节」猜
  // （错误响应体够长也会过关；U1.6 偶尔返回 WebP，只认 PNG 会误杀）
  function imageMime(buf) {
    if (!buf || buf.length < 24) return '';
    if (buf[0] === 0x89 && buf.toString('ascii', 1, 4) === 'PNG') return 'image/png';
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
    if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
    return '';
  }
  // 判定交给文件头；长度门槛与 imageMime 一致，别误杀纯色小 WebP（可能只有几十字节）
  function isImageBuf(buf) { return !!imageMime(buf) && buf.length >= 24; }
  function imageExt(buf) {
    var m = imageMime(buf);
    return m === 'image/webp' ? '.webp' : (m === 'image/jpeg' ? '.jpg' : '.png');
  }

  // 文本兜底判定：否定句优先（「没有发现错字」「未发现乱码」不能被「错字/乱码」误命中），
  // 但出现明确修正指令（改为 / 应为 / 带坐标）时以指令为准。
  function hasFixCritique(c) {
    var s = String(c || '').trim();
    if (!s || /^无[。.！!、\s]*$/.test(s)) return false;
    if (/^(没有|未发现|无错误|无问题|没问题|无需|OK|ok)[\s，,。.:：]*$/.test(s)) return false;
    var cmd = /(改为|改成|应为|应是|需修正为|纠正为|更正为|替换为)/.test(s) ||
      /\[\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*\d+\s*\]/.test(s);
    var neg = /(没有|未发现|不存在|并无|无)(发现|明显)?(的)?(错字|乱码|错误|问题|文字问题|异常|需要修正|需修正)/.test(s);
    if (neg && !cmd) return false;
    return cmd || /(错字|乱码|缺笔|重复字|被裁断|不一致|需修正|纠正|更正)/.test(s);
  }

  // 优先结构化 JSON（FIX_SYSTEM 首选输出），文本 critique 作为兼容回退
  function parseFixCritique(c) {
    var s = String(c || '').trim();
    var m = s.match(/\{[\s\S]*\}/);
    if (m) {
      try {
        var o = JSON.parse(m[0]);
        if (typeof o.has_error === 'boolean') {
          var issues = Array.isArray(o.issues) ? o.issues : [];
          var lines = [];
          for (var i = 0; i < issues.length; i++) {
            var it = issues[i];
            if (typeof it === 'string') { lines.push(it); continue; }
            if (!it || typeof it !== 'object') continue;
            var pos = Array.isArray(it.position) ? '[' + it.position.join(',') + ']' : '';
            lines.push('把' + pos + '内的「' + (it.wrong || it.from || '') + '」改为「' + (it.right || it.to || '') + '」');
          }
          return { hasError: !!o.has_error, crit: lines.join('；') || (o.has_error ? JSON.stringify(o) : '') };
        }
      } catch (eJ) { }
    }
    return { hasError: hasFixCritique(s), crit: s };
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
    var tag;
    if (state.ref && state.ref.mode !== 'file') {
      tag = state.ref.mode === 'selection' ? '（选区）' : (state.ref.layerOnly ? '（当前层）' : '（整幅）');
    } else {
      // 导入的图片只当参考，回填区仍按当前选区/图层
      tag = (state.doc && state.doc.sel ? '（选区）' : (state.layerOnly ? '（当前层）' : '（整幅）'));
    }
    el.textContent = f.w + '×' + f.h + tag;
    renderRatioHint();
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
  // 只负责把选区/当前层导出成参考图：按钮（grabRef）和「套了风格直接点生成」共用。
  // 不碰 busy 和状态文案，失败时返回原因，由调用方决定怎么提示。
  async function exportRefOnly(mode, maxSide) {
    if (mode === 'selection' && !(state.doc.sel && state.doc.sel.w > 1)) {
      return { ok: false, msg: '当前没有选区：用选框工具拉一个，或点「取整幅」' };
    }
    if (state.layerOnly && !state.doc.layerBox) {
      return { ok: false, msg: '当前图层是空的，选一个有内容的图层再取图' };
    }
    if (!state.tmp) state.tmp = String(await hostEval('tempDir()', 6000));
    var out = pathMod.join(state.tmp, 'ref_' + Date.now() + '.png');
    var raw = await hostEval(
      'exportRef(' + JSON.stringify(mode) + ',' + JSON.stringify(out) + ',' +
        (maxSide || 2048) + ',' + (state.layerOnly ? 'true' : 'false') + ')',
      30000
    );
    var r = parse(raw);
    if (!r || !r.ok) return { ok: false, msg: '导出失败：' + (r ? '返回异常' : String(raw).slice(0, 120)) };
    r.mode = mode;
    return { ok: true, ref: r };
  }

  // 元素提取用：导出整幅可见画面（不受「仅当前图层」影响），供视觉分析/轮廓规划使用
  async function exportForSplit(maxSide) {
    if (!(await refreshInfo())) return { ok: false, msg: '先在 Photoshop 里打开一张图' };
    if (!state.tmp) state.tmp = String(await hostEval('tempDir()', 6000));
    var out = pathMod.join(state.tmp, 'splitref_' + Date.now() + '.png');
    var raw = await hostEval(
      'exportRef(' + JSON.stringify('document') + ',' + JSON.stringify(out) + ',' +
        (maxSide || 1600) + ',false)',
      30000
    );
    var r = parse(raw);
    if (!r || !r.ok) return { ok: false, msg: '导出失败：' + (r ? '返回异常' : String(raw).slice(0, 120)) };
    r.mode = 'document';
    return { ok: true, ref: r };
  }

  async function grabRef(mode) {
    if (state.busy) return;
    setBusy(true);
    try {
      if (!(await refreshInfo())) { setStatus('先在 Photoshop 里打开一张图', 'bad'); return; }
      setStatus(state.layerOnly ? '正在导出当前图层（不拍其他层）…' : '正在导出参考图…');
      var r = await exportRefOnly(mode);
      if (!r.ok) { setStatus(r.msg, 'bad'); return; }
      state.ref = r.ref;
      state.extraRefs = [];
      renderRefs();
      renderFill();
      if (style.id) renderStyleDetail();
      setStatus('参考图已就绪' + (r.ref.layerOnly ? '（仅当前图层）' : '') + '：' + r.ref.w + '×' + r.ref.h, 'ok');
    } finally {
      setBusy(false);
    }
  }

  function clearRef() {
    state.ref = null;
    state.extraRefs = [];
    renderRefs();
    renderFill();
    if (style.id) renderStyleDetail();
  }

  // 参考图条：第 1 张是主图（决定回填区），后面是辅助图（只参与生成，按加入顺序送 edits）
  function renderRefs() {
    var box = $('refThumb');
    var list = state.ref ? [state.ref].concat(state.extraRefs || []) : [];
    var hint = $('refHint');
    if (hint) hint.hidden = list.length < 2;   // 只有 1 张时顺序没歧义，不占地方
    box.innerHTML = '';
    if (!list.length) {
      box.className = 'thumb';
      box.innerHTML = '<span>有参考图时走 /images/edits，没有则走 /images/generations</span>';
      $('refState').textContent = '无（走文生图）';
      return;
    }
    box.className = 'thumb refs';
    list.forEach(function (r, i) {
      var d = document.createElement('div');
      d.className = 'ref-item' + (i === 0 ? ' main' : '');
      var img = document.createElement('img');
      img.src = 'file:///' + String(r.path).replace(/\\/g, '/').replace(/^\//, '');
      img.alt = '';
      img.title = '参考图 ' + (i + 1);
      d.appendChild(img);
      var no = document.createElement('span');
      no.className = 'ref-no';
      no.textContent = String(i + 1);
      d.appendChild(no);
      if (i > 0) {
        var x = document.createElement('button');
        x.type = 'button';
        x.className = 'ref-x';
        x.textContent = '✕';
        x.title = '移除第 ' + (i + 1) + ' 张';
        x.onclick = function (e) {
          if (e && e.stopPropagation) e.stopPropagation();
          state.extraRefs.splice(i - 1, 1);
          renderRefs();
          renderFill();
          if (style.id) renderStyleDetail();
          setStatus('已移除第 ' + (i + 1) + ' 张参考图');
        };
        d.appendChild(x);
      }
      box.appendChild(d);
    });
    $('refState').textContent = list.length === 1
      ? list[0].w + '×' + list[0].h
      : list.length + ' 张（主图 + ' + (list.length - 1) + '）';
  }

  // 再加一张：导出当前选区/图层，追加到辅助图；没有主图时充当主图
  // 打开系统文件对话框选图（CEP），非 CEP 环境退回 input[type=file]
  function pickImageFiles() {
    return new Promise(function (resolve) {
      try {
        if (window.cep && window.cep.fs && window.cep.fs.showOpenDialog) {
          var r = window.cep.fs.showOpenDialog(true, false, '选择参考图（可多选）', '',
            ['png', 'jpg', 'jpeg', 'webp']);
          resolve(r && r.err === 0 && r.data ? r.data : []);
          return;
        }
      } catch (e) { logLine('pick err ' + e.message); }
      var inp = document.createElement('input');
      inp.type = 'file';
      inp.accept = '.png,.jpg,.jpeg,.webp';
      inp.multiple = true;
      inp.onchange = function () {
        var out = [];
        var list = inp.files || [];
        for (var i = 0; i < list.length; i++) if (list[i].path) out.push(list[i].path);
        resolve(out);
      };
      inp.click();
    });
  }

  function imageSize(path) {
    return new Promise(function (resolve) {
      try {
        var img = new Image();
        img.onload = function () {
          resolve({ w: img.naturalWidth || img.width || 0, h: img.naturalHeight || img.height || 0 });
        };
        img.onerror = function () { resolve({ w: 0, h: 0 }); };
        img.src = 'file:///' + String(path).replace(/\\/g, '/').replace(/^\//, '');
      } catch (e) { resolve({ w: 0, h: 0 }); }
    });
  }

  // 从磁盘导入：融图用的就是这条路径（不碰当前画布）
  async function addFiles(paths) {
    if (!paths || !paths.length) return;
    var added = 0, skipped = 0;
    for (var i = 0; i < paths.length; i++) {
      var p = String(paths[i] || '');
      var ext = (p.split('.').pop() || '').toLowerCase();
      if (!/^(png|jpg|jpeg|webp)$/.test(ext)) { skipped++; continue; }
      try {
        var st = fs.statSync(p);
        if (!st || st.size < 512) { skipped++; continue; }
      } catch (e) { skipped++; continue; }
      var sz = await imageSize(p);
      var ref = { path: p, w: sz.w, h: sz.h, x: 0, y: 0, rw: 0, rh: 0, mode: 'file', layerOnly: false };
      if (!state.ref) {
        state.ref = ref;
        state.extraRefs = [];
      } else {
        state.extraRefs.push(ref);
      }
      added++;
    }
    renderRefs();
    renderFill();
    if (style.id) renderStyleDetail();
    var n = (state.ref ? 1 : 0) + (state.extraRefs || []).length;
    if (added) setStatus('已导入 ' + added + ' 张参考图，共 ' + n + ' 张（按加入顺序送模型）', 'ok');
    else setStatus('没有可用的图片' + (skipped ? '（跳过 ' + skipped + ' 个文件）' : ''), 'bad');
  }

  async function importRefs() {
    if (state.busy) return;
    setBusy(true);
    try {
      var paths = await pickImageFiles();
      if (!paths.length) { setStatus('已取消选择'); return; }
      setStatus('正在读取 ' + paths.length + ' 张图片…');
      await addFiles(paths);
    } finally {
      setBusy(false);
    }
  }

  async function addRef() {
    if (state.busy) return;
    setBusy(true);
    try {
      if (!(await refreshInfo())) { setStatus('先在 Photoshop 里打开一张图', 'bad'); return; }
      var mode = (state.doc.sel && state.doc.sel.w > 1) ? 'selection' : 'document';
      setStatus('正在导出第 ' + ((state.ref ? 1 : 0) + (state.extraRefs || []).length + 1) + ' 张参考图…');
      var r = await exportRefOnly(mode);
      if (!r.ok) { setStatus(r.msg, 'bad'); return; }
      if (!state.ref) {
        state.ref = r.ref;
        state.extraRefs = [];
      } else {
        state.extraRefs.push(r.ref);
      }
      renderRefs();
      renderFill();
      if (style.id) renderStyleDetail();
      var n = (state.ref ? 1 : 0) + (state.extraRefs || []).length;
      setStatus('已加入第 ' + n + ' 张参考图（' + r.ref.w + '×' + r.ref.h + '，按加入顺序送模型）', 'ok');
    } finally {
      setBusy(false);
    }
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
    var r = state.ratioCustom || RATIOS[state.ratio];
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
    var items = [];
    RATIOS.forEach(function (r, i) { items.push({ label: r.label, w: r.w, h: r.h, idx: i }); });
    // 选了风格时，补一个「模板 x:x」快捷（RATIOS 里没有的比例，如 8:5）
    var st = styleById(style.id);
    if (st && st.w && st.h) {
      var exists = false;
      RATIOS.forEach(function (r) { if (r.w && Math.abs(r.w / r.h - st.w / st.h) < 0.01) exists = true; });
      if (!exists) items.push({ label: '模板 ' + st.ratio, w: st.w, h: st.h, idx: -1 });
    }
    items.forEach(function (it) {
      var on = it.idx === -1 ? !!state.ratioCustom : (!state.ratioCustom && it.idx === state.ratio);
      var c = document.createElement('span');
      c.className = 'chip' + (on ? ' on' : '');
      c.textContent = it.label;
      if (it.idx === -1) c.title = '用这个风格模板的原生画幅';
      c.onclick = function () {
        if (state.busy) return;
        if (it.idx === -1) state.ratioCustom = { w: it.w, h: it.h, label: it.label };
        else { state.ratio = it.idx; state.ratioCustom = null; }
        // 选了具体比例就不再「跟选区」，否则比例按钮不生效；选「自动」回到跟选区
        if (!it.w) state.sizeMode = 'fit';
        else if (state.sizeMode === 'fit') state.sizeMode = '2K';
        renderChips();
      };
      box.appendChild(c);
    });
    renderRatioHint();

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

  // 比例行右侧显示「当前比例 · 实际出图尺寸」
  function renderRatioHint() {
    var sz = pxSize();
    var lbl = state.ratioCustom
      ? state.ratioCustom.label
      : ((RATIOS[state.ratio] || {}).label || '自动');
    $('ratioHint').textContent = lbl + (sz ? ' · ' + sz.replace('x', '×') : '');
  }

  // ---------- 提示词原文：第一次 AI 改写前的快照 ----------
  function captureOrigin(text) {
    if (state.origin === null && text) state.origin = text;
    updateOriginUI();
  }

  function updateOriginUI() {
    var row = $('originRow');
    var has = state.origin !== null && state.origin !== '';
    row.hidden = !has;
    if (!has) { $('originBox').hidden = true; return; }
    var same = String($('prompt').value || '') === state.origin;
    var rs = $('originRestore');
    rs.classList.toggle('off', same);
    rs.title = same ? '当前就是原文' : '把提示词恢复成你最初写的那段';
    $('originBox').textContent = state.origin;
  }

  function toggleOrigin() {
    var b = $('originBox');
    b.hidden = !b.hidden;
    $('originToggle').classList.toggle('on', !b.hidden);
  }

  function restoreOrigin() {
    if (state.origin === null) return;
    if (String($('prompt').value || '') === state.origin) return;
    $('prompt').value = state.origin;
    $('pLen').textContent = state.origin.length + ' 字';
    fitPrompt();
    updateOriginUI();
    setStatus('已恢复为你最初写的提示词', 'ok');
  }

  // ---------- 结果操作：取消 / 查看原尺寸 / 导出 ----------
  function updateResultBtns() {
    var has = !!state.lastShot;
    $('runCancel').disabled = !state.busy;
    $('runView').disabled = state.busy || !has;
    $('runExport').disabled = state.busy || !has;
    $('fixRedraw').disabled = state.busy || !has || !state.lastPrompt;
  }

  function cancelRun() {
    if (!state.busy) return;
    state.canceled = true;
    try { if (state.req) state.req.destroy(); } catch (e) { }
    try { if (state.psProc) state.psProc.kill(); } catch (e2) { }
    logLine('cancel requested');
    setStatus('正在取消…');
  }

  function viewShot() {
    if (!state.lastShot) return;
    $('viewerImg').src = 'file:///' + String(state.lastShot.path).replace(/\\/g, '/').replace(/^\//, '');
    $('viewer').hidden = false;
    setStatus('查看原尺寸 · ' + state.lastShot.w + '×' + state.lastShot.h);
  }

  async function exportShot() {
    if (!state.lastShot) return;
    var target = null;
    var name = 'sensenova_' + Date.now() + '.png';
    try {
      if (window.cep && window.cep.fs && window.cep.fs.showSaveDialog) {
        var r = window.cep.fs.showSaveDialog(false, '导出生成图', name, ['png']);
        if (r && r.err === 0 && r.data) target = r.data;
      }
    } catch (e) { logLine('save dialog err ' + e.message); }
    if (!target) { setStatus('已取消导出'); return; }
    try {
      fs.copyFileSync(state.lastShot.path, target);
      logLine('export ' + target);
      setStatus('已导出：' + target, 'ok');
    } catch (e) {
      setStatus('导出失败：' + e.message, 'bad');
    }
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

  function apiPostNode(path, body) {
    return new Promise(function (resolve, reject) {
      var payload = Buffer.from(JSON.stringify(body), 'utf8');
      var req = https.request({
        hostname: API_HOST,
        port: 443,
        path: path,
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
          state.req = null;
          var text = Buffer.concat(chunks).toString('utf8');
          if (state.debug) dbgDump('res', path, { status: res.statusCode, text: text });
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
      state.req = req;
      req.setTimeout(240000, function () { req.destroy(new Error('请求超时（240s）')); });
      req.on('error', function (e) { state.req = null; reject(e); });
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
  function apiPostPs(path, body) {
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
      try { logLine('ps post ' + path + ' body=' + fs.statSync(bf).size + 'B'); } catch (e) { }

      var env = Object.assign({}, process.env);
      env.SNB_KEY = state.key;

      var p;
      try {
        p = cp.spawn(POWERSHELL, [
          '-NoProfile', '-ExecutionPolicy', 'Bypass',
          '-File', pathMod.join(ext, 'api.ps1'),
          '-Path', path,
          '-BodyFile', bf,
          '-OutFile', of
        ], { windowsHide: true, env: env });
      } catch (eSpawn) {
        try { fs.unlinkSync(bf); } catch (e0) { }
        reject(new Error('拉不起系统通道：' + eSpawn.message));
        return;
      }
      state.psProc = p;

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
        state.psProc = null;
        try { fs.unlinkSync(bf); } catch (e) { }

        var errFile = of + '.err';
        var outSize = -1;
        try { if (fs.existsSync(of)) outSize = fs.statSync(of).size; } catch (e) { }
        logLine('ps ' + path + ' exit=' + exitCode + ' out=' + outSize);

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
          if (state.debug) dbgDump('res', path, { status: 200, text: txt });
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

  function proxyPost(host, port, path, body) {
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
          var head = 'POST ' + path + ' HTTP/1.1\r\n' +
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
          if (state.debug) dbgDump('res', path, { status: status, text: text });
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

  function apiPostProxy(path, body) {
    var list = state.proxy ? [state.proxy] : proxyCandidates();
    var chain = Promise.reject(new Error('no proxy'));
    list.forEach(function (cand) {
      var h = typeof cand === 'string' ? cand.split(':')[0] : cand[0];
      var p = typeof cand === 'string' ? parseInt(cand.split(':')[1], 10) : cand[1];
      chain = chain.catch(function (err) {
        // 401/400 这类是接口答复，不是代理不可用，直接上抛，别继续换端口
        if (err && err.apiError) throw err;
        return proxyPost(h, p, path, body).then(function (r) {
          state.proxy = h + ':' + p;
          logLine('proxy ok ' + h + ':' + p);
          return r;
        });
      });
    });
    return chain;
  }

  // 图片接口的老入口：内部统一走 apiPostPath
  function apiPost(endpoint, body) {
    return apiPostPath('/v1/images/' + endpoint, body);
  }

  // path 是完整路径，如 /v1/images/edits、/v1/chat/completions
  function apiPostPath(path, body) {
    if (state.debug) dbgDump('req', path, body);
    return apiPostNode(path, body).catch(function (e) {
      if (e && e.apiError) throw e;
      if (!apiBlocked(e)) throw e;
      logLine('direct blocked ' + (e.code || e.message));
      setStatus('直连被拦，走本机代理等待出图…（约 10–60 秒）');
      return apiPostProxy(path, body).catch(function (e2) {
        if (e2 && e2.apiError) throw e2;
        logLine('proxy fail ' + (e2 && e2.message));
        setStatus('代理不通，改走系统通道等待出图…');
        return apiPostPs(path, body);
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
        if (!isImageBuf(buf)) {
          settled = true;
          reject(new Error('图片数据异常（' + (buf ? buf.length : 0) + ' 字节，文件头不是图片）'));
          return;
        }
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

  // ---------- 风格样式库 ----------
  // 数据来自 styles/catalog-styles.js（由 tools/build_styles.py 从 SenseNova-Skills 生成）
  var STYLE_STORE = 'snb_style';
  var style = {
    lib: null,
    id: '',
    filter: '',
    prevPrompt: null,   // 套用风格前用户自己写的提示词，供「撤销填入」
    applied: false,     // 提示词框里现在装的是不是这个风格的模板
    kind: '',           // '' 全部 / 'ec' 电商主图 / 'edit' 图片编辑
    collapsed: true     // 风格库默认折叠
  };

  function styleById(id) {
    if (!style.lib || !id) return null;
    for (var i = 0; i < style.lib.styles.length; i++) {
      if (style.lib.styles[i].id === id) return style.lib.styles[i];
    }
    return null;
  }

  function isStylePrompt(t) {
    if (!style.lib || !t) return false;
    for (var i = 0; i < style.lib.styles.length; i++) {
      var s = style.lib.styles[i];
      if (t === s.prompt || t === s.promptEn) return true;
    }
    return false;
  }

  function matchStyle(s, q) {
    if (!q) return true;
    var roles = (s.roles || []).map(function (r) { return r.zh + ' ' + r.en; }).join(' ');
    var hay = [s.name, s.nameEn, s.ratio, roles, (s.preservedText || []).join(' ')].join(' ').toLowerCase();
    return hay.indexOf(q) >= 0;
  }

  function renderStyleGrid() {
    var box = $('styleGrid');
    var q = String(style.filter || '').trim().toLowerCase();
    box.innerHTML = '';
    if (!style.lib) {
      $('styleCount').textContent = '未加载';
      $('styleEmpty').hidden = false;
      $('styleEmpty').textContent = '风格库文件缺失：styles/catalog-styles.js';
      return;
    }
    var list = style.lib.styles.filter(function (s) {
      if (style.kind === 'ec' && s.category !== '电商主图') return false;
      if (style.kind === 'poster' && s.category !== '海报') return false;
      if (style.kind === 'edit' && (s.category === '电商主图' || s.category === '海报')) return false;
      return matchStyle(s, q);
    });
    $('styleEmpty').hidden = list.length > 0;
    if (!list.length) $('styleEmpty').textContent = '没有匹配的风格';
    list.forEach(function (s) {
      var card = document.createElement('div');
      card.className = 's-card' + (s.id === style.id ? ' on' : '');
      card.title = s.name + ' · ' + s.nameEn + ' · ' + s.ratio;
      var th = document.createElement('div');
      th.className = 's-thumb';
      if (s.thumb) {
        var img = document.createElement('img');
        img.src = s.thumb;
        img.alt = s.name;
        img.loading = 'lazy';
        img.onerror = function () { this.style.display = 'none'; };
        th.appendChild(img);
      } else {
        var ph = document.createElement('span');
        ph.className = 's-noimg';
        ph.textContent = s.mode === 'generate' ? '文生图' : '预览待生成';
        th.appendChild(ph);
      }
      var r = document.createElement('span');
      r.className = 's-ratio';
      r.textContent = s.ratio;
      th.appendChild(r);
      if (s.needs > 1) {
        var m = document.createElement('span');
        m.className = 's-multi';
        m.textContent = s.needs + ' 图';
        th.appendChild(m);
      }
      var nm = document.createElement('div');
      nm.className = 's-name';
      nm.textContent = s.name;
      card.appendChild(th);
      card.appendChild(nm);
      card.onclick = function () { if (!state.busy) applyStyle(s.id, 'zh'); };
      box.appendChild(card);
    });
    $('styleCount').textContent = (q || style.kind)
      ? list.length + ' / ' + style.lib.count
      : style.lib.count + ' 款';
    renderKinds();
  }

  // 分组筛选：全部 / 电商主图 / 图片编辑
  function renderKinds() {
    var box = $('styleKinds');
    if (!box || !style.lib) return;
    var all = style.lib.styles;
    var ec = 0, po = 0;
    for (var i = 0; i < all.length; i++) {
      if (all[i].category === '电商主图') ec++;
      else if (all[i].category === '海报') po++;
    }
    var items = [
      { k: '', label: '全部 ' + all.length },
      { k: 'ec', label: '电商 ' + ec },
      { k: 'poster', label: '海报 ' + po },
      { k: 'edit', label: '编辑 ' + (all.length - ec - po) }
    ];
    box.innerHTML = '';
    items.forEach(function (it) {
      var c = document.createElement('span');
      c.className = 'chip' + (style.kind === it.k ? ' on' : '');
      c.textContent = it.label;
      c.onclick = function () {
        if (state.busy) return;
        style.kind = it.k;
        renderStyleGrid();
      };
      box.appendChild(c);
    });
  }

  function renderStyleDetail() {
    var s = styleById(style.id);
    var d = $('styleDetail');
    if (!s) {
      d.hidden = true;
      $('styleTag').hidden = true;
      return;
    }
    d.hidden = false;
    if (s.preview) {
      $('sdPrev').src = s.preview;
      $('sdPrev').alt = s.name + ' 效果预览';
      $('sdPrev').style.display = '';
    } else {
      $('sdPrev').removeAttribute('src');
      $('sdPrev').style.display = 'none';
    }
    $('sdName').textContent = s.name;
    $('sdNameEn').textContent = s.nameEn;
    $('sdMeta').textContent = s.ratio + ' · ' + s.w + '×' + s.h + ' · ' +
      (s.mode === 'generate' ? '文生图'
        : (s.needs > 1 ? '需 ' + s.needs + ' 张输入图' : '编辑 · 单图'));
    $('sdFillEn').disabled = !s.promptEn;
    $('sdDesc').textContent = s.style + (s.effect ? ' ' + s.effect : '');
    $('sdDescEn').textContent = s.styleEn;

    var tx = $('sdTexts');
    tx.innerHTML = '';
    var texts = s.preservedText || [];
    texts.slice(0, 8).forEach(function (t) {
      var c = document.createElement('span');
      c.className = 'chip';
      c.textContent = t;
      c.title = '模板要求原样保留的文字';
      tx.appendChild(c);
    });
    if (texts.length > 8) {
      var more = document.createElement('span');
      more.className = 'chip';
      more.textContent = '+' + (texts.length - 8);
      tx.appendChild(more);
    }

    var warns = [];
    if (s.mode === 'generate') {
      warns.push(state.ref
        ? '文生图模板：当前有参考图，会走编辑接口（按参考图重绘）。想纯文生图先点参考图的「清除」。'
        : '文生图模板：不取参考图也能生成；想保住你的产品，先「取选区」带上它。');
    } else if (s.needs > 1) {
      var have = (state.ref ? 1 : 0) + (state.extraRefs || []).length;
      if (have < s.needs) {
        warns.push('这个模板要 ' + s.needs + ' 张输入图（' +
          (s.roles || []).map(function (r) { return r.zh; }).join(' / ') +
          '），当前 ' + have + ' 张；点「＋ 再加一张」补齐，按加入顺序对应。');
      }
    }
    if (s.mode !== 'generate' && !state.ref) {
      var hasSelNow = !!(state.doc && state.doc.sel && state.doc.sel.w > 1);
      warns.push(hasSelNow
        ? '已有选区，但还没导出成参考图：点「取选区」，或直接点「生成并回填」（会自动导出）。'
        : '还没取参考图：先点「取选区／取整幅」，模板才会走编辑接口。');
    }
    var fr = fillRect();
    if (fr && fr.w > 0 && fr.h > 0 && (state.ref || s.mode === 'generate')) {
      var diff = Math.abs((s.w / s.h) / (fr.w / fr.h) - 1);
      if (diff > 0.12) {
        warns.push('模板画幅 ' + s.ratio + '，当前回填区 ' + fr.w + '×' + fr.h +
          '，构图可能被裁；必要时先调选区。');
      }
    }
    var w = $('sdWarn');
    w.hidden = !warns.length;
    w.textContent = warns.join(' ');

    $('sdUndo').disabled = style.prevPrompt === null;
    updateStyleTag();
  }

  // 标签只表示「提示词框里现在是这个模板」：重开面板只恢复选择，不谎报已套用
  function updateStyleTag() {
    var s = styleById(style.id);
    var on = !!(s && style.applied);
    $('styleTag').hidden = !on;
    if (on) {
      $('styleTag').textContent = '风格：' + s.name + ' ✕';
      $('styleTag').title = '点一下取消风格（提示词保留）';
    }
  }

  function applyStyle(id, lang) {
    var s = styleById(id);
    if (!s) return;
    var text = lang === 'en' ? (s.promptEn || s.prompt) : s.prompt;
    var cur = String($('prompt').value || '');
    // 只记住「用户自己写的」原文，连续点风格不会把上一个风格提示词当成原文
    if (cur && cur !== text && !isStylePrompt(cur)) style.prevPrompt = cur;
    captureOrigin(cur);
    style.id = id;
    style.applied = true;
    $('prompt').value = text;
    $('pLen').textContent = text.length + ' 字';
    fitPrompt();
    // 电商模板里带产品占位符：填完直接把方括号选中，方便直接打字替换
    var ph = text.indexOf('[在此处输入');
    var hasPh = false;
    if (ph >= 0) {
      var phEnd = text.indexOf(']', ph);
      if (phEnd > ph) {
        hasPh = true;
        var ta = $('prompt');
        ta.focus();
        ta.setSelectionRange(ph, phEnd + 1);
      }
    }
    try { localStorage.setItem(STYLE_STORE, JSON.stringify({ id: id, lang: lang === 'en' ? 'en' : 'zh' })); } catch (e) { }
    // 海报模板：显示文案输入框，按当前输入重建提示词
    var hasPh = text.indexOf('[主标题]') >= 0 || text.indexOf('[副标题]') >= 0 || text.indexOf('[卖点1]') >= 0;
    state.copyTpl = hasPh ? text : null;
    $('copyBlock').hidden = !hasPh;
    if (hasPh) applyCopy();
    renderStyleGrid();
    renderStyleDetail();
    renderChips();   // 风格自带画幅时补「模板 x:x」快捷
    setStatus('已套用「' + s.name + '」' + (lang === 'en' ? '（英文提示词）' : '') +
      (hasPh ? ' · 已选中方括号里的示例，直接改成你的产品' : '') +
      (s.needs > 1 ? ' · 模板需 ' + s.needs + ' 张图，当前只送 1 张' : '') + ' · 可「撤销填入」', 'ok');
  }

  // 未填的文案占位符短句自动移除（如 poster-02 未填 [卖点4] 的「下方一行小字」那句），
  // 避免提示词残留；只动「单个文案型占位符 + 修饰字 ≤6」的短句，结构行与风格型占位符不动。
  function stripUnfilledPlaceholders(v) {
    var lines = String(v || '').split('\n'), out = [];
    for (var li = 0; li < lines.length; li++) {
      var parts = lines[li].split(/(，|,|；|;)/);
      var kept = [], dropped = false;
      for (var pi = 0; pi < parts.length; pi += 2) {
        var seg = parts[pi] || '';
        var ph = seg.match(/\[[^\]\[]+\]/g) || [];
        var rest = seg.replace(/\[[^\]\[]+\]/g, '')
          .replace(/[\s，,。.、；;：「」“”"'()（）\-0-9]/g, '');
        if (ph.length === 1 && /^\[(主标题|副标题|卖点[1-9]|产品|价格|日期)\]$/.test(ph[0]) && rest.length <= 6) {
          dropped = true;
          continue;
        }
        kept.push(seg + (parts[pi + 1] || ''));
      }
      var line = kept.join('');
      if (dropped) line = line.replace(/[，,；;、\s]+$/, '');
      if (dropped && !line) continue;
      if (dropped && line && !/[。.!！?？]$/.test(line)) line += '。';
      out.push(line);
    }
    return out.join('\n');
  }

  // 用「海报文案」输入框替换模板里的方括号占位符。
  // data-ph 可写多个占位符（英文逗号分隔），新增占位符只改 index.html 不用动这里；
  // [卖点N] 单独按「、」分隔的第 N 条替换，poster-02 的 [卖点4] 也能吃到。
  function applyCopy() {
    if (!state.copyTpl) return;
    var v = state.copyTpl;
    var fields = $('copyBlock').querySelectorAll('input[data-ph]');
    for (var k = 0; k < fields.length; k++) {
      var val = String(fields[k].value || '').trim();
      if (!val) continue;
      var phs = String(fields[k].getAttribute('data-ph') || '').split(',');
      for (var p = 0; p < phs.length; p++) {
        var ph = phs[p].trim();
        if (ph) v = v.split(ph).join(val);
      }
    }
    var sell = String($('copySell').value || '').replace(/[、,，]/g, String.fromCharCode(10)).split(String.fromCharCode(10))
      .map(function (x) { return x.trim(); })
      .filter(function (x) { return x; });
    for (var i = 0; i < 4; i++) if (sell[i]) v = v.split('[卖点' + (i + 1) + ']').join(sell[i]);
    v = stripUnfilledPlaceholders(v);
    var ta = $('prompt');
    ta.value = v;
    $('pLen').textContent = v.length + ' 字';
    fitPrompt();
  }

  function undoStyleFill() {
    if (style.prevPrompt === null) return;
    $('prompt').value = style.prevPrompt;
    $('pLen').textContent = style.prevPrompt.length + ' 字';
    fitPrompt();
    style.prevPrompt = null;
    style.applied = false;
    $('sdUndo').disabled = true;
    updateStyleTag();
    setStatus('已还原为套用风格前的提示词', 'ok');
  }

  function clearStyle() {
    style.id = '';
    style.prevPrompt = null;
    style.applied = false;
    state.copyTpl = null;
    $('copyBlock').hidden = true;
    try { localStorage.removeItem(STYLE_STORE); } catch (e) { }
    $('styleTag').hidden = true;
    renderStyleGrid();
    renderStyleDetail();
    renderChips();
    setStatus('已取消风格选择（提示词保留）');
  }

  function initStyles() {
    style.lib = window.SNB_STYLE_LIB || null;
    if (style.lib && style.lib.styles) {
      try {
        var saved = JSON.parse(localStorage.getItem(STYLE_STORE) || 'null');
        if (saved && styleById(saved.id)) style.id = saved.id;
      } catch (e) { }
    }
    $('styleSearch').addEventListener('input', function () {
      style.filter = $('styleSearch').value || '';
      renderStyleGrid();
    });
    $('styleToggle').onclick = function () {
      style.collapsed = !style.collapsed;
      $('styleBody').classList.toggle('hide', style.collapsed);
      $('styleToggle').textContent = style.collapsed ? '展开' : '收起';
    };
    $('sdFill').onclick = function () { if (style.id) applyStyle(style.id, 'zh'); };
    $('sdFillEn').onclick = function () { if (style.id) applyStyle(style.id, 'en'); };
    $('sdUndo').onclick = undoStyleFill;
    $('revPrompt').onclick = reversePrompt;
    $('expandPrompt').onclick = expandPrompt;
    $('revUndo').onclick = undoRev;
    $('sdClear').onclick = clearStyle;
    $('styleTag').onclick = clearStyle;
    $('styleBody').classList.toggle('hide', style.collapsed);
    $('styleToggle').textContent = style.collapsed ? '展开' : '收起';
    renderStyleGrid();
    renderStyleDetail();
    renderChips();   // 恢复上次选择的风格后，重算「模板 x:x」
  }

  // ---------- 反推提示词（图像理解） ----------
  // 走日日新 OpenAI 兼容的 /v1/chat/completions，视觉模型看图后写回一段中文提示词
  var VISION_MODEL = 'sensenova-6.8-flash-lite';
  var rev = { undo: null };
  var REV_SYSTEM = [
    '你是资深图像提示词工程师，服务对象是 Photoshop 里的商汤日日新图像模型（生成 + 编辑一体）。',
    '看一张图，写一段可以直接投喂给这个模型的中文提示词。',
    '',
    '输出规则：',
    '1. 只输出提示词正文：不要开场白、不要解释、不要 Markdown 代码块。',
    '2. 固定五段，每段以方括号开头，各 1–3 句：',
    '   [主体与构图] 主体是什么、位置与占比、视角与景深、画面结构',
    '   [光线与色彩] 光源方向与软硬、色调倾向、明暗对比、氛围',
    '   [质感与细节] 材质、笔触或颗粒、边缘处理、值得保留的细节',
    '   [文字] 画面里清晰可读的文字逐条用「」原样抄下；看不清或没有就写「无可读文字」',
    '   [保持] 如果要基于这张图改图，必须保留的 2–3 个要点',
    '3. 只描述画面里真实存在的东西，不要脑补；不确定的细节写「约」或直接省略。',
    '4. 不要写「高清、8K、大师作品、获奖」这类空话，也不要写负面提示词。',
    '5. 画面是插画/手绘就用画种和笔触描述（水彩、蜡笔、厚涂、纸雕等），不要当成照片。'
  ].join(String.fromCharCode(10));

  // 参考图压到 1280px 的 JPEG data URL：视觉接口按 token 计费，原图 PNG 太大
  function refDataUrl(path, maxW) {
    return new Promise(function (resolve) {
      try {
        var img = new Image();
        img.onload = function () {
          try {
            var w = img.width, h = img.height;
            if (w > maxW) { h = Math.round(h * maxW / w); w = maxW; }
            var cv = document.createElement('canvas');
            cv.width = w; cv.height = h;
            var ctx = cv.getContext('2d');
            ctx.fillStyle = '#fff';
            ctx.fillRect(0, 0, w, h);
            ctx.drawImage(img, 0, 0, w, h);
            resolve(cv.toDataURL('image/jpeg', 0.88));
          } catch (e) { resolve(null); }
        };
        img.onerror = function () { resolve(null); };
        img.src = 'file:///' + String(path).replace(/\\/g, '/').replace(/^\//, '');
      } catch (e) { resolve(null); }
    });
  }

  function cleanRev(t) {
    return String(t || '').trim()
      .replace(/^```[a-zA-Z]*\s*/, '').replace(/```\s*$/, '').trim();
  }

  function finishReason(res) {
    return (res && res.choices && res.choices[0] && res.choices[0].finish_reason) || '';
  }

  // 提示词框随内容撑高（最多 340px）：长提示词只露 4 行时，看着像被截断
  function fitPrompt() {
    var el = $('prompt');
    if (!el) return;
    if (!el.value) { el.style.height = ''; return; }
    el.style.height = 'auto';
    var h = Math.min(340, Math.max(96, el.scrollHeight + 2));
    el.style.height = h + 'px';
    updateOriginUI();
  }

  function chatText(res) {
    var msg = res && res.choices && res.choices[0] && res.choices[0].message;
    var c = msg ? msg.content : null;
    if (typeof c === 'string') return c;
    if (Array.isArray(c)) {
      return c.map(function (b) { return b && b.type === 'text' ? (b.text || '') : ''; }).join('');
    }
    return '';
  }

  // 统一走 /v1/chat/completions：
  // - 默认关闭思考（reasoning_effort=none）：思考 token 与正文共享 max_tokens 配额，
  //   不关会导致 reasoning 吃光预算、content 为 0 字符且 finish_reason=length
  // - 网关不认 reasoning_effort 时回退 thinking.type=disabled，再不认就去掉
  // - 网关不认 max_completion_tokens 时去掉重试
  // - finish_reason=length（被截断）时把预算递增再要，最多补 2 次
  // - 不要传 response_format=json_object：实测会把顶层 JSON 数组压成单个对象
  async function chatCall(messages, maxTokens, opts) {
    opts = opts || {};
    var body = { model: opts.model || VISION_MODEL, messages: messages };
    var useMax = false;
    if (maxTokens) { body.max_completion_tokens = maxTokens; useMax = true; }
    if (opts.noThink !== false) body.reasoning_effort = 'none';
    async function postOnce() {
      try {
        return await apiPostPath('/v1/chat/completions', body);
      } catch (e) {
        var m = e.message || '';
        if (/reasoning_effort/i.test(m) && body.reasoning_effort) {
          delete body.reasoning_effort;
          body.thinking = { type: 'disabled' };
          return await apiPostPath('/v1/chat/completions', body);
        }
        if (/thinking/i.test(m) && body.thinking) {
          delete body.thinking;
          return await apiPostPath('/v1/chat/completions', body);
        }
        if (/max_completion_tokens|unknown|unsupported|invalid/i.test(m) && useMax) {
          delete body.max_completion_tokens;
          useMax = false;
          return await apiPostPath('/v1/chat/completions', body);
        }
        throw e;
      }
    }
    var res = await postOnce();
    var lastRes = res;
    var text = cleanRev(chatText(res));
    var fin = finishReason(res);
    var tries = 0;
    while (fin === 'length' && useMax && tries < 2) {
      tries++;
      logLine('chat truncated ' + text.length + ' chars, retry ' + (maxTokens * (tries + 1)) +
        (opts.tag ? ' [' + opts.tag + ']' : ''));
      body.max_completion_tokens = maxTokens * (tries + 1);
      var res2 = await postOnce();
      lastRes = res2;
      var t2 = cleanRev(chatText(res2));
      if (t2.length > text.length) text = t2;
      fin = finishReason(res2);
    }
    if (opts.tag) {
      var u = lastRes && lastRes.usage;
      var rt = u && u.completion_tokens_details ? u.completion_tokens_details.reasoning_tokens : 0;
      logLine('chat ' + opts.tag + ' ' + body.model + ' fin=' + fin + ' len=' + text.length + ' rtok=' + rt);
    }
    return { text: text, fin: fin };
  }

  // ---------- AI 扩写：一句话需求 → 完整提示词 ----------
  var EXPAND_SYSTEM = [
    '你是图像提示词工程师，服务对象是 Photoshop 里的商汤日日新图像模型（生成 + 编辑一体）。',
    '用户会给一句话需求（有时附一段已有描述）。把它改写成一段可直接投喂给图像模型的中文提示词。',
    '',
    '规则：',
    '1. 只输出提示词正文：不要解释、不要寒暄、不要 Markdown 代码块。',
    '2. 保留用户的核心诉求和所有具体信息（产品、颜色、数量、要保留的文字），不要替换或编造具体事实。',
    '3. 用户没说的地方按品类常识补全：主体位置与占比、视角、背景、光线方向、色调、材质质感、画面风格。',
    '4. 用 3–5 个短段组织，每段以方括号开头（如 [主体与场景] [构图与视角] [光线与色彩] [材质与细节] [风格]），全文 200–350 字。',
    '5. 如果用户已给出较完整的描述，保留其结构，只补缺项、删冗余，不要推翻重写。',
    '6. 不写负面提示词，不写「高清、8K、大师作品」这类空话。'
  ].join(String.fromCharCode(10));

  // 给模型一点画面上下文：画幅与是不是改图
  function expandContext() {
    var f = fillRect();
    var asp = '未定';
    if (f && f.w > 0 && f.h > 0) {
      var r = f.w / f.h, best = '', err = 9;
      [[1, 1, '1:1'], [4, 3, '4:3'], [3, 4, '3:4'], [16, 9, '16:9'], [9, 16, '9:16'],
       [3, 2, '3:2'], [2, 3, '2:3'], [8, 5, '8:5'], [4, 7, '4:7']].forEach(function (p) {
        var e = Math.abs((p[0] / p[1]) / r - 1);
        if (e < err) { err = e; best = p[2]; }
      });
      asp = err <= 0.06 ? best : r.toFixed(2) + ':1';
    }
    return '画幅：' + asp + '；模式：' + (state.ref ? '改图（有参考图）' : '文生图（无参考图）') + '。';
  }

  async function expandPrompt() {
    if (state.busy) return;
    if (!state.key) { setStatus('先填 API Key', 'bad'); return; }
    var cur = String($('prompt').value || '').trim();
    if (!cur) { setStatus('先在提示词框写一句需求，比如「把这个瓶子换成纯白背景，柔光」', 'bad'); return; }
    setBusy(true);
    var t0 = Date.now();
    var tick = setInterval(function () {
      if (statusKind) return;
      $('status').textContent = statusBase + ' · ' + Math.round((Date.now() - t0) / 1000) + 's';
    }, 1000);
    try {
      setStatus('正在扩写提示词（约 3–10 秒）…');
      var out = await chatCall([
        { role: 'system', content: EXPAND_SYSTEM },
        { role: 'user', content: expandContext() + String.fromCharCode(10) + '需求：' + cur }
      ], 1200);
      var text = out.text;
      if (!text) throw new Error('模型没有返回内容');
      captureOrigin(cur);
      rev.undo = cur;
      $('prompt').value = text;
      $('pLen').textContent = text.length + ' 字';
      fitPrompt();
      style.applied = false;
      updateStyleTag();
      $('revUndo').hidden = false;
      logLine('expand ok ' + cur.length + '->' + text.length + ' finish=' + (out.fin || '?') +
        ' ' + ((Date.now() - t0) / 1000).toFixed(1) + 's');
      setStatus('扩写完成 · ' + text.length + ' 字 · 已填入提示词（可撤销）' +
        (out.fin === 'length' ? ' · 可能不完整' : ''), out.fin === 'length' ? '' : 'ok');
    } catch (e) {
      logLine('expand err ' + (e && e.message ? e.message : e));
      setStatus('扩写失败：' + (e && e.message ? e.message : e), 'bad');
    } finally {
      clearInterval(tick);
      setBusy(false);
    }
  }

  async function reversePrompt() {
    if (state.busy) return;
    if (!state.key) { setStatus('先填 API Key', 'bad'); return; }
    setBusy(true);
    var t0 = Date.now();
    var tick = setInterval(function () {
      if (statusKind) return;
      $('status').textContent = statusBase + ' · ' + Math.round((Date.now() - t0) / 1000) + 's';
    }, 1000);
    try {
      if (!(await refreshInfo())) { setStatus('先在 Photoshop 里打开一张图', 'bad'); return; }
      if (!state.ref) {
        var hasSel = !!(state.doc.sel && state.doc.sel.w > 1);
        setStatus('正在导出' + (hasSel ? '当前选区' : '当前图层') + '…');
        var er = await exportRefOnly(hasSel ? 'selection' : 'document');
        if (!er.ok) { setStatus('反推需要一张图：' + er.msg, 'bad'); return; }
        state.ref = er.ref;
        state.extraRefs = [];
        renderRefs();
        renderFill();
      }
      var url = await refDataUrl(state.ref.path, 1280);
      if (!url) {
        var b64 = fs.readFileSync(state.ref.path).toString('base64');
        url = 'data:image/png;base64,' + b64;
      }
      setStatus('正在看图反推提示词（约 5–20 秒）…');
      var out = await chatCall([
        { role: 'system', content: REV_SYSTEM },
        { role: 'user', content: [
          { type: 'text', text: '反推这张图的提示词。' },
          { type: 'image_url', image_url: { url: url } }
        ] }
      ], 3000);
      var text = out.text;
      var fin = out.fin;
      if (!text) throw new Error('模型没有返回文字');
      var before = String($('prompt').value || '');
      captureOrigin(before);
      if (before && before !== text) rev.undo = before;
      $('prompt').value = text;
      $('pLen').textContent = text.length + ' 字';
      fitPrompt();
      style.applied = false;
      updateStyleTag();
      $('revUndo').hidden = rev.undo === null;
      logLine('revprompt ok ' + text.length + ' chars finish=' + (fin || '?') +
        ' ' + ((Date.now() - t0) / 1000).toFixed(1) + 's');
      setStatus('反推完成 · ' + text.length + ' 字 · 已填入提示词（可撤销）' +
        (fin === 'length' ? ' · 输出可能不完整，可再点一次' : ''), fin === 'length' ? '' : 'ok');
    } catch (e) {
      logLine('revprompt err ' + (e && e.message ? e.message : e));
      setStatus('反推失败：' + (e && e.message ? e.message : e), 'bad');
    } finally {
      clearInterval(tick);
      setBusy(false);
    }
  }

  function undoRev() {
    if (rev.undo === null) return;
    $('prompt').value = rev.undo;
    $('pLen').textContent = rev.undo.length + ' 字';
    fitPrompt();
    rev.undo = null;
    $('revUndo').hidden = true;
    setStatus('已还原为上一次改写前的提示词', 'ok');
  }

  // ---------- 图像到图层：视觉模型出分层计划，PS 按矩形切层 ----------
  var PLAN_SYSTEM = [
    '你是图像分层工程师。看一张海报或设计稿，把它拆成 3–8 个可独立编辑的图层。',
    '只输出一个 JSON 数组，不要解释、不要 Markdown 代码块。每项字段：',
    '{"name":"中文层名，不超过 8 字","kind":"background|text|object","box":[x,y,w,h]}',
    'box 是归一化坐标（0–1，相对整张图），按元素实际占据的矩形给，宁可略大不要漏边。',
    '顺序从底到顶；第一层必须是 background，覆盖整张图 [0,0,1,1]。',
    '文字一层一行，用内容命名（例如「标题·捞柏杏」）；不要拆得过碎。'
  ].join(String.fromCharCode(10));

  function parsePlan(text) {
    var t = String(text || '').replace(/^```[a-zA-Z]*\s*/, '').replace(/```\s*$/, '');
    var a = t.indexOf('['), b = t.lastIndexOf(']');
    if (a < 0 || b <= a) return null;
    var arr;
    try { arr = JSON.parse(t.slice(a, b + 1)); } catch (e) { return null; }
    if (!arr || !arr.length) return null;
    var out = [];
    for (var i = 0; i < arr.length && out.length < 8; i++) {
      var it = arr[i] || {};
      var bx = it.box || it.bbox || [];
      if (bx.length !== 4) continue;
      var x = Math.max(0, Math.min(1, Number(bx[0])));
      var y = Math.max(0, Math.min(1, Number(bx[1])));
      var w = Math.max(0, Math.min(1, Number(bx[2])));
      var h = Math.max(0, Math.min(1, Number(bx[3])));
      if (!(w > 0.02 && h > 0.02)) continue;
      if (x + w > 1) w = 1 - x;
      if (y + h > 1) h = 1 - y;
      out.push({
        name: String(it.name || ('层' + (out.length + 1))).slice(0, 16),
        kind: String(it.kind || 'object'),
        box: [x, y, w, h]
      });
    }
    return out.length ? out : null;
  }

  function planFailReason(text) {
    var t = String(text || '').trim();
    if (!t) return '正文为空';
    var a = t.indexOf('['), b = t.lastIndexOf(']');
    if (a < 0 || b <= a) return '无 JSON 数组';
    try {
      var arr = JSON.parse(t.slice(a, b + 1));
      if (!arr || !arr.length) return '数组为空';
    } catch (e) { return 'JSON 解析失败'; }
    return '缺少合法 box';
  }

  // AI 重构拆层：不按视觉元素硬拆，而是逆向还原「AI 先生成场景底、再叠商品/文字」的步骤
  var REBUILD_SYSTEM = [
    '你是电商海报逆向分层师。这类海报通常是 AI 先生成一整块场景底图（背景、立体字、光影、地面反射、装饰物都在同一张场景里），再后期叠加商品、品牌 logo、文案。',
    '你的任务是识别「后期叠加层」，不要把所有视觉元素都拆成层。',
    '只输出一个 JSON 数组，不要解释、不要 Markdown 代码块。每项字段：',
    '{"name":"中文层名不超过8字","kind":"scene|object|logo|text","box":[x,y,w,h],"en":"英文简短名词短语，供图像编辑模型理解这一层是什么","text":"若是文字层写出准确内容，否则空字符串","color":"文字颜色十六进制如 #FFFFFF","style":"文字风格如 bold_italic / bold / regular"}',
    'kind=text 的层会由 Photoshop 直接建立可编辑文字图层，所以 text 必填、多行用 \\n 换行、同行多列用多个空格分隔；color 和 style 也必填。',
    '纯图标、装饰线条、分隔竖线不是文字，必须单独列为 kind:"decoration" 的叠加层（en 写清图标内容），不要标成 text，也不要和文字合并；漏列会被场景底重建抹掉。',
    'box 是归一化坐标 0–1（小数，例如 [0.58,0.25,0.39,0.70]），x/y 是左上角、w/h 是宽高；不要用 0–1000 或像素值。',
    'box 宁可略大不要漏边，各叠加层的 box 之间尽量不要重叠。',
    '规则：第一项必须是 {"name":"场景底","kind":"scene","box":[0,0,1,1],"en":"","text":""}。',
    '后面只列最可能后期叠加的 1-7 个元素：真实商品（瓶/盒/袋）、品牌 logo、各处独立文案（包括底部系列署名）、图标/分隔线。',
    '场景里的立体字母、墙面、光束、地面反射、冰块、阴影属于场景底，绝对不要列为叠加层。',
    '拿不准是不是后期叠加的元素，宁可不列。按从底到顶排序。'
  ].join(String.fromCharCode(10));

  function parseRebuildPlan(text) {
    var t = String(text || '').replace(/^```[a-zA-Z]*\s*/, '').replace(/```\s*$/, '');
    var a = t.indexOf('['), b = t.lastIndexOf(']');
    if (a < 0 || b <= a) return null;
    var arr;
    try { arr = JSON.parse(t.slice(a, b + 1)); } catch (e) { return null; }
    if (!arr || !arr.length) return null;
    var out = [{ name: '场景底', kind: 'scene', box: [0, 0, 1, 1], en: '', text: '', color: '#FFFFFF', style: 'regular' }];
    // 兼容模型偶尔吐 0–1000 千分比坐标
    var scale = 1;
    for (var s0 = 0; s0 < arr.length; s0++) {
      var sb = (arr[s0] || {}).box || [];
      for (var s1 = 0; s1 < sb.length; s1++) if (Number(sb[s1]) > 1.5) scale = 1000;
    }
    for (var i = 0; i < arr.length && out.length < 12; i++) {
      var it = arr[i] || {};
      if (String(it.kind || '') === 'scene') continue;
      var bx = it.box || it.bbox || [];
      if (bx.length !== 4) continue;
      var x = Math.max(0, Math.min(1, Number(bx[0]) / scale));
      var y = Math.max(0, Math.min(1, Number(bx[1]) / scale));
      var w = Math.max(0, Math.min(1, Number(bx[2]) / scale));
      var h = Math.max(0, Math.min(1, Number(bx[3]) / scale));
      if (!(w > 0.005 && h > 0.005)) continue;
      if (x + w > 1) w = 1 - x;
      if (y + h > 1) h = 1 - y;
      var kind = String(it.kind || 'object');
      var text = String(it.text || '').slice(0, 120);
      if (kind === 'text' && !text) kind = 'decoration';   // 没文字的图标/线条降级为像素提取
      out.push({
        name: String(it.name || ('叠加' + out.length)).slice(0, 16),
        kind: kind,
        box: [x, y, w, h],
        en: String(it.en || '').slice(0, 160),
        text: text,
        color: String(it.color || '#FFFFFF').slice(0, 16),
        style: String(it.style || 'bold').slice(0, 32)
      });
    }
    return out.length > 1 ? out : null;
  }

  // 出图尺寸必须 32 的倍数、512..4096、长宽比<=3:1
  function legalApiSize(w, h) {
    var cw = Math.max(512, Math.min(4096, Math.round(w / 32) * 32));
    var ch = Math.max(512, Math.min(4096, Math.round(h / 32) * 32));
    if (cw / ch > 3) cw = ch * 3;
    if (ch / cw > 3) ch = cw * 3;
    return cw + 'x' + ch;
  }

  function buildRemovePrompt(plan) {
    var en = [];
    for (var i = 1; i < plan.length; i++) if (plan[i].en) en.push(plan[i].en);
    var what = en.length ? en.join(', ') : 'the product, logo and text overlays';
    return 'Edit this image by removing ONLY these later-added overlay elements: ' + what + '. ' +
      'KEEP EVERYTHING ELSE EXACTLY AS IS: the entire AI-generated scene including the background, ' +
      'giant or 3D letters, walls, light beams, floor reflections, scene decorative objects and shadows. ' +
      'Seamlessly inpaint and complete any parts of the scene that were hidden behind the removed elements, ' +
      'matching the original perspective, lighting and texture. ' +
      'No removed overlay objects, no added text, no watermark.';
  }

  function loadImageEl(path) {
    return new Promise(function (resolve) {
      try {
        var im = new Image();
        im.onload = function () { resolve(im); };
        im.onerror = function () { resolve(null); };
        im.src = 'file:///' + String(path).replace(/\\/g, '/').replace(/\//, '');
      } catch (e) { resolve(null); }
    });
  }


  // 全局分割：背景 = 与边框连通、且接近边框主色的像素；前景按连通域归到计划里的框
  function buildSplitLayers(img, iw, ih, plan, ref) {
    var cv = document.createElement('canvas');
    cv.width = iw; cv.height = ih;
    var ctx = cv.getContext('2d');
    ctx.drawImage(img, 0, 0, iw, ih);
    var src;
    try { src = ctx.getImageData(0, 0, iw, ih); } catch (e) { return []; }
    var d = src.data, n = iw * ih;

    // 边框主色统计：中位数 + 色差离散度 MAD（决定自适应容差）
    var rs = [], gs = [], bs = [];
    var st = Math.max(1, Math.floor(Math.min(iw, ih) / 200));
    function addEdge(x, y) {
      var p = (y * iw + x) * 4;
      rs.push(d[p]); gs.push(d[p + 1]); bs.push(d[p + 2]);
    }
    for (var x = 0; x < iw; x += st) { addEdge(x, 0); addEdge(x, ih - 1); }
    for (var y = 0; y < ih; y += st) { addEdge(0, y); addEdge(iw - 1, y); }
    function med(arr) { arr.sort(function (a, b) { return a - b; }); return arr[arr.length >> 1]; }
    var br = med(rs), bgc = med(gs), bb = med(bs);
    var devs = [];
    for (var e = 0; e < rs.length; e++) {
      var dr0 = rs[e] - br, dg0 = gs[e] - bgc, db0 = bs[e] - bb;
      devs.push(dr0 * dr0 + dg0 * dg0 + db0 * db0);
    }
    devs.sort(function (a, b) { return a - b; });
    var mad = Math.sqrt(devs[devs.length >> 1] || 0);
    // 纯色背景 mad≈0 → tol≈14（接近旧版 16，不误伤）；渐变/噪声背景放宽到最多 56
    var tol = Math.max(14, Math.min(56, Math.round(14 + 2.0 * mad)));

    // 背景：四边密集种子 + 局部种子色 + 相邻色差双约束洪水填充。
    // 固定单一主色容差会让渐变/实拍背景爬不动；每个种子带自己的颜色，沿平缓色差推进。
    var bgMask, seedOf, bgCount;
    function floodBg(t) {
      var seedTol2 = t * t * 3;
      var nt = Math.max(10, Math.round(t * 0.75)), neighTol2 = nt * nt * 3;
      var mask = new Uint8Array(n);
      var seed = new Int32Array(n);
      var qq = new Int32Array(n);
      var head = 0, tail = 0;
      var step = Math.max(16, Math.floor(Math.min(iw, ih) / 48));
      function pushSeed(px) {
        if (mask[px]) return;
        mask[px] = 1; seed[px] = px; qq[tail++] = px;
      }
      for (var sx = 0; sx < iw; sx += step) { pushSeed(sx); pushSeed((ih - 1) * iw + sx); }
      for (var sy = 0; sy < ih; sy += step) { pushSeed(sy * iw); pushSeed(sy * iw + iw - 1); }
      pushSeed(0); pushSeed(iw - 1); pushSeed((ih - 1) * iw); pushSeed(n - 1);
      while (head < tail) {
        var c = qq[head++];
        var cx = c % iw, cy = (c - cx) / iw;
        var sp = seed[c] * 4, cp = c * 4;
        var sr = d[sp], sg = d[sp + 1], sb = d[sp + 2];
        var nb;
        if (cx > 0) { nb = c - 1; if (!mask[nb]) {
          var np = nb * 4, a = d[np] - sr, b = d[np + 1] - sg, e2 = d[np + 2] - sb;
          var f = d[np] - d[cp], g = d[np + 1] - d[cp + 1], h2 = d[np + 2] - d[cp + 2];
          if (a * a + b * b + e2 * e2 <= seedTol2 && f * f + g * g + h2 * h2 <= neighTol2) {
            mask[nb] = 1; seed[nb] = seed[c]; qq[tail++] = nb;
          }
        } }
        if (cx < iw - 1) { nb = c + 1; if (!mask[nb]) {
          var np2 = nb * 4, a2 = d[np2] - sr, b2 = d[np2 + 1] - sg, e3 = d[np2 + 2] - sb;
          var f2 = d[np2] - d[cp], g2 = d[np2 + 1] - d[cp + 1], h3 = d[np2 + 2] - d[cp + 2];
          if (a2 * a2 + b2 * b2 + e3 * e3 <= seedTol2 && f2 * f2 + g2 * g2 + h3 * h3 <= neighTol2) {
            mask[nb] = 1; seed[nb] = seed[c]; qq[tail++] = nb;
          }
        } }
        if (cy > 0) { nb = c - iw; if (!mask[nb]) {
          var np3 = nb * 4, a3 = d[np3] - sr, b3 = d[np3 + 1] - sg, e4 = d[np3 + 2] - sb;
          var f3 = d[np3] - d[cp], g3 = d[np3 + 1] - d[cp + 1], h4 = d[np3 + 2] - d[cp + 2];
          if (a3 * a3 + b3 * b3 + e4 * e4 <= seedTol2 && f3 * f3 + g3 * g3 + h4 * h4 <= neighTol2) {
            mask[nb] = 1; seed[nb] = seed[c]; qq[tail++] = nb;
          }
        } }
        if (cy < ih - 1) { nb = c + iw; if (!mask[nb]) {
          var np4 = nb * 4, a4 = d[np4] - sr, b4 = d[np4 + 1] - sg, e5 = d[np4 + 2] - sb;
          var f4 = d[np4] - d[cp], g4 = d[np4 + 1] - d[cp + 1], h5 = d[np4 + 2] - d[cp + 2];
          if (a4 * a4 + b4 * b4 + e5 * e5 <= seedTol2 && f4 * f4 + g4 * g4 + h5 * h5 <= neighTol2) {
            mask[nb] = 1; seed[nb] = seed[c]; qq[tail++] = nb;
          }
        } }
      }
      return { mask: mask, count: tail };
    }
    var fg = floodBg(tol);
    // 保护：容差过宽把整图几乎全吃成背景时，退回更严的一档重跑
    if (fg.count > n * 0.92 && tol > 14) fg = floodBg(14);
    bgMask = fg.mask; bgCount = fg.count;

    // 前景连通域：同时统计每个连通域与各层 plan.box 的重叠像素数
    var lab = new Int32Array(n), cnt = 0, stats = [null];
    for (var p = 0; p < n; p++) {
      if (bgMask[p] || lab[p]) continue;
      cnt++;
      var q2 = [p], s0 = {
        area: 0, sx: 0, sy: 0, minx: iw, miny: ih, maxx: 0, maxy: 0,
        hits: new Int32Array(plan.length)
      };
      lab[p] = cnt;
      while (q2.length) {
        var c = q2.pop();
        var cx = c % iw, cy = (c - cx) / iw;
        s0.area++; s0.sx += cx; s0.sy += cy;
        if (cx < s0.minx) s0.minx = cx;
        if (cx > s0.maxx) s0.maxx = cx;
        if (cy < s0.miny) s0.miny = cy;
        if (cy > s0.maxy) s0.maxy = cy;
        var ux = cx / iw, uy = cy / ih;
        for (var hk = 1; hk < plan.length; hk++) {
          var hb = plan[hk].box;
          if (ux >= hb[0] && ux <= hb[0] + hb[2] && uy >= hb[1] && uy <= hb[1] + hb[3]) s0.hits[hk]++;
        }
        if (cx > 0 && !bgMask[c - 1] && !lab[c - 1]) { lab[c - 1] = cnt; q2.push(c - 1); }
        if (cx < iw - 1 && !bgMask[c + 1] && !lab[c + 1]) { lab[c + 1] = cnt; q2.push(c + 1); }
        if (cy > 0 && !bgMask[c - iw] && !lab[c - iw]) { lab[c - iw] = cnt; q2.push(c - iw); }
        if (cy < ih - 1 && !bgMask[c + iw] && !lab[c + iw]) { lab[c + iw] = cnt; q2.push(c + iw); }
      }
      stats.push(s0);
    }

    // 连通域归属：按与各层 box 的重叠面积；跨层大块标记为 -2，输出时逐像素按框拆分
    var minArea = Math.max(24, n * 0.00015);
    var owner = new Int32Array(cnt + 1);
    for (var k = 1; k <= cnt; k++) {
      owner[k] = -1;
      var s1 = stats[k];
      if (!s1 || s1.area < minArea) continue;
      var bh = s1.hits, best = -1, bestHits = 0, second = 0;
      for (var li = 1; li < plan.length; li++) {
        var hv = bh[li] || 0;
        if (hv > bestHits) { second = bestHits; bestHits = hv; best = li; }
        else if (hv > second) second = hv;
      }
      var ratio = bestHits / s1.area;
      if (ratio >= 0.22 && second >= s1.area * 0.12) {
        owner[k] = -2;   // 跨层大块：文字压图/主体相连时按框逐像素切开
      } else if (ratio >= 0.10) {
        owner[k] = best;
      } else {
        // 没有明显落在任何框里：质心 + 最近框兜底
        var ccx = s1.sx / s1.area / iw, ccy = s1.sy / s1.area / ih;
        var bd = -1, bd2 = 1e9;
        for (var li3 = 1; li3 < plan.length; li3++) {
          var b = plan[li3].box;
          if (ccx >= b[0] && ccx <= b[0] + b[2] && ccy >= b[1] && ccy <= b[1] + b[3]) { bd = li3; break; }
          var dx = ccx - (b[0] + b[2] / 2), dy = ccy - (b[1] + b[3] / 2);
          var dd = dx * dx + dy * dy;
          if (dd < bd2) { bd2 = dd; bd = li3; }
        }
        owner[k] = bd;
      }
    }

    // 像素归属：整块归 owner[k]；跨层大块(-2)按归一化坐标从高层到低层逐像素落框
    function pixOwner(p) {
      var k = lab[p];
      if (!k) return -1;
      var o = owner[k];
      if (o >= 1) return o;
      if (o !== -2) return -1;
      var px = p % iw, py = (p - px) / iw;
      var ux = px / iw, uy = py / ih;
      for (var z = plan.length - 1; z >= 1; z--) {
        var b = plan[z].box;
        if (ux >= b[0] && ux <= b[0] + b[2] && uy >= b[1] && uy <= b[1] + b[3]) return z;
      }
      return -1;
    }

    // 先扫一遍求每层实际外接矩形与非透明像素数
    var boxes = [], pxCount = [];
    for (var z0 = 0; z0 < plan.length; z0++) boxes.push(null);
    for (var pp = 0; pp < n; pp++) {
      if (bgMask[pp]) continue;
      var oz = pixOwner(pp);
      if (oz < 1) continue;
      var xx2 = pp % iw, yy2 = (pp - xx2) / iw;
      pxCount[oz] = (pxCount[oz] || 0) + 1;
      var bs = boxes[oz];
      if (!bs) boxes[oz] = { minx: xx2, miny: yy2, maxx: xx2, maxy: yy2 };
      else {
        if (xx2 < bs.minx) bs.minx = xx2;
        if (xx2 > bs.maxx) bs.maxx = xx2;
        if (yy2 < bs.miny) bs.miny = yy2;
        if (yy2 > bs.maxy) bs.maxy = yy2;
      }
    }

    var items = [];
    for (var li2 = 0; li2 < plan.length; li2++) {
      var isBg = (li2 === 0);
      var rx, ry, rw, rh;   // 这一层在导出图里的像素范围
      if (isBg) {
        // 背景层强制铺满，避免模型给的框偏小导致整张图出洞
        rx = 0; ry = 0; rw = iw; rh = ih;
      } else {
        var bs2 = boxes[li2];
        if (!bs2) continue;   // 这层没分到像素，跳过
        rx = bs2.minx; ry = bs2.miny;
        rw = bs2.maxx - bs2.minx + 1; rh = bs2.maxy - bs2.miny + 1;
      }
      if (rw < 8 || rh < 8) continue;
      var c2 = document.createElement('canvas');
      c2.width = rw; c2.height = rh;
      var ctx2 = c2.getContext('2d');
      if (isBg) {
        ctx2.drawImage(img, rx, ry, rw, rh, 0, 0, rw, rh);
      } else {
        var out = ctx2.createImageData(rw, rh), od = out.data;
        for (var yy = 0; yy < rh; yy++) {
          var rowP = (ry + yy) * iw + rx;
          for (var xx = 0; xx < rw; xx++) {
            var pp2 = rowP + xx;
            if (pixOwner(pp2) === li2) {
              var si = pp2 * 4, di = (yy * rw + xx) * 4;
              od[di] = d[si]; od[di + 1] = d[si + 1]; od[di + 2] = d[si + 2]; od[di + 3] = 255;
            }
          }
        }
        ctx2.putImageData(out, 0, 0);
      }
      var durl = c2.toDataURL('image/png');
      var fp = pathMod.join(state.tmp, 'split_' + Date.now() + '_' + li2 + '.png');
      fs.writeFileSync(fp, Buffer.from(durl.slice(durl.indexOf(',') + 1), 'base64'));
      items.push({
        path: fp,
        x: ref.x + (rx / iw) * ref.rw,
        y: ref.y + (ry / ih) * ref.rh,
        w: (rw / iw) * ref.rw,
        h: (rh / ih) * ref.rh,
        name: plan[li2].name,
        alpha: !isBg,
        px: isBg ? n : (pxCount[li2] || 0)
      });
    }
    return items;
  }

  // AI 重构拆层：场景底整幅铺满（AI 补全遮挡），叠加层从原图按 box 像素提取，文字层交 PS 直接建可编辑文字图层
  function buildRebuildItems(img, sceneImg, scenePath, iw, ih, plan, ref) {
    var cv = document.createElement('canvas');
    cv.width = iw; cv.height = ih;
    var ctx = cv.getContext('2d');
    ctx.drawImage(sceneImg, 0, 0, iw, ih);
    // 文字层不走像素抠图；只把需要像素提取的叠加区贴回场景底
    var cutPlan = [plan[0]], cutIdx = [0];
    for (var i = 1; i < plan.length; i++) {
      if (plan[i].kind === 'text') continue;
      var b = plan[i].box, pad = 0.012;
      var x0 = Math.max(0, Math.floor((b[0] - pad) * iw));
      var y0 = Math.max(0, Math.floor((b[1] - pad) * ih));
      var x1 = Math.min(iw, Math.ceil((b[0] + b[2] + pad) * iw));
      var y1 = Math.min(ih, Math.ceil((b[1] + b[3] + pad) * ih));
      if (x1 > x0 + 2 && y1 > y0 + 2) {
        ctx.drawImage(img, x0, y0, x1 - x0, y1 - y0, x0, y0, x1 - x0, y1 - y0);
      }
      cutPlan.push(plan[i]);
      cutIdx.push(i);
    }
    var cut = buildSplitLayers(cv, iw, ih, cutPlan, ref);
    var byPlan = {};
    for (var c = 1; c < cut.length; c++) {
      if (!cut[c].alpha) continue;
      cut[c].name = cutPlan[c].name;
      byPlan[cutIdx[c]] = cut[c];
    }
    var out = [{
      path: scenePath,
      x: ref.x, y: ref.y, w: ref.rw, h: ref.rh,
      name: '场景底·AI重构',
      alpha: false,
      px: iw * ih
    }];
    for (var j = 1; j < plan.length; j++) {
      var p = plan[j], nm = p.name;
      if (p.kind === 'text') {
        if (!p.text) continue;
        out.push({
          textLayer: true,
          text: p.text,
          color: p.color,
          style: p.style,
          x: ref.x + p.box[0] * ref.rw,
          y: ref.y + p.box[1] * ref.rh,
          w: p.box[2] * ref.rw,
          h: p.box[3] * ref.rh,
          name: nm,
          alpha: true
        });
      } else if (byPlan[j]) {
        if (p.kind === 'object') nm += '（请替换实拍图）';
        byPlan[j].name = nm;
        byPlan[j].psMask = true;
        byPlan[j].kind = p.kind;
        byPlan[j].box = [
          ref.x + p.box[0] * ref.rw,
          ref.y + p.box[1] * ref.rh,
          p.box[2] * ref.rw,
          p.box[3] * ref.rh
        ];
        out.push(byPlan[j]);
      }
    }
    return out;
  }

  async function splitToLayers(mode) {
    if (state.busy) return;
    if (!state.key) { setStatus('先填 API Key', 'bad'); return; }
    setBusy(true);
    var t0 = Date.now();
    var tick = setInterval(function () {
      if (statusKind) return;
      $('status').textContent = statusBase + ' · ' + Math.round((Date.now() - t0) / 1000) + 's';
    }, 1000);
    try {
      if (!(await refreshInfo())) { setStatus('先在 Photoshop 里打开一张图', 'bad'); return; }
      var hasSel = !!(state.doc.sel && state.doc.sel.w > 1);
      setStatus('正在导出画面…');
      var er = await exportRefOnly(hasSel ? 'selection' : 'document', 2560);
      if (!er.ok) { setStatus(er.msg, 'bad'); return; }
      var ref = er.ref;
      var img = await loadImageEl(ref.path);
      if (!img) throw new Error('读不到导出的画面');
      var iw = img.naturalWidth || ref.w, ih = img.naturalHeight || ref.h;

      var j = await refJpeg(ref.path, 1280);
      var url = j ? j.url : null;
      if (!url) {
        var b64src = fs.readFileSync(ref.path).toString('base64');
        url = 'data:image/png;base64,' + b64src;
      }
      var isRebuild = (mode === 'rebuild');
      var plan, items;
      if (isRebuild) {
        setStatus('正在识别后期叠加层…');
        var out = await chatCall([
          { role: 'system', content: REBUILD_SYSTEM },
          { role: 'user', content: [
            { type: 'text', text: '判断哪些是后期叠加层，输出 JSON 数组。' },
            { type: 'image_url', image_url: { url: url } }
          ] }
        ], 3000, { model: PLAN_MODEL, noThink: true, tag: 'rebuild-plan' });
        plan = parseRebuildPlan(out.text);
        if (!plan) {
          var why = planFailReason(out.text);
          logLine('rebuild plan parse fail: ' + why);
          throw new Error('模型没给出可用的叠加层计划（' + why + '）');
        }
        var onames = [];
        for (var k = 0; k < plan.length; k++) onames.push(plan[k].name);
        logLine('rebuild plan ' + plan.length + ': ' + onames.join(' / '));

        setStatus('正在逆向还原场景底（约 15 秒）…');
        var rmPrompt = buildRemovePrompt(plan);
        logLine('rebuild prompt: ' + rmPrompt.slice(0, 220));
        var res = await apiPostPath('/v1/images/edits', {
          model: MODEL, prompt: rmPrompt, n: 1,
          watermark: state.watermark, prompt_extend: false,
          self_correction: false,
          response_format: 'b64_json',
          size: legalApiSize(iw, ih),
          images: [{ image_url: url }]
        });
        var item0 = res && res.data && res.data[0];
        if (!item0 || !item0.b64_json) throw new Error('场景底重绘没有返回图片');
        var buf = Buffer.from(item0.b64_json, 'base64');
        var scenePath = pathMod.join(state.tmp, 'rebuild_scene_' + Date.now() + imageExt(buf));
        fs.writeFileSync(scenePath, buf);
        var sceneImg = await loadImageEl(scenePath);
        if (!sceneImg) throw new Error('读不到还原的场景底');
        logLine('rebuild scene ok ' + pngDim(buf) + ' ' + buf.length + 'B');

        setStatus('正在提取叠加层、按层级归组…');
        items = buildRebuildItems(img, sceneImg, scenePath, iw, ih, plan, ref);
      } else {
        setStatus('正在识别元素、生成分层计划…');
        var out = await chatCall([
          { role: 'system', content: PLAN_SYSTEM },
          { role: 'user', content: [
            { type: 'text', text: '把这张图拆成可编辑图层，输出 JSON 数组。' },
            { type: 'image_url', image_url: { url: url } }
          ] }
        ], 3000, { model: PLAN_MODEL, noThink: true, tag: 'plan' });
        plan = parsePlan(out.text);
        if (!plan) {
          var why = planFailReason(out.text);
          logLine('plan parse fail: ' + why);
          throw new Error('模型没给出可用的分层计划（' + why + '）');
        }
        var names = [];
        for (var i = 0; i < plan.length; i++) names.push(plan[i].name);
        logLine('plan ' + plan.length + ': ' + names.join(' / '));

        setStatus('正在分割前景、按计划分层…');
        items = buildSplitLayers(img, iw, ih, plan, ref);
      }
      var matted = 0;
      for (var q = 0; q < items.length; q++) if (items[q].alpha) matted++;
      if (!items.length) throw new Error('没有可切的区域');
      logLine('split items ' + items.length + ', matted ' + matted);
      logLine('split px ' + items.map(function (it) { return it.px; }).join('/'));

      // 有背景层时才隐藏原层：否则会把底图藏起来，画面出洞
      var payload = {
        items: items,
        hideSrc: (plan[0] && (plan[0].kind === 'background' || plan[0].kind === 'scene') &&
          items.length && items[0].alpha === false) ? 1 : 0
      };
      var raw = await hostEval('placeSplitLayers(' + JSON.stringify(JSON.stringify(payload)) + ')', 180000);
      var r = parse(raw);
      if (!r || !r.ok) throw new Error('放置图层失败：' + String(raw).slice(0, 120));
      if (r.ai) logLine('ps ai ' + r.ai);
      if (r.warns) logLine('split warn ' + r.warns);
      if ($('splitState')) $('splitState').textContent = r.n + ' 层';
      logLine('split ok ' + r.n + ' layers in ' + r.group);
      setStatus('已拆成 ' + r.n + ' 层（' + matted + ' 层透明底）· 组「' + r.group + '」', 'ok');
      refreshInfo();
    } catch (e) {
      logLine('split err ' + (e && e.message ? e.message : e));
      setStatus('拆层失败：' + (e && e.message ? e.message : e), 'bad');
    } finally {
      clearInterval(tick);
      setBusy(false);
    }
  }

  // 生成后自检：视觉模型找文字错误 → 以「刚出的草稿图」为底 /images/edits 重绘一次。
  // 文生图也不能退回 generations 只拼修正词（构图会整个变掉），图生图也不能重发最初参考图。
  async function selfCorrect(buf, prompt) {
    try {
      var im = await imageForEdit(buf);
      if (!im) { logLine('selffix skip: draft image unusable'); return null; }
      setStatus('正在自检画面文字…');
      var out = await chatCall([
        { role: 'system', content: FIX_SYSTEM },
        { role: 'user', content: [
          { type: 'text', text: '原提示词要求：' + prompt + '。检查这张图的文字是否符合要求；没问题输出：无' },
          { type: 'image_url', image_url: { url: im.url } }
        ] }
      ], 900);
      var fx = parseFixCritique(String(out.text || ''));
      if (!fx.hasError) { logLine('selffix: clean'); return null; }
      var crit = fx.crit;
      logLine('selffix crit: ' + crit.replace(/\s+/g, ' ').slice(0, 200));
      setStatus('自修正：发现文字问题，正在按草稿图修正…');
      var dim = pngDim(buf).split('x');
      var dW = parseInt(dim[0], 10) || 0, dH = parseInt(dim[1], 10) || 0;
      var body2 = {
        model: MODEL,
        prompt: prompt + '。【修正意见】' + crit + '。只修正上述文字，其余构图、光影、材质、位置保持不变。',
        n: 1,
        watermark: state.watermark,
        prompt_extend: false,
        self_correction: false,   // 外部 VLM 循环已经在挑错，这里不再叠一层服务端自修正
        response_format: 'b64_json',
        images: [{ image_url: im.url }],
        size: (dW > 0 && dH > 0) ? legalApiSize(dW, dH) : 'auto'
      };
      var res = await apiPostPath('/v1/images/edits', body2);
      var item = res && res.data && res.data[0];
      if (!item) return null;
      var buf2 = item.b64_json ? Buffer.from(item.b64_json, 'base64') : await downloadBinary(item.url);
      if (!isImageBuf(buf2)) { logLine('selffix: bad fixed image'); return null; }
      logLine('selffix ok ' + pngDim(buf2) + ' edits on draft');
      return { buf: buf2, crit: crit };
    } catch (e) {
      logLine('selffix err ' + (e && e.message));
      return null;
    }
  }

  // 海报纠错重绘：拿上一版成图当底稿，对照原提示词挑错 → /images/edits 重绘 → 新建图层
  async function fixRedraw() {
    if (state.busy) return;
    if (!state.lastShot || !state.lastPrompt) { setStatus('先生成一版，再点纠错重绘', 'bad'); return; }
    if (!state.key) { setStatus('先填 API Key', 'bad'); return; }
    setBusy(true);
    var t0 = Date.now();
    var tick = setInterval(function () {
      if (statusKind) return;
      $('status').textContent = statusBase + ' · ' + Math.round((Date.now() - t0) / 1000) + 's';
    }, 1000);
    try {
      setStatus('正在对照原提示词检查文字…');
      var shot = state.lastShot;
      // 和自检修正同一条压缩兜底：2048 PNG 直接塞 data URL 容易撞接口 10MB 上限
      var im = await imageForEdit(fs.readFileSync(shot.path));
      if (!im) throw new Error('上一版成图读取失败');
      var out = await chatCall([
        { role: 'system', content: FIX_SYSTEM },
        { role: 'user', content: [
          { type: 'text', text: '原提示词要求：' + state.lastPrompt + '。检查这张图的文字是否符合要求；没问题输出：无' },
          { type: 'image_url', image_url: { url: im.url } }
        ] }
      ], 900);
      var fx = parseFixCritique(String(out.text || ''));
      if (!fx.hasError) {
        setStatus('没发现文字错误，不用重绘', 'ok');
        return;
      }
      var crit = fx.crit;
      logLine('fixredraw crit: ' + crit.replace(/\s+/g, ' ').slice(0, 200));
      setStatus('发现文字问题，正在重绘…');
      var body = {
        model: MODEL,
        prompt: state.lastPrompt + '。【修正意见】' + crit + '。严格只修正上述文字，其余构图、光影、材质、位置保持不变。',
        n: 1,
        watermark: state.watermark,
        prompt_extend: false,
        self_correction: false,
        response_format: 'b64_json',
        images: [{ image_url: im.url }],
        size: (shot.w > 0 && shot.h > 0) ? legalApiSize(shot.w, shot.h) : 'auto'
      };
      var res = await apiPostPath('/v1/images/edits', body);
      var item = res && res.data && res.data[0];
      if (!item) throw new Error('重绘没有返回图片');
      var buf = item.b64_json ? Buffer.from(item.b64_json, 'base64') : await downloadBinary(item.url);
      if (!isImageBuf(buf)) throw new Error('重绘图片数据异常（文件头不是图片）');
      var file = pathMod.join(state.tmp, 'fix_' + Date.now() + imageExt(buf));
      fs.writeFileSync(file, buf);
      var rc = shot.rect || { x: 0, y: 0, w: shot.w, h: shot.h };
      var raw = await hostEval(
        'placeImage(' + JSON.stringify(file) + ',' + rc.x + ',' + rc.y + ',' + rc.w + ',' + rc.h + ',' +
        (shot.stretch ? 'true' : 'false') + ',' + (shot.feather || 0) + ',' +
        (shot.matchTex ? 'true' : 'false') + ',0)',
        60000
      );
      var pr = parse(raw);
      if (!pr || !pr.ok) throw new Error('重绘回填失败：' + String(raw).slice(0, 100));
      state.fixCount = (state.fixCount || 0) + 1;
      // 关键：重绘结果成为新的「上一版」，否则连点两次/查看/导出拿的还是旧图
      var fd = pngDim(buf).split('x');
      state.lastShot = {
        path: file,
        w: parseInt(fd[0], 10) || shot.w || 0,
        h: parseInt(fd[1], 10) || shot.h || 0,
        layer: pr.layer || '',
        rect: shot.rect || rc,
        stretch: shot.stretch,
        feather: shot.feather || 0,
        matchTex: shot.matchTex
      };
      updateResultBtns();
      logLine('fixredraw ok ' + pr.layer + ' v' + state.fixCount + ' lastShot ' +
        state.lastShot.w + 'x' + state.lastShot.h);
      setStatus('已纠错重绘并新建图层「' + pr.layer + '」（第 ' + state.fixCount + ' 版）· 与上一版叠着可对比', 'ok');
    } catch (e) {
      logLine('fixredraw err ' + (e && e.message ? e.message : e));
      setStatus('纠错重绘失败：' + (e && e.message ? e.message : e), 'bad');
    } finally {
      clearInterval(tick);
      setBusy(false);
    }
  }

  // ---------- 主流程 ----------
  // 参考图转 JPEG data URL：接口限制 10MB/图，PS 导出的 2048 PNG 常有 10MB+
  function refJpeg(path, maxW) {
    return new Promise(function (resolve) {
      try {
        var img = new Image();
        img.onload = function () {
          try {
            var w = img.width, h = img.height;
            var k = Math.min(1, maxW / Math.max(w, h));
            w = Math.max(1, Math.round(w * k));
            h = Math.max(1, Math.round(h * k));
            // 接口要求长宽比 ≤ 3:1：超了就在短边补白，别让整张图被拒
            var cw = w, ch = h, ox = 0, oy = 0;
            if (Math.max(w, h) / Math.min(w, h) > 3) {
              if (w >= h) { ch = Math.round(w / 3); oy = Math.round((ch - h) / 2); }
              else { cw = Math.round(h / 3); ox = Math.round((cw - w) / 2); }
            }
            var cv = document.createElement('canvas');
            cv.width = cw; cv.height = ch;
            var ctx = cv.getContext('2d');
            ctx.fillStyle = '#fff';
            ctx.fillRect(0, 0, cw, ch);
            ctx.drawImage(img, ox, oy, w, h);
            resolve({ url: cv.toDataURL('image/jpeg', 0.9), w: cw, h: ch });
          } catch (e) { resolve(null); }
        };
        img.onerror = function () { resolve(null); };
        img.src = 'file:///' + String(path).replace(/\\/g, '/').replace(/^\//, '');
      } catch (e) { resolve(null); }
    });
  }

  // 成图 → 可送进 /images/edits 的 data URL：base64 > 7MB 字符（约 5.2MB 二进制，
  // 接口上限 10MB）就先压成 1600 长边 JPEG。自检修正与纠错重绘共用。
  async function imageForEdit(buf) {
    if (!isImageBuf(buf)) return null;
    var mime = imageMime(buf);
    var b64 = buf.toString('base64');
    if (b64.length <= 7 * 1024 * 1024) return { url: 'data:' + mime + ';base64,' + b64 };
    var tf = pathMod.join(state.tmp || os.tmpdir(), 'editsrc_' + Date.now() + imageExt(buf));
    fs.writeFileSync(tf, buf);
    var j = await refJpeg(tf, 1600);
    try { fs.unlinkSync(tf); } catch (eU) { }   // 压缩完即清，别在 tmp 里堆大图
    if (!j) { logLine('edit img: jpeg fallback failed'); return null; }
    logLine('edit img: jpeg fallback ' + j.w + 'x' + j.h + ' ' + (j.url.length / 1048576).toFixed(2) + 'MB');
    return { url: j.url, w: j.w, h: j.h };
  }

  async function buildImages(refs) {
    var out = [];
    var steps = [2048, 1600, 1280, 1024];
    for (var i = 0; i < refs.length; i++) {
      var j = null;
      for (var k = 0; k < steps.length; k++) {
        j = await refJpeg(refs[i].path, steps[k]);
        if (!j) break;
        if (j.url.length <= 6 * 1024 * 1024) break;
      }
      if (j) {
        logLine('img' + i + ' ' + j.w + 'x' + j.h + ' ' +
          (j.url.length / 1048576).toFixed(2) + 'MB jpeg');
        out.push({ image_url: j.url });
        continue;
      }
      // canvas 不可用时退回 PNG，但先卡住接口的 10MB 上限（base64 约 1.37 倍）
      var b64 = fs.readFileSync(refs[i].path).toString('base64');
      if (b64.length > 7 * 1024 * 1024) {
        throw new Error('参考图太大（约 ' + (b64.length * 1.37 / 1048576).toFixed(0) +
          'MB），请缩小选区或换小一点的图层再试');
      }
      logLine('img' + i + ' png ' + (b64.length / 1048576).toFixed(2) + 'MB');
      out.push({ image_url: 'data:image/png;base64,' + b64 });
    }
    return out;
  }
  function buildBody(prompt, ref, images) {
    var hasRef = !!ref;
    var size = pxSize();
    var body = {
      model: MODEL,
      prompt: prompt,
      n: 1,
      watermark: state.watermark,
      prompt_extend: false,   // 平台侧固定增强已停用：改写交给面板里的「AI 扩写」
      self_correction: !!state.nativeFix,
      response_format: 'b64_json'
    };
    if (hasRef) {
      if (!images || !images.length) throw new Error('参考图没准备好');
      body.images = images;
      body.size = size || 'auto';
    } else {
      body.size = size || (state.sizeClass === '4K' ? '4K' : '2K');
    }
    return { body: body, hasRef: hasRef };
  }

  async function run() {
    if (state.busy) { setStatus('上一步还在跑，稍等'); return; }
    if (!state.key) { setStatus('先填 API Key', 'bad'); return; }
    state.canceled = false;
    var prompt = String($('prompt').value || '').trim();
    if (!prompt) { setStatus('提示词是空的', 'bad'); return; }
    if (!(await refreshInfo())) { setStatus('没有打开的文档', 'bad'); return; }
    // 风格都是编辑模板：没手动取图就用当前选区（或当前图层）自动导一张，
    // 别让用户卡在「拉了选框 ≠ 取了参考图」上。
    var curStyle = styleById(style.id);
    if (curStyle && curStyle.mode === 'edit' && !state.ref) {
      var st = curStyle;
      var hasSel = !!(state.doc.sel && state.doc.sel.w > 1);
      setStatus('「' + (st ? st.name : '所选风格') + '」需要参考图，正在把' +
        (hasSel ? '当前选区' : '当前图层') + '导出…');
      var er = await exportRefOnly(hasSel ? 'selection' : 'document');
      if (!er.ok) {
        setStatus('「' + (st ? st.name : '所选风格') + '」是编辑模板：' + er.msg, 'bad');
        return;
      }
      state.ref = er.ref;
      state.extraRefs = [];
      renderRefs();
      renderFill();
      logLine('style autoref ' + er.ref.w + 'x' + er.ref.h + (hasSel ? ' sel' : ' layer'));
      setStatus('参考图已就绪 ' + er.ref.w + '×' + er.ref.h + '，继续生成…');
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
    state.pending = null;   // 新一轮开始：上一轮没回填成功的作废
    updateRetryBtn();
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
      // 生成前 AI 扩写：只对短提示词做（长模板再扩写既慢又容易改味）
      if (state.aiExpand) {
        if (prompt.length <= 300) {
          setStatus('生成前扩写提示词…');
          var ex = await chatCall([
            { role: 'system', content: EXPAND_SYSTEM },
            { role: 'user', content: expandContext() + String.fromCharCode(10) + '需求：' + prompt }
          ], 1200);
          if (ex.text && ex.text.length > prompt.length) {
            captureOrigin(prompt);
            prompt = ex.text;
            $('prompt').value = prompt;
            $('pLen').textContent = prompt.length + ' 字';
            fitPrompt();
            style.applied = false;
            updateStyleTag();
            logLine('auto expand ' + prompt.length + ' chars finish=' + (ex.fin || '?'));
          } else {
            logLine('auto expand skipped: no longer text');
          }
        } else {
          logLine('auto expand skip: prompt ' + prompt.length + ' chars');
        }
      }
      state.lastPrompt = prompt;
      var refList = task.ref ? [task.ref].concat(state.extraRefs || []) : [];
      var imgs = refList.length ? await buildImages(refList) : null;
      if (refList.length) logLine('refs ' + refList.length);
      var built = buildBody(prompt, task.ref, imgs);
      if (style.id) logLine('style ' + style.id + ' ' + (prompt === (styleById(style.id) || {}).promptEn ? 'en' : 'zh'));
      var endpoint = built.hasRef ? 'edits' : 'generations';
      setStatus((built.hasRef ? '正在按参考图改图' : '正在文生图') + '（' + (built.body.size) + '）…');

      var t0 = Date.now();
      // 等待模型时每秒显示已等待秒数，别让「改走代理…」看起来像卡住
      tick = setInterval(function () {
        if (statusKind) return;
        $('status').textContent = statusBase + ' · ' + Math.round((Date.now() - t0) / 1000) + 's';
      }, 1000);
      var res = await apiPost(endpoint, built.body);
      noteUsage(res);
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
      if (!isImageBuf(buf)) throw new Error('图片数据异常（' + (buf ? buf.length : 0) + ' 字节，文件头不是图片）');

      var fixedNote = '';
      if (state.selfFix) {
        var fix = await selfCorrect(buf, prompt);
        if (fix && fix.buf) { buf = fix.buf; fixedNote = ' · 自修正'; }
      }
      var file = pathMod.join(state.tmp, 'shot_' + Date.now() + imageExt(buf));
      fs.writeFileSync(file, buf);
      var shotDim = pngDim(buf).split('x');
      state.lastShot = {
        path: file,
        w: parseInt(shotDim[0], 10) || 0,
        h: parseInt(shotDim[1], 10) || 0,
        layer: '',
        rect: { x: fill.x, y: fill.y, w: fill.w, h: fill.h },
        stretch: task.stretch,
        feather: feather,
        matchTex: task.matchTex
      };
      updateResultBtns();
      setStatus('已出图，正在对齐并回填 Photoshop…');

      // 记录出图像素与回填区尺寸：两者一致说明没有缩放，锐度就只来自模型本身
      logLine('img ' + pngDim(buf) + ' | fill ' + fill.w + 'x' + fill.h +
        ' | feather ' + feather + ' | tex ' + (task.matchTex ? 1 : 0));

      // 自动对齐：模型重绘常有 1~2% 的整体缩放/平移，直接回填会在羽化边界露接缝。
      // 生成成功 ≠ 回填成功：回填所需的一切存进 pending；回填失败时点「重试回填」只重跑这一段，不再调 API
      state.pending = {
        file: file, fill: { x: fill.x, y: fill.y, w: fill.w, h: fill.h },
        task: task, feather: feather, aboveId: aboveId,
        docId: task.docId, docW: task.docW, docH: task.docH,
        outW: parseInt(shotDim[0], 10) || 0, outH: parseInt(shotDim[1], 10) || 0,
        t0: t0, fixedNote: fixedNote, prompt: String(prompt).slice(0, 2000)
      };
      updateRetryBtn();
      await placeGenerated(state.pending);
    } catch (e) {
      if (state.canceled) setStatus('已取消（未回填）', 'bad');
      else if (state.pending) setStatus('已生成，回填失败：' + e.message + ' · 可点「重试回填」，不会再调 API', 'bad');
      else setStatus('失败：' + e.message, 'bad');
    } finally {
      if (tick) clearInterval(tick);
      setBusy(false);
    }
  }

  // 回填：对齐 → 文档校验 → placeImage。失败时 state.pending 保留，点「重试回填」只重跑这一段
  async function placeGenerated(p) {
    var task = p.task, fill = p.fill, file = p.file;
    // 自动对齐：模型重绘常有 1~2% 的整体缩放/平移，直接回填会在羽化边界露接缝。
    // 匹配出 s,t 后，不再按原 fill 矩形拉伸整张图，而是把整个图乘以 1/s
    // 并平移到对齐位置（少掉的那几像素边缘由原图补上，所以不会留白）。
    var pf = { x: fill.x, y: fill.y, w: fill.w, h: fill.h };
    var alignNote = '';
    if (task.autoAlign && task.ref && task.ref.mode === 'file') {
      logLine('align skip: imported ref');
    } else if (task.autoAlign && task.ref) {
      setStatus('已出图，正在自动对齐回填…');
      try {
        // estimateAlign 会把两张图都压到回填区的 W:H。stretch=true 时这个非等比拉伸也会
        // 真实发生在回填里，坐标一致；stretch=false 则是「等比覆盖、居中裁切」，比例不同时
        // 不能拿被拉伸过的配准结果去算缩放/位移，宁可跳过对齐，也不能错位。
        var oW = p.outW || 0;
        var oH = p.outH || 0;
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

    if (state.canceled) throw new Error('已取消');
    // 等待期间的文档切换/画布缩放保护：回填坐标是按开始时的文档算的，不对就绝不落层
    var nowInfo = parse(await hostEval('getInfo()', 8000));
    if (!nowInfo || !nowInfo.doc || nowInfo.docId !== p.docId ||
        nowInfo.w !== p.docW || nowInfo.h !== p.docH) {
      throw new Error('等待期间 Photoshop 文档或画布已变化，已停止回填');
    }

    var raw = await hostEval(
      'placeImage(' + JSON.stringify(file) + ',' +
      pf.x + ',' + pf.y + ',' + pf.w + ',' + pf.h + ',' +
      (task.stretch ? 'true' : 'false') + ',' + p.feather + ',' +
      (task.matchTex ? 'true' : 'false') + ',' + p.aboveId + ')',
      60000
    );
    var r = parse(raw);
    if (!r || !r.ok) throw new Error('回填失败：' + String(raw).slice(0, 120));
    logLine('mask ' + (r.masked ? 'ok' : (r.maskError ? 'FAIL ' + r.maskError : 'off')));

    if (state.lastShot) state.lastShot.layer = r.layer;
    setStatus('完成 · ' + r.layer + ' · ' + r.w + '×' + r.h +
      (r.masked ? ' · 羽化' : '') + (r.textured ? ' · 质感匹配' : '') +
      (r.maskError ? ' · 羽化失败：' + String(r.maskError).slice(0, 60) : '') +
      alignNote + p.fixedNote +
      ' · 用时 ' + ((Date.now() - p.t0) / 1000).toFixed(1) + 's', 'ok');
    state.pending = null;
    updateRetryBtn();
    pushHistory({
      t: new Date().toISOString(), prompt: p.prompt || '',
      file: file, w: r.w, h: r.h, layer: r.layer,
      mode: (task.ref ? 'edit' : 'gen')
    });
    trimTemp();
  }

  async function retryPlace() {
    if (state.busy || !state.pending) return;
    setBusy(true);
    try {
      setStatus('正在重试回填（不会再调 API）…');
      await placeGenerated(state.pending);
    } catch (e) {
      setStatus('已生成，回填失败：' + e.message + ' · 可再点「重试回填」', 'bad');
    } finally {
      setBusy(false);
    }
  }

  function updateRetryBtn() {
    var b = $('retryPlace');
    if (b) b.disabled = state.busy || !state.pending;
  }

  // ---------- 历史（%TEMP%\SenseNovaBridge\history.json，留最近 20 条） ----------
  function histFile() { return state.tmp ? pathMod.join(state.tmp, 'history.json') : ''; }

  function loadHistory() {
    try {
      var f = histFile();
      if (!f || !fs.existsSync(f)) return [];
      var arr = JSON.parse(fs.readFileSync(f, 'utf8'));
      return Array.isArray(arr) ? arr : [];
    } catch (e) { return []; }
  }

  function pushHistory(rec) {
    try {
      var arr = loadHistory();
      arr.push(rec);
      var f = histFile();
      if (f) fs.writeFileSync(f, JSON.stringify(arr.slice(-20)), 'utf8');
      renderHistory();
    } catch (e) { }
  }

  function renderHistory() {
    var box = $('histList');
    if (!box) return;
    var arr = loadHistory().slice().reverse();
    var cnt = $('histCount');
    if (cnt) cnt.textContent = arr.length ? (arr.length + ' 条') : '空';
    box.innerHTML = '';
    if (!arr.length) {
      var d = document.createElement('div');
      d.className = 'hint';
      d.textContent = '还没有历史';
      box.appendChild(d);
      return;
    }
    arr.forEach(function (h) {
      var row = document.createElement('div');
      row.className = 'hrow';
      var t = document.createElement('span');
      t.className = 'hint';
      t.textContent = String(h.t || '').slice(5, 16).replace('T', ' ') + ' · ' +
        String(h.prompt || '').slice(0, 28);
      row.appendChild(t);
      var b1 = document.createElement('button');
      b1.className = 'ghost tiny';
      b1.textContent = '填回';
      b1.onclick = function () {
        $('prompt').value = h.prompt || '';
        $('pLen').textContent = String($('prompt').value).length + ' 字';
        fitPrompt();
        updateOriginUI();
        setStatus('已填回提示词（' + String(h.t || '').slice(5, 16).replace('T', ' ') + '）');
      };
      row.appendChild(b1);
      if (h.file && fs.existsSync(h.file)) {
        var b2 = document.createElement('button');
        b2.className = 'ghost tiny';
        b2.textContent = '查看';
        b2.onclick = function () {
          state.lastShot = { path: h.file, w: h.w, h: h.h, layer: h.layer || '' };
          viewShot();
        };
        row.appendChild(b2);
      }
      box.appendChild(row);
    });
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
        self_correction: false,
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

  // ---------- v0.17 模块一：产品配景（抠图 → 机位分析 → 空场景 → 三层编组）----------
  var scene = { filePath: '', dna: null, last: null };

  function sceneTmp(suffix) { return pathMod.join(state.tmp || os.tmpdir(), 'sc_' + Date.now() + '_' + suffix); }
  function sceneKit() { return window.SNBScene || null; }

  async function sceneSourcePath() {
    var src = String($('scSource').value || 'layer');
    if (src === 'file') {
      if (!scene.filePath || !fs.existsSync(scene.filePath)) throw new Error('先点「选文件…」选一张产品图');
      return scene.filePath;
    }
    if (src === 'ref') {
      if (!state.ref) throw new Error('先在「＋ 导入图片」里导入一张产品图');
      return state.ref.path;
    }
    var er = await exportRefOnly('document', 2048);
    if (!er.ok || !er.ref) throw new Error('导出当前图层失败：' + (er.msg || '未知错误'));
    return er.ref.path;
  }

  function sceneOverrides(dna) {
    var a = String($('scAngle').value || 'auto'), l = String($('scLight').value || 'auto');
    if (a !== 'auto') dna.camera_angle = a;
    if (l !== 'auto') dna.light_direction = l;
    return dna;
  }
  async function analyzeShotDNA(src) {
    var K = sceneKit();
    if (!K) throw new Error('scene-kit.js 没加载：关面板重开');
    var im = await imageForEdit(fs.readFileSync(src));
    if (!im) throw new Error('产品图读不出来');
    setStatus('正在分析机位与光向…');
    var out = await chatCall([
      { role: 'system', content: K.SHOT_SYSTEM },
      { role: 'user', content: [
        { type: 'text', text: '分析这张产品图的品类、主色、材质、机位、主光向、适合场景与留白位置，按格式输出 JSON。' },
        { type: 'image_url', image_url: { url: im.url } }
      ] }
    ], 1200, { model: PLAN_MODEL, noThink: true, tag: 'scene-dna' });
    var raw = String(out.text || '');
    var m = raw.match(/\{[\s\S]*\}/);
    var dna = m ? K.validateShotDNA(m[0]) : null;
    if (!dna) throw new Error('机位分析没给出合法 JSON：' + raw.slice(0, 120));
    dna = sceneOverrides(dna);
    scene.dna = dna;
    $('scDna').value = JSON.stringify(dna, null, 2);
    $('scDnaBox').open = true;
    logLine('scene dna ' + dna.category + ' ' + dna.camera_angle + ' ' + dna.light_direction);
    return dna;
  }
  function sceneDnaFromUI() {
    var K = sceneKit();
    if (!K) return null;
    var txt = String($('scDna').value || '').trim();
    var dna = txt ? K.validateShotDNA(txt) : (scene.dna || null);
    return dna ? sceneOverrides(dna) : null;
  }

  async function sceneAnalyze() {
    if (state.busy) return;
    setBusy(true);
    try {
      if (!state.tmp) state.tmp = String(await hostEval('tempDir()', 6000));
      var src = await sceneSourcePath();
      var dna = await analyzeShotDNA(src);
      $('scState').textContent = dna.category + ' · ' + dna.camera_angle + ' · 主光' + dna.light_direction;
      setStatus('机位分析完成，可编辑 JSON 后点「生成配景并编组」', 'ok');
    } catch (e) {
      logLine('scene analyze err ' + (e && e.message));
      setStatus('机位分析失败：' + (e && e.message), 'bad');
    } finally { setBusy(false); }
  }

  // 合成图：背景(铺满) + 接触阴影(multiply) + 产品，输出给 U1.6 edits 做光影融合
  async function sceneComposite(bgPath, shadowPath, productPath, px, py, sp, docW, docH, outPath) {
    var bg = await loadImageEl(bgPath);
    var sh = await loadImageEl(shadowPath);
    var pr = await loadImageEl(productPath);
    if (!bg || !pr) throw new Error('合成图读取失败');
    var cv = document.createElement('canvas');
    cv.width = docW; cv.height = docH;
    var ctx = cv.getContext('2d');
    ctx.drawImage(bg, 0, 0, docW, docH);
    if (sh) {
      ctx.save();
      ctx.globalCompositeOperation = 'multiply';
      ctx.globalAlpha = Math.max(0, Math.min(1, (sp.opacity || 0) / 100));
      ctx.drawImage(sh, px, py);
      ctx.restore();
    }
    ctx.drawImage(pr, px, py);
    var url = cv.toDataURL('image/jpeg', 0.92);
    fs.writeFileSync(outPath, Buffer.from(url.split(',')[1], 'base64'));
    return url;
  }

  // 空场景校验：U1.6 文生图偶尔会在「空镜」里画一个瓶子（实测画出过别的品牌），用 VLM 查一次
  async function sceneBgOk(buf) {
    try {
      var im = await imageForEdit(buf);
      if (!im) return true;
      var out = await chatCall([
        { role: 'system', content: '你是画面审核员。判断图片里有没有瓶子、罐子、杯子、盒子、水果、人物等商品或道具。只输出 JSON：{"object":true} 或 {"object":false}' },
        { role: 'user', content: [
          { type: 'text', text: '这是一张本应为「空场景」的背景图。图里有没有任何商品、道具或人物？' },
          { type: 'image_url', image_url: { url: im.url } }
        ] }
      ], 200, { model: VISION_MODEL, noThink: true, tag: 'scene-bgcheck' });
      var m = String(out.text || '').match(/\{[\s\S]*\}/);
      if (!m) return true;
      var j = JSON.parse(m[0]);
      return j.object !== true;
    } catch (e) { return true; }
  }

  // 面板端：PS 原生抠图（host.jsx sceneCutout）→ 透明产品 PNG
  async function sceneCutout(outPath, srcPath) {
    var raw = await hostEval('sceneCutout(' + JSON.stringify(outPath) + ',' + JSON.stringify(srcPath || '') + ')', 180000);
    var r = parse(raw);
    if (!r || !r.ok) throw new Error('抠图失败：' + (r && r.msg ? r.msg : String(raw).slice(0, 140)));
    return r;
  }

  // 面板端：程序化接触阴影（产品轮廓涂黑 → 按主光向偏移 → 模糊），替代本地 /shadow
  async function sceneShadow(productPath, sp, outPath) {
    var im = await loadImageEl(productPath);
    if (!im) throw new Error('产品图读不出来');
    var w = im.width, h = im.height;
    var a = document.createElement('canvas'); a.width = w; a.height = h;
    var c1 = a.getContext('2d');
    c1.drawImage(im, 0, 0);
    c1.globalCompositeOperation = 'source-in';
    c1.fillStyle = '#000';
    c1.fillRect(0, 0, w, h);
    var b = document.createElement('canvas'); b.width = w; b.height = h;
    var c2 = b.getContext('2d');
    try { c2.filter = 'blur(' + Math.max(0, Number(sp.blur) || 0) + 'px)'; } catch (eF) { }
    c2.drawImage(a, Number(sp.dx) || 0, Number(sp.dy) || 0);
    var url = b.toDataURL('image/png');
    fs.writeFileSync(outPath, Buffer.from(url.split(',')[1], 'base64'));
    return url;
  }

  // 面板端：|融合图 - 合成图| 逐通道最大差 → 3x3 均值模糊 → 作为 alpha（RGB 取融合图），替代本地 /blend_diff
  async function sceneDiff(compPath, fusePath, outPath) {
    var A = await loadImageEl(compPath), B = await loadImageEl(fusePath);
    if (!A || !B) throw new Error('差分图读取失败');
    var w = A.width, h = A.height;
    var cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    var ctx = cv.getContext('2d');
    ctx.drawImage(B, 0, 0, w, h);
    var ib = ctx.getImageData(0, 0, w, h);
    var c2 = document.createElement('canvas'); c2.width = w; c2.height = h;
    var ctx2 = c2.getContext('2d');
    ctx2.drawImage(A, 0, 0, w, h);
    var ia = ctx2.getImageData(0, 0, w, h);
    var n = w * h, d = new Uint8ClampedArray(n), i, j;
    for (i = 0, j = 0; i < n; i++, j += 4) {
      var r1 = Math.abs(ib.data[j] - ia.data[j]);
      var g1 = Math.abs(ib.data[j + 1] - ia.data[j + 1]);
      var b1 = Math.abs(ib.data[j + 2] - ia.data[j + 2]);
      d[i] = Math.max(r1, g1, b1);
    }
    var bl = new Uint8ClampedArray(n), y, x, yy, xx, s, cnt;
    for (y = 0; y < h; y++) {
      for (x = 0; x < w; x++) {
        s = 0; cnt = 0;
        for (yy = Math.max(0, y - 1); yy <= Math.min(h - 1, y + 1); yy++) {
          for (xx = Math.max(0, x - 1); xx <= Math.min(w - 1, x + 1); xx++) { s += d[yy * w + xx]; cnt++; }
        }
        bl[y * w + x] = s / cnt;
      }
    }
    var out = ctx.getImageData(0, 0, w, h);
    for (i = 0, j = 3; i < n; i++, j += 4) out.data[j] = bl[i];
    ctx.putImageData(out, 0, 0);
    var url = cv.toDataURL('image/png');
    fs.writeFileSync(outPath, Buffer.from(url.split(',')[1], 'base64'));
    return url;
  }

  // 阶段 C：合成图 → U1.6 edits 统一光影 → 差分 → fuseSceneGroup 放进「产品配景」组（host.jsx）
  async function sceneFuse(dna, ctx) {
    var K = sceneKit();
    if (!K) throw new Error('scene-kit.js 没加载：关面板重开');
    var docW = state.doc.w, docH = state.doc.h;
    setStatus('正在融合：把合成图交给 U1.6 统一光影…');
    var compPath = sceneTmp('composite.jpg');
    var compUrl = await sceneComposite(ctx.bgPath, ctx.shadowPath, ctx.productPath, ctx.px, ctx.py, ctx.sp, docW, docH, compPath);
    var fusePrompt = K.buildFusePrompt(dna, { extra: String($('scScene').value || '') });
    var fres = await apiPostPath('/v1/images/edits', {
      model: MODEL, prompt: fusePrompt, n: 1,
      watermark: state.watermark, prompt_extend: false,
      self_correction: !!state.nativeFix,
      response_format: 'b64_json',
      size: legalApiSize(docW, docH),
      images: [{ image_url: compUrl }]
    });
    var fitem = fres && fres.data && fres.data[0];
    if (!fitem) throw new Error('融合图没有返回');
    var fbuf = fitem.b64_json ? Buffer.from(fitem.b64_json, 'base64') : await downloadBinary(fitem.url);
    if (!isImageBuf(fbuf)) throw new Error('融合图数据异常');
    var fusePath = sceneTmp('fuse' + imageExt(fbuf));
    fs.writeFileSync(fusePath, fbuf);
    logLine('scene fuse ' + pngDim(fbuf) + ' prompt ' + fusePrompt.length + '字');

    setStatus('正在差分光影层…');
    var diffPath = sceneTmp('diff.png');
    await sceneDiff(compPath, fusePath, diffPath);

    setStatus('正在把融合层放进配景组…');
    var raw = await hostEval('fuseSceneGroup(' + JSON.stringify(JSON.stringify({
      fusedPath: fusePath, diffPath: diffPath, showDiff: false, hideShadow: true, inset: 6, feather: 2
    })) + ')', 90000);
    var r = parse(raw);
    if (!r || !r.ok) throw new Error('融合层放置失败：' + (r && r.msg ? r.msg : String(raw).slice(0, 140)));
    logLine('scene fuse group n=' + r.n + ' masked=' + r.masked + ' ' + (r.maskErr || ''));
    return r;
  }

  async function sceneFuseRun() {
    if (state.busy) return;
    if (!state.key) { setStatus('先填 API Key', 'bad'); return; }
    if (!scene.last) { setStatus('先点「生成配景并编组」，再点「AI 光影统一融合」', 'bad'); return; }
    setBusy(true);
    try {
      if (!(await refreshInfo())) throw new Error('没有打开的文档');
      var fr = await sceneFuse(scene.last.dna, scene.last);
      $('scState').textContent = fr.n + ' 层 · ' + fr.group + (fr.masked ? ' · 产品层已加保护蒙版' : '');
      setStatus('融合完成：' + fr.fused + ' 已放进「' + fr.group + '」· ' + fr.n + ' 层' +
        (fr.masked ? '（产品层已加保护蒙版）' : ''), 'ok');
      refreshInfo();
    } catch (e) {
      logLine('scene fuse err ' + (e && e.message ? e.message : e));
      setStatus('融合失败：' + (e && e.message ? e.message : e), 'bad');
    } finally { setBusy(false); }
  }

  async function sceneRun() {
    if (state.busy) return;
    if (!state.key) { setStatus('先填 API Key', 'bad'); return; }
    setBusy(true);
    var t0 = Date.now();
    var tick = setInterval(function () {
      if (statusKind) return;
      $('status').textContent = statusBase + ' · ' + Math.round((Date.now() - t0) / 1000) + 's';
    }, 1000);
    try {
      var K = sceneKit();
      if (!K) throw new Error('scene-kit.js 没加载：关面板重开');
      if (!state.tmp) state.tmp = String(await hostEval('tempDir()', 6000));
      if (!(await refreshInfo())) throw new Error('没有打开的文档');
      var src = await sceneSourcePath();
      var dna = sceneDnaFromUI() || await analyzeShotDNA(src);
      var strength = parseInt($('scStrength').value, 10);
      if (!isFinite(strength)) strength = 55;
      strength = Math.max(0, Math.min(100, strength));
      var sp = K.shadowParams(dna.light_direction, strength);

      setStatus('正在抠图（PS 选择主体）…');
      var productPath = sceneTmp('product.png');
      var srcMode = String($('scSource').value || 'layer');
      var seg = await sceneCutout(productPath, srcMode === 'layer' ? '' : src);
      logLine('scene cutout ' + seg.width + 'x' + seg.height);

      setStatus('正在生成接触阴影…');
      var shadowPath = sceneTmp('shadow.png');
      await sceneShadow(productPath, sp, shadowPath);

      setStatus('正在生成匹配空场景（U1.6）…');
      var prompt = K.buildBackgroundPrompt(dna, { extra: String($('scScene').value || '') });
      var bbuf = null, bgBad = false;
      for (var attempt = 0; attempt < 2; attempt++) {
        var bres = await apiPost('generations', {
          model: MODEL, prompt: prompt, n: 1,
          watermark: state.watermark, prompt_extend: false,
          self_correction: !!state.nativeFix,
          response_format: 'b64_json',
          size: legalApiSize(state.doc.w, state.doc.h)
        });
        var item = bres && bres.data && bres.data[0];
        if (!item) throw new Error('背景生成没有返回图片');
        bbuf = item.b64_json ? Buffer.from(item.b64_json, 'base64') : await downloadBinary(item.url);
        if (!isImageBuf(bbuf)) throw new Error('背景图片数据异常');
        bgBad = !(await sceneBgOk(bbuf));
        if (!bgBad) break;
        logLine('scene bg has object, retry ' + (attempt + 1));
        prompt = prompt + '再强调一次：画面里不能有任何瓶子、杯子、罐子、商品或道具，只能有空的台面和背景。';
      }
      if (bgBad) throw new Error('U1.6 生成的「空场景」里出现了物体（已重试 1 次仍不合格），换个场景描述再试');
      var bgPath = sceneTmp('bg' + imageExt(bbuf));
      fs.writeFileSync(bgPath, bbuf);

      var pd = pngDim(fs.readFileSync(productPath)).split('x');
      var pw = parseInt(pd[0], 10) || seg.width, ph = parseInt(pd[1], 10) || seg.height;
      var docW = state.doc.w, docH = state.doc.h;
      var px = Math.round((docW - pw) / 2), py = Math.round((docH - ph) / 2);

      var layers = [
        { path: bgPath, name: '背景层 · AI 空场景', fit: true, x: 0, y: 0, w: docW, h: docH },
        { path: shadowPath, name: '接触阴影层 · ' + dna.light_direction,
          x: px, y: py, blend: 'multiply', opacity: sp.opacity },
        { path: productPath, name: '产品层 · 实拍原像素', x: px, y: py }
      ];
      var raw = await hostEval('buildSceneGroup(' + JSON.stringify(JSON.stringify({
        layers: layers, group: '产品配景 · ' + dna.category, hideSrc: true
      })) + ')', 90000);
      var r = parse(raw);
      if (!r || !r.ok) throw new Error('PS 编组失败：' + String(raw).slice(0, 140));
      $('scState').textContent = r.n + ' 层 · ' + r.group;
      logLine('scene ok ' + r.layers + ' bg ' + pngDim(bbuf) + ' product ' + pw + 'x' + ph + ' no-resize');
      // 阶段 C：合成 → U1.6 edits 统一光影 → fuseSceneGroup 放进「产品配景」组
      scene.last = { bgPath: bgPath, shadowPath: shadowPath, productPath: productPath, px: px, py: py, sp: sp, dna: dna };
      var fr = await sceneFuse(dna, scene.last);
      $('scFuse').disabled = false;
      $('scState').textContent = fr.n + ' 层 · ' + fr.group + (fr.masked ? ' · 产品层已加保护蒙版' : '');
      setStatus('配景完成：组「' + fr.group + '」· ' + fr.n + ' 层（AI 融合光影 + 原像素保护蒙版）· ' +
        ((Date.now() - t0) / 1000).toFixed(1) + 's', 'ok');
      refreshInfo();
    } catch (e) {
      logLine('scene err ' + (e && e.message ? e.message : e));
      setStatus('产品配景失败：' + (e && e.message ? e.message : e), 'bad');
    } finally {
      clearInterval(tick);
      setBusy(false);
    }
  }

  // ---------- 启动 ----------
  async function boot() {
    loadKey();
    renderChips();
    initStyles();
    $('pLen').textContent = '0 字';

    $('prompt').addEventListener('input', function () {
      var v = String($('prompt').value || '');
      $('pLen').textContent = v.length + ' 字';
      // 手动改过就不再冒充「这是模板原文」
      fitPrompt();
      updateOriginUI();
      if (style.applied) {
        var s = styleById(style.id);
        if (!s || (v !== s.prompt && v !== s.promptEn)) { style.applied = false; updateStyleTag(); }
      }
    });

    if (!window.__adobe_cep__) {
      setStatus('不在 Photoshop 面板里：请先按 README 安装，再从「窗口 → 扩展功能」打开', 'bad');
      setDot('bad');
      return;
    }

    // 每次面板加载都强制重新 eval host.jsx，并核对版本：
    // ExtendScript 全局会残留旧函数，若 eval 失败必须显式暴露，否则会继续跑旧提取代码报「非法参数」
    var ext = '';
    try { ext = String(window.__adobe_cep__.getSystemPath('extension')).replace(/\\/g, '/'); } catch (e) { }
    var HOST_EXPECT = '0.17.1';
    if (ext) {
      EXT = ext;
      var evRet = await hostEval('$.evalFile(File(' + JSON.stringify(ext + '/host.jsx') + '))', 20000);
      try { logLine('host eval: ' + String(evRet).slice(0, 160)); } catch (eL) { }
    }
    var probe = await hostEval('typeof getInfo', 6000);
    var hVer = await hostEval('(typeof HOST_VER !== "undefined") ? HOST_VER : "old"', 6000);
    if (probe !== 'function' || String(hVer).replace(/^ERR:/, '') !== HOST_EXPECT) {
      setStatus('host.jsx 未刷新（当前 ' + hVer + '，需要 ' + HOST_EXPECT + '）：请关闭插件面板重开，或重启 Photoshop', 'bad');
      setDot('bad');
      try { logLine('host version mismatch: ' + hVer + ' != ' + HOST_EXPECT); } catch (eL2) { }
      return;
    }
    try { logLine('host ready v' + hVer); } catch (eL3) { }

    var td = await hostEval('tempDir()', 6000);
    if (/^ERR/.test(td)) { setStatus('临时目录创建失败：' + td, 'bad'); return; }
    state.tmp = td;
    renderHistory();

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
    $('refAdd').onclick = importRefs;
    $('refAddSel').onclick = addRef;
    // v0.16.5：旧版两个入口已从面板撤下，函数保留供日后按需复用
    if ($('splitLayers')) $('splitLayers').onclick = function () { splitToLayers('pixel'); };
    if ($('splitRebuild')) $('splitRebuild').onclick = function () { splitToLayers('rebuild'); };

    // 元素提取（v0.16.0）：把私有能力暴露给 splitter-ui.js，并初始化它的 UI
    window.__SNB__ = {
      hostEval: hostEval, chatCall: chatCall, refJpeg: refJpeg, exportForSplit: exportForSplit,
      loadImageEl: loadImageEl, state: state, logLine: logLine, setStatus: setStatus,
      setBusy: setBusy, refreshInfo: refreshInfo, parse: parse
    };
    if (window.SNBSplitterUI) window.SNBSplitterUI.init();
    // 海报文案整个区块统一绑定：以后加占位符输入框不用再改这里
    var copyInputs = $('copyBlock').querySelectorAll('input');
    for (var ci = 0; ci < copyInputs.length; ci++) copyInputs[ci].addEventListener('input', applyCopy);
    $('selfFix').onchange = function () { state.selfFix = $('selfFix').checked; };
    $('nativeFix').onchange = function () { state.nativeFix = $('nativeFix').checked; };
    $('dbg').onchange = function () { state.debug = $('dbg').checked; };
    $('retryPlace').onclick = retryPlace;
    $('fixRedraw').onclick = fixRedraw;
    $('scPick').onclick = function () { $('scFile').click(); };
    $('scFile').onchange = function () {
      var f = $('scFile').files && $('scFile').files[0];
      scene.filePath = f && f.path ? String(f.path) : '';
      if (scene.filePath) {
        $('scSource').value = 'file';
        setStatus('产品图：' + pathMod.basename(scene.filePath), 'ok');
      } else if (f) setStatus('取不到本地文件路径，请改用「已导入的参考图」', 'bad');
    };
    $('scAnalyze').onclick = sceneAnalyze;
    $('scRun').onclick = sceneRun;
    $('scFuse').onclick = sceneFuseRun;
    $('originToggle').onclick = toggleOrigin;
    $('originRestore').onclick = restoreOrigin;
    $('runCancel').onclick = cancelRun;
    $('runView').onclick = viewShot;
    $('runExport').onclick = exportShot;
    $('viewer').onclick = function () { $('viewer').hidden = true; };
    $('layerOnly').onchange = function () {
      state.layerOnly = $('layerOnly').checked;
      if (state.ref) clearRef();
      refreshInfo();
      setStatus('取图范围已切换，请重新取参考图');
    };
    $('autoAlign').onchange = function () { state.autoAlign = $('autoAlign').checked; };
    $('stretch').onchange = function () { state.stretch = $('stretch').checked; };
    $('wm').onchange = function () { state.watermark = $('wm').checked; };
    $('aiExpand').onchange = function () { state.aiExpand = $('aiExpand').checked; };
    $('matchTex').onchange = function () { state.matchTex = $('matchTex').checked; };

    PRESETS.forEach(function (p) {
      var c = document.createElement('span');
      c.className = 'chip';
      c.textContent = p.label;
      c.title = p.text;
      c.onclick = function () {
        if (state.busy) return;
        var ta = $('prompt');
        ta.value = p.text;
        $('pLen').textContent = p.text.length + ' 字';
        fitPrompt();
        var i = p.text.indexOf('<'), j = p.text.indexOf('>', i);
        if (i >= 0 && j > i) { ta.focus(); ta.setSelectionRange(i, j + 1); }
      };
      $('presets').appendChild(c);
    });

    setInterval(function () { if (!state.busy) refreshInfo(); }, 5000);
    setTimeout(trimTemp, 2000);
  }

  boot();
})();