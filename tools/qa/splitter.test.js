/* 智能拆层纯逻辑单元测试：node tools/qa/splitter.test.js */
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const S = require('../../com.sensenova.ps.bridge/splitter.js');

let pass = 0;
function t(name, fn) { try { fn(); pass++; console.log('ok  ' + name); } catch (e) { console.log('FAIL ' + name + ': ' + e.message); process.exitCode = 1; } }

// ---- 解析 ----
t('parseJsonLoose: 纯 JSON', () => {
  const r = S.parseJsonLoose('{"elements":[{"id":"a"}]}');
  assert.strictEqual(r.elements[0].id, 'a');
});
t('parseJsonLoose: 代码块 + 前后说明', () => {
  const r = S.parseJsonLoose('说明文字\n```json\n{"elements":[{"id":"b"}]}\n```\n谢谢');
  assert.strictEqual(r.elements[0].id, 'b');
});
t('parseJsonLoose: 垃圾返回 null', () => {
  assert.strictEqual(S.parseJsonLoose('没有 JSON'), null);
  assert.strictEqual(S.parseJsonLoose(''), null);
});

// ---- bbox ----
t('normalizeBBox: 0-1 小数 → 0-1000', () => {
  assert.deepStrictEqual(S.normalizeBBox([0.1, 0.2, 0.3, 0.4]), [100, 200, 300, 400]);
});
t('normalizeBBox: 0-1000 原样', () => {
  assert.deepStrictEqual(S.normalizeBBox([324, 142, 663, 918]), [324, 142, 663, 918]);
});
t('normalizeBBox: xywh 兼容', () => {
  assert.deepStrictEqual(S.normalizeBBox([10, 20, 30, 40], 'xywh'), [10, 20, 40, 60]);
  assert.deepStrictEqual(S.normalizeBBox([100, 200, 300, 400], 'xywh'), [100, 200, 400, 600]);
});
t('normalizeBBox: 非法返回 null', () => {
  assert.strictEqual(S.normalizeBBox([1, 2, 3]), null);
  assert.strictEqual(S.normalizeBBox(null), null);
  assert.strictEqual(S.normalizeBBox([5, 5, 5, 5]), null);
});

// ---- polygon ----
t('normalizePolygon: 0-1 缩放 + 闭合去重', () => {
  const p = S.normalizePolygon([[0.1, 0.1], [0.9, 0.1], [0.5, 0.9], [0.1, 0.1]]);
  assert.deepStrictEqual(p, [[100, 100], [900, 100], [500, 900]]);
});
t('normalizePolygon: 少于 3 点返回 null', () => {
  assert.strictEqual(S.normalizePolygon([[1, 1], [2, 2]]), null);
});
t('validatePolygon: 合法/非法', () => {
  assert.strictEqual(S.validatePolygon([[0, 0], [100, 0], [50, 100]]).ok, true);
  assert.strictEqual(S.validatePolygon([[0, 0], [1, 0]]).ok, false);
  assert.strictEqual(S.validatePolygon([[0, 0], [100, 0], [50, 2000]]).ok, false);
  assert.strictEqual(S.validatePolygon([[0, 0], [0, 0], [0, 0]]).ok, false);
});

// ---- 元素 / 模式 ----
const sample = {
  elements: [
    { id: 'bg', name: '背景', category: 'background', bbox: [0, 0, 1000, 1000], z_index: 0 },
    { id: 'prod', name: '完整玻璃瓶', category: 'product', bbox: [324, 142, 663, 918], z_index: 5 },
    { id: 'cap', name: '瓶塞', category: 'product_component', bbox: [421, 142, 569, 205], z_index: 10, part_of: 'prod', component_mode_only: true },
    { id: 'title', name: '标题', category: 'text', bbox: [33, 30, 897, 94], z_index: 11 }
  ]
};
t('normalizeElements: id 去重 / segmentation 强制 false', () => {
  const els = S.normalizeElements({ elements: sample.elements.concat([{ id: 'title', name: '重复', category: 'text', bbox: [0, 0, 10, 10] }]) });
  assert.strictEqual(els.length, 5);
  assert.notStrictEqual(els[3].id, els[4].id);
  els.forEach(e => { assert.strictEqual(e.segmentation_available, false); assert.strictEqual(e.segmentation_format, null); });
});
t('resolveMode: default_complete 排除组件', () => {
  const els = S.normalizeElements(sample);
  const d = S.resolveMode(els, 'default_complete');
  assert.deepStrictEqual(d.map(e => e.id), ['bg', 'prod', 'title']);
  const c = S.resolveMode(els, 'component');
  assert.strictEqual(c.length, 4);
});
t('mergeOutlines: 按 id 合并，未匹配忽略', () => {
  const els = S.normalizeElements(sample);
  const n = S.mergeOutlines(els, { elements: [
    { id: 'prod', polygon_outline: [[300, 100], [700, 100], [700, 900], [300, 900]], alpha_complex: true, uncertain: false, extraction_priority: 1, polygon_note: 'x' },
    { id: 'nope', polygon_outline: [[0, 0], [1, 0], [0, 1]] }
  ] });
  assert.strictEqual(n, 1);
  assert.strictEqual(els[1].polygon_outline.length, 4);
  assert.strictEqual(els[1].alpha_complex, true);
  assert.strictEqual(els[1].extraction_priority, 1);
});

// ---- 坐标映射 ----
t('polygonToPixels: 0-1000 → 像素（1781x2353）', () => {
  const p = S.polygonToPixels([[0, 0], [500, 500], [1000, 1000]], 1781, 2353);
  assert.deepStrictEqual(p, [[0, 0], [890.5, 1176.5], [1781, 2353]]);
});
t('bboxToPixels', () => {
  const b = S.bboxToPixels([324, 142, 663, 918], 1781, 2353);
  assert.ok(Math.abs(b[0] - 577.044) < 0.01 && Math.abs(b[3] - 2160.054) < 0.01);
});

// ---- 几何 ----
t('pointInPolygon / elementAt 取最上层', () => {
  const els = S.normalizeElements(sample);
  els[1].polygon_outline = [[300, 100], [700, 100], [700, 900], [300, 900]];
  assert.strictEqual(S.pointInPolygon(els[1].polygon_outline, 500, 500), true);
  assert.strictEqual(S.pointInPolygon(els[1].polygon_outline, 100, 100), false);
  els[2].polygon_outline = [[400, 150], [600, 150], [600, 250], [400, 250]];
  assert.strictEqual(S.elementAt(els, 500, 200).id, 'cap');
});
t('nearestVertex / nearestEdge / 编辑', () => {
  const poly = [[0, 0], [100, 0], [50, 100]];
  assert.strictEqual(S.nearestVertex(poly, 2, 2, 10), 0);
  assert.strictEqual(S.nearestVertex(poly, 50, 50, 10), -1);
  const e = S.nearestEdge(poly, 50, 0);
  assert.strictEqual(e.index, 0);
  const i = S.insertPoint(poly, 0, 50, 0);
  assert.strictEqual(poly.length, 4);
  assert.strictEqual(i, 1);
  S.movePoint(poly, 1, 200, 300);
  assert.deepStrictEqual(poly[1], [200, 300]);
  assert.strictEqual(S.removePoint(poly, 1), true);
  assert.strictEqual(S.removePoint([[0, 0], [1, 0], [0, 1]], 0), false);
});

// ---- 历史 ----
t('history: undo / redo', () => {
  const h = S.createHistory(10);
  h.reset([{ id: 'a', v: 1 }]);
  h.push([{ id: 'a', v: 2 }]);
  h.push([{ id: 'a', v: 3 }]);
  assert.strictEqual(h.undo()[0].v, 2);
  assert.strictEqual(h.undo()[0].v, 1);
  assert.strictEqual(h.canUndo(), false);
  assert.strictEqual(h.redo()[0].v, 2);
  assert.strictEqual(h.redo()[0].v, 3);
});

// ---- 遮挡与提取 ----
t('occluderPolygons: 只取上层遮挡者', () => {
  const els = S.normalizeElements(sample);
  els[0].occlusion = { occluded_by: ['prod', 'cap'] };
  els[0].polygon_outline = [[0, 0], [1000, 0], [1000, 1000], [0, 1000]];
  els[1].polygon_outline = [[300, 100], [700, 100], [700, 900], [300, 900]];
  els[2].polygon_outline = [[400, 150], [600, 150], [600, 250], [400, 250]];
  const subs = S.occluderPolygons(els[0], els, 'component');
  assert.strictEqual(subs.length, 2);
  const subsDef = S.occluderPolygons(els[0], els, 'default_complete');
  assert.strictEqual(subsDef.length, 1);   // 默认模式不含组件
});
t('extractionSelection: 只选带合法轮廓的已勾选元素', () => {
  const els = S.normalizeElements(sample);
  els[1].polygon_outline = [[300, 100], [700, 100], [700, 900], [300, 900]];
  const sel = S.extractionSelection(els, 'default_complete', ['bg', 'prod', 'cap']);
  assert.deepStrictEqual(sel.map(s => s.id), ['prod']);
  assert.strictEqual(sel[0].subtract.length, 0);
});

// ---- 真实素材（上一轮 SenseNova 输出）----
t('真实素材：u15_v2_elements_phase2.json 兼容', () => {
  const fp = path.join(__dirname, '..', '..', '..', 'u15_v2_elements_phase2.json');
  if (!fs.existsSync(fp)) { console.log('  (skip: 素材不存在)'); return; }
  const raw = JSON.parse(fs.readFileSync(fp, 'utf8'));
  const els = S.normalizeElements(raw);
  assert.strictEqual(els.length, 23);
  const st = S.stats(els, 'default_complete');
  assert.strictEqual(st.modeTotal, 11);      // 完整商品 1 + 背景/装饰/文字 10
  assert.strictEqual(st.withPolygon, 11);
  const comp = S.stats(els, 'component');
  assert.strictEqual(comp.modeTotal, 23);
  const prod = els.find(e => e.id === 'product_bottle_complete_000');
  assert.ok(prod && prod.polygon_outline.length > 30);
  const sel = S.extractionSelection(els, 'default_complete', ['product_bottle_complete_000']);
  assert.strictEqual(sel.length, 1);
  const px = S.polygonToPixels(sel[0].polygon_outline, 1781, 2353);
  const xs = px.map(p => p[0]), ys = px.map(p => p[1]);
  assert.ok(Math.min(...xs) > 570 && Math.max(...xs) < 1190 && Math.min(...ys) > 330 && Math.max(...ys) < 2170);
});

console.log('\n' + pass + ' tests passed' + (process.exitCode ? ' (with failures)' : ''));
