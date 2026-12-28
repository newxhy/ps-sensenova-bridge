/* ============================================================
   splitter.js —— 智能图像拆层：纯逻辑模块（无 DOM / 无 CEP 依赖）
   阶段 A/B：JSON 解析与兼容、坐标映射、模式过滤、多边形编辑辅助
   可在 Node 下 require 做单元测试，也可在面板里作为 window.SNBSplitter 使用
   ============================================================ */
(function (root, factory) {
  // CEP 面板开了 --enable-nodejs，页面里也有 module/exports；优先挂到 window，避免误走 CommonJS 分支
  if (typeof window !== 'undefined' && window) { window.SNBSplitter = factory(); return; }
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SNBSplitter = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var NL = String.fromCharCode(10);

  // ---------- 提示词 ----------
  var PLAN_SYSTEM = [
    '你是电商海报视觉分析师。看这张海报，列出画面中所有可独立提取的视觉元素。',
    '只输出一个 JSON 对象，不要解释、不要 Markdown 代码块。格式：',
    '{"elements":[{"id":"唯一英文ID_序号","name":"中文名称","category":"product|decoration|background|text|character|product_component","bbox":[x1,y1,x2,y2],"z_index":数字,"occlusion":{"occludes":[ID...],"occluded_by":[ID...]},"segmentation_available":false,"segmentation_format":null}]}',
    '坐标规则：bbox 使用 0-1000 归一化坐标，[x1,y1,x2,y2] 为左上角到右下角。',
    '规则：',
    '1. 商品主体必须单独识别，不得把商品包装、Logo、标签与背景混为一体。',
    '2. 商品默认保持完整（瓶身+瓶塞+麻绳+蜡封+标签+瓶内液体算一个整体）；只有当它明显由多个可独立使用的部件组成、且值得单独编辑时，才拆出 product_component 子件，子件必须带 "part_of":"完整商品ID" 和 "component_mode_only":true。',
    '3. 画面没有人物就不要输出 character。',
    '4. 每个元素 id 唯一；z_index 越大越靠前（背景为 0）。',
    '5. 文字区域按内容命名；背景/装饰也各列一项。',
    '6. segmentation_available 恒为 false，segmentation_format 恒为 null——这里只做识别，不产生像素级 Mask。',
    '7. 输出 5-18 个元素，按从底到顶排序。'
  ].join(NL);

  var OUTLINE_SYSTEM = [
    '你是电商海报的轮廓规划师。给你一张海报和它的元素清单，为每个元素补充多边形轮廓。',
    '只输出一个 JSON 对象，不要解释、不要 Markdown 代码块。格式：',
    '{"elements":[{"id":"与清单一致的ID","polygon_outline":[[x,y],[x,y],...],"alpha_complex":false,"uncertain":false,"extraction_priority":3,"polygon_note":"轮廓说明"}]}',
    '规则：',
    '1. polygon_outline 使用 0-1000 归一化坐标，[x,y] 为顶点，按顺序连线成闭合多边形（首尾自动闭合）。',
    '2. 轮廓必须贴合物体真实外形：曲线、树枝、叶片、瓶身要增加顶点（一般 12-60 个点）；禁止直接用 4 个点的矩形代替物体轮廓。',
    '3. polygon_outline 只是轮廓规划，不是像素级 Mask；不要声称能输出 Mask。',
    '4. 玻璃、透明液体、半透明边缘、水彩晕染等对象 alpha_complex 设为 true。',
    '5. 边界看不清、被遮挡、拿不准时 uncertain 设为 true，并在 polygon_note 写明原因，不得虚构精确轮廓。',
    '6. 被其他元素遮挡的部分不要画进"可见像素"：polygon_outline 只描述该元素自身轮廓；被遮挡的区域由系统按遮挡关系另行处理。',
    '7. extraction_priority：1 最高（商品、文字），5 最低（背景）。',
    '8. 每个元素都必须给出 polygon_outline；实在无法判断时给近似轮廓并把 uncertain 设为 true。'
  ].join(NL);

  // ---------- 基础 ----------
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function num(v) { var n = Number(v); return isFinite(n) ? n : NaN; }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function round1(v) { return Math.round(v * 10) / 10; }

  // 宽松 JSON：去代码块围栏、取第一个 { 或 [ 到对应结尾
  function parseJsonLoose(text) {
    var t = String(text == null ? '' : text).trim();
    if (!t) return null;
    t = t.replace(/^```[a-zA-Z]*\s*/, '').replace(/```\s*$/, '');
    var tries = [];
    var i0 = t.indexOf('{'), i1 = t.indexOf('[');
    var start = -1;
    if (i0 >= 0 && (i1 < 0 || i0 < i1)) start = i0; else if (i1 >= 0) start = i1;
    if (start < 0) return null;
    var open = t.charAt(start), close = open === '{' ? '}' : ']';
    var end = t.lastIndexOf(close);
    if (end <= start) return null;
    tries.push(t.slice(start, end + 1));
    // 退一步：有些模型会在 JSON 前后加说明，逐个尝试匹配的闭合位置
    var depth = 0, inStr = false, esc = false;
    for (var i = start; i < t.length; i++) {
      var c = t.charAt(i);
      if (inStr) {
        if (esc) { esc = false; continue; }
        if (c === '\\') { esc = true; continue; }
        if (c === '"') inStr = false;
        continue;
      }
      if (c === '"') { inStr = true; continue; }
      if (c === open) depth++;
      else if (c === close) {
        depth--;
        if (depth === 0) { tries.push(t.slice(start, i + 1)); break; }
      }
    }
    for (var k = 0; k < tries.length; k++) {
      try { return JSON.parse(tries[k]); } catch (e) { /* next */ }
    }
    return null;
  }

  // bbox：[x1,y1,x2,y2]（默认）或 [x,y,w,h]（hint='xywh'），0-1 或 0-1000 均可
  function normalizeBBox(b, hint) {
    if (!b || b.length !== 4) return null;
    var a = [num(b[0]), num(b[1]), num(b[2]), num(b[3])];
    if (isNaN(a[0]) || isNaN(a[1]) || isNaN(a[2]) || isNaN(a[3])) return null;
    var mx = Math.max(Math.abs(a[0]), Math.abs(a[1]), Math.abs(a[2]), Math.abs(a[3]));
    if (mx <= 1.5) { for (var i = 0; i < 4; i++) a[i] = a[i] * 1000; }
    var x1 = a[0], y1 = a[1], x2, y2;
    if (hint === 'xywh' || (a[2] < a[0] && a[3] < a[1])) { x2 = a[0] + a[2]; y2 = a[1] + a[3]; }
    else { x2 = a[2]; y2 = a[3]; }
    x1 = clamp(x1, 0, 1000); y1 = clamp(y1, 0, 1000);
    x2 = clamp(x2, 0, 1000); y2 = clamp(y2, 0, 1000);
    if (x2 < x1) { var t = x1; x1 = x2; x2 = t; }
    if (y2 < y1) { var t2 = y1; y1 = y2; y2 = t2; }
    if (x2 - x1 < 1 || y2 - y1 < 1) return null;
    return [round1(x1), round1(y1), round1(x2), round1(y2)];
  }

  function normalizePolygon(poly) {
    if (!poly || !poly.length) return null;
    var pts = [], mx = 0;
    for (var i = 0; i < poly.length; i++) {
      var p = poly[i];
      if (!p) continue;
      var x = Array.isArray(p) ? num(p[0]) : num(p.x);
      var y = Array.isArray(p) ? num(p[1]) : num(p.y);
      if (isNaN(x) || isNaN(y)) continue;
      if (Math.abs(x) > mx) mx = Math.abs(x);
      if (Math.abs(y) > mx) mx = Math.abs(y);
      pts.push([x, y]);
    }
    if (mx <= 1.5) { for (var s = 0; s < pts.length; s++) { pts[s][0] *= 1000; pts[s][1] *= 1000; } }
    for (var c = 0; c < pts.length; c++) {
      pts[c] = [round1(clamp(pts[c][0], 0, 1000)), round1(clamp(pts[c][1], 0, 1000))];
    }
    if (pts.length > 2) {
      var f = pts[0], l = pts[pts.length - 1];
      if (f[0] === l[0] && f[1] === l[1]) pts.pop();
    }
    // 去掉连续重复点
    var out = [];
    for (var k = 0; k < pts.length; k++) {
      var q = pts[k], prev = out.length ? out[out.length - 1] : null;
      if (prev && prev[0] === q[0] && prev[1] === q[1]) continue;
      out.push(q);
    }
    return out.length >= 3 ? out : null;
  }

  function bboxFromPolygon(poly) {
    if (!poly || !poly.length) return null;
    var x1 = 1e9, y1 = 1e9, x2 = -1e9, y2 = -1e9;
    for (var i = 0; i < poly.length; i++) {
      var p = poly[i];
      if (p[0] < x1) x1 = p[0]; if (p[0] > x2) x2 = p[0];
      if (p[1] < y1) y1 = p[1]; if (p[1] > y2) y2 = p[1];
    }
    return [round1(x1), round1(y1), round1(x2), round1(y2)];
  }

  function polygonArea(poly) {
    var a = 0;
    for (var i = 0, n = poly.length; i < n; i++) {
      var p = poly[i], q = poly[(i + 1) % n];
      a += p[0] * q[1] - q[0] * p[1];
    }
    return Math.abs(a) / 2;
  }

  function validatePolygon(poly) {
    if (!poly || poly.length < 3) return { ok: false, reason: '顶点少于 3 个' };
    for (var i = 0; i < poly.length; i++) {
      if (!isNum(poly[i][0]) || !isNum(poly[i][1])) return { ok: false, reason: '存在非数字顶点' };
      if (poly[i][0] < 0 || poly[i][0] > 1000 || poly[i][1] < 0 || poly[i][1] > 1000) return { ok: false, reason: '顶点超出 0-1000 范围' };
    }
    if (polygonArea(poly) < 1) return { ok: false, reason: '多边形面积过小' };
    return { ok: true, reason: '' };
  }

  function toStrList(v) {
    if (!v) return [];
    if (typeof v === 'string') return v ? [v] : [];
    var out = [];
    for (var i = 0; i < v.length; i++) if (v[i] != null && String(v[i])) out.push(String(v[i]));
    return out;
  }

  function normalizeOcclusion(o) {
    if (!o || typeof o !== 'object') return { occludes: [], occluded_by: [] };
    return { occludes: toStrList(o.occludes), occluded_by: toStrList(o.occluded_by) };
  }

  function normalizeElement(it, idx, used) {
    if (!it || typeof it !== 'object') return null;
    var id = String(it.id == null ? '' : it.id).trim();
    if (!id) id = 'element_' + (idx + 1);
    var base = id, k = 2;
    while (used[id]) { id = base + '_' + k; k++; }
    used[id] = true;
    var hint = it.bbox ? 'xyxy' : (it.box ? 'xywh' : 'xyxy');
    var bbox = normalizeBBox(it.bbox || it.box || it.bounds, hint);
    var poly = normalizePolygon(it.polygon_outline || it.polygon || it.outline);
    if (!bbox && poly) bbox = bboxFromPolygon(poly);
    if (!bbox) return null;
    var z = num(it.z_index); if (isNaN(z)) z = idx;
    var prio = num(it.extraction_priority); if (isNaN(prio)) prio = 3;
    return {
      id: id,
      name: String(it.name == null ? id : it.name).slice(0, 60),
      category: String(it.category || 'object').toLowerCase().slice(0, 30),
      bbox: bbox,
      z_index: z,
      occlusion: normalizeOcclusion(it.occlusion),
      segmentation_available: false,
      segmentation_format: null,
      polygon_outline: poly,
      alpha_complex: !!it.alpha_complex,
      uncertain: !!it.uncertain,
      extraction_priority: clamp(Math.round(prio), 1, 5),
      polygon_note: String(it.polygon_note || '').slice(0, 200),
      part_of: it.part_of ? String(it.part_of) : null,
      component_mode_only: !!it.component_mode_only
    };
  }

  // 阶段 1：解析视觉分析结果（对象 {elements:[...]} 或数组）
  function normalizeElements(raw) {
    var arr = raw;
    if (!Array.isArray(arr)) {
      if (arr && Array.isArray(arr.elements)) arr = arr.elements;
      else if (arr && Array.isArray(arr.items)) arr = arr.items;
      else return [];
    }
    var out = [], used = {};
    for (var i = 0; i < arr.length; i++) {
      var e = normalizeElement(arr[i], i, used);
      if (e) out.push(e);
    }
    return out;
  }

  // 阶段 2：解析轮廓规划结果（按 id 合并进 elements）
  function normalizeOutlineItems(raw) {
    var arr = raw;
    if (!Array.isArray(arr)) {
      if (arr && Array.isArray(arr.elements)) arr = arr.elements;
      else if (arr && Array.isArray(arr.items)) arr = arr.items;
      else return [];
    }
    var out = [];
    for (var i = 0; i < arr.length; i++) {
      var it = arr[i];
      if (!it || typeof it !== 'object') continue;
      var id = String(it.id == null ? '' : it.id).trim();
      if (!id) continue;
      out.push({
        id: id,
        polygon_outline: normalizePolygon(it.polygon_outline || it.polygon || it.outline),
        alpha_complex: !!it.alpha_complex,
        uncertain: !!it.uncertain,
        extraction_priority: (function () { var p = num(it.extraction_priority); return isNaN(p) ? null : clamp(Math.round(p), 1, 5); })(),
        polygon_note: String(it.polygon_note || '').slice(0, 200)
      });
    }
    return out;
  }

  function mergeOutlines(elements, raw) {
    var items = normalizeOutlineItems(raw);
    var byId = {};
    for (var i = 0; i < elements.length; i++) byId[elements[i].id.toLowerCase()] = elements[i];
    var merged = 0;
    for (var j = 0; j < items.length; j++) {
      var it = items[j], e = byId[it.id.toLowerCase()];
      if (!e) continue;
      if (it.polygon_outline) { e.polygon_outline = it.polygon_outline; merged++; }
      e.alpha_complex = it.alpha_complex;
      e.uncertain = it.uncertain;
      if (it.extraction_priority != null) e.extraction_priority = it.extraction_priority;
      e.polygon_note = it.polygon_note;
    }
    return merged;
  }

  // ---------- 模式过滤 ----------
  function isComponentElement(e) {
    if (!e) return false;
    if (e.component_mode_only || e.part_of) return true;
    if (e.category === 'product_component') return true;
    return false;
  }

  function resolveMode(elements, mode) {
    if (mode === 'component') return elements.slice();
    var out = [];
    for (var i = 0; i < elements.length; i++) if (!isComponentElement(elements[i])) out.push(elements[i]);
    return out;
  }

  // 被上层元素遮挡的区域：用遮挡者自己的轮廓做减去，不把 occluded_region 当物体轮廓
  function occluderPolygons(element, elements, mode) {
    var list = resolveMode(elements, mode);
    var ids = (element.occlusion && element.occlusion.occluded_by) || [];
    var out = [];
    for (var i = 0; i < ids.length; i++) {
      for (var j = 0; j < list.length; j++) {
        var o = list[j];
        if (o.id !== ids[i]) continue;
        if (o.polygon_outline && o.z_index > element.z_index) out.push(o.polygon_outline);
        break;
      }
    }
    return out;
  }

  function extractionSelection(elements, mode, selectedIds) {
    var list = resolveMode(elements, mode);
    var sel = {};
    for (var s = 0; s < (selectedIds || []).length; s++) sel[selectedIds[s]] = true;
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var e = list[i];
      if (!sel[e.id]) continue;
      if (!e.polygon_outline) continue;
      if (!validatePolygon(e.polygon_outline).ok) continue;
      out.push({
        id: e.id,
        name: e.name,
        category: e.category,
        polygon_outline: e.polygon_outline,
        alpha_complex: !!e.alpha_complex,
        uncertain: !!e.uncertain,
        subtract: occluderPolygons(e, elements, mode)
      });
    }
    out.sort(function (a, b) {
      var pa = 3, pb = 3;
      for (var i = 0; i < list.length; i++) { if (list[i].id === a.id) pa = list[i].extraction_priority; if (list[i].id === b.id) pb = list[i].extraction_priority; }
      return pa - pb;
    });
    return out;
  }

  // ---------- 坐标映射 ----------
  function polygonToPixels(poly, width, height) {
    var out = [];
    for (var i = 0; i < poly.length; i++) out.push([poly[i][0] / 1000 * width, poly[i][1] / 1000 * height]);
    return out;
  }

  function bboxToPixels(bbox, width, height) {
    return [bbox[0] / 1000 * width, bbox[1] / 1000 * height, bbox[2] / 1000 * width, bbox[3] / 1000 * height];
  }

  // ---------- 几何 / 命中 ----------
  function pointInPolygon(poly, x, y) {
    var inside = false;
    for (var i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      var xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1];
      var inter = ((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / ((yj - yi) || 1e-9) + xi);
      if (inter) inside = !inside;
    }
    return inside;
  }

  function elementAt(list, x, y) {
    var sorted = list.slice().sort(function (a, b) { return b.z_index - a.z_index; });
    for (var i = 0; i < sorted.length; i++) {
      var e = sorted[i];
      if (e.polygon_outline) {
        if (pointInPolygon(e.polygon_outline, x, y)) return e;
      } else if (x >= e.bbox[0] && x <= e.bbox[2] && y >= e.bbox[1] && y <= e.bbox[3]) return e;
    }
    return null;
  }

  function dist2(ax, ay, bx, by) { var dx = ax - bx, dy = ay - by; return dx * dx + dy * dy; }

  function nearestVertex(poly, x, y, tol) {
    var best = -1, bd = tol * tol;
    for (var i = 0; i < poly.length; i++) {
      var d = dist2(poly[i][0], poly[i][1], x, y);
      if (d <= bd) { bd = d; best = i; }
    }
    return best;
  }

  function nearestEdge(poly, x, y) {
    var best = null;
    for (var i = 0; i < poly.length; i++) {
      var a = poly[i], b = poly[(i + 1) % poly.length];
      var dx = b[0] - a[0], dy = b[1] - a[1];
      var len2 = dx * dx + dy * dy;
      var t = len2 ? ((x - a[0]) * dx + (y - a[1]) * dy) / len2 : 0;
      t = clamp(t, 0, 1);
      var px = a[0] + t * dx, py = a[1] + t * dy;
      var d = dist2(px, py, x, y);
      if (!best || d < best.dist) best = { index: i, t: t, px: px, py: py, dist: Math.sqrt(d) };
    }
    return best;
  }

  function movePoint(poly, i, x, y) {
    if (i < 0 || i >= poly.length) return poly;
    poly[i] = [round1(clamp(x, 0, 1000)), round1(clamp(y, 0, 1000))];
    return poly;
  }

  function insertPoint(poly, i, x, y) {
    var p = [round1(clamp(x, 0, 1000)), round1(clamp(y, 0, 1000))];
    poly.splice(i + 1, 0, p);
    return i + 1;
  }

  function removePoint(poly, i) {
    if (poly.length <= 3) return false;
    poly.splice(i, 1);
    return true;
  }

  // ---------- 撤销/重做 ----------
  function createHistory(limit) {
    limit = limit || 60;
    var past = [], future = [], current = null;
    return {
      reset: function (snap) { past = []; future = []; current = clone(snap); },
      push: function (snap) { if (current !== null) past.push(current); if (past.length > limit) past.shift(); current = clone(snap); future = []; },
      undo: function () { if (!past.length) return null; future.push(current); current = past.pop(); return clone(current); },
      redo: function () { if (!future.length) return null; past.push(current); current = future.pop(); return clone(current); },
      canUndo: function () { return past.length > 0; },
      canRedo: function () { return future.length > 0; },
      size: function () { return past.length; }
    };
  }

  // ---------- 颜色 ----------
  var PALETTE = ['#e6194b', '#3cb44b', '#4363d8', '#f58231', '#911eb4', '#008080', '#f032e6', '#9a6324', '#800000', '#000075', '#808000', '#469990'];
  function colorFor(i) { return PALETTE[((i % PALETTE.length) + PALETTE.length) % PALETTE.length]; }

  // ---------- 校验输出 ----------
  function stats(elements, mode) {
    var list = resolveMode(elements, mode), poly = 0, unc = 0, alpha = 0;
    for (var i = 0; i < list.length; i++) {
      if (list[i].polygon_outline) poly++;
      if (list[i].uncertain) unc++;
      if (list[i].alpha_complex) alpha++;
    }
    return { total: elements.length, modeTotal: list.length, withPolygon: poly, uncertain: unc, alphaComplex: alpha };
  }

  return {
    NL: NL,
    PLAN_SYSTEM: PLAN_SYSTEM,
    OUTLINE_SYSTEM: OUTLINE_SYSTEM,
    parseJsonLoose: parseJsonLoose,
    normalizeBBox: normalizeBBox,
    normalizePolygon: normalizePolygon,
    bboxFromPolygon: bboxFromPolygon,
    polygonArea: polygonArea,
    validatePolygon: validatePolygon,
    normalizeOcclusion: normalizeOcclusion,
    normalizeElements: normalizeElements,
    normalizeOutlineItems: normalizeOutlineItems,
    mergeOutlines: mergeOutlines,
    isComponentElement: isComponentElement,
    resolveMode: resolveMode,
    occluderPolygons: occluderPolygons,
    extractionSelection: extractionSelection,
    polygonToPixels: polygonToPixels,
    bboxToPixels: bboxToPixels,
    pointInPolygon: pointInPolygon,
    elementAt: elementAt,
    nearestVertex: nearestVertex,
    nearestEdge: nearestEdge,
    movePoint: movePoint,
    insertPoint: insertPoint,
    removePoint: removePoint,
    createHistory: createHistory,
    colorFor: colorFor,
    stats: stats
  };
});
