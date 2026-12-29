/* 元素提取纯逻辑单元测试：node tools/qa/splitter.test.js */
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

// ---- v0.16.4 统一计划 + 遮挡图预检 + 像素蒙版选择 ----
t('validateOcclusionGraph: 合法图 / 未知引用 / 循环 / 背景置顶', () => {
  const ok = S.normalizeElements([
    { id: 'bg', category: 'background', bbox: [0, 0, 1000, 1000], z_index: 0, occlusion: { occludes: [], occluded_by: ['prod'] } },
    { id: 'prod', category: 'product', bbox: [300, 100, 700, 900], z_index: 10, occlusion: { occludes: ['bg'], occluded_by: [] } }
  ]);
  assert.deepStrictEqual(S.validateOcclusionGraph(ok), []);

  const bad1 = S.normalizeElements([
    { id: 'prod', category: 'product', bbox: [300, 100, 700, 900], z_index: 10, occlusion: { occludes: ['ghost'], occluded_by: [] } }
  ]);
  assert.ok(S.validateOcclusionGraph(bad1).some(e => e.indexOf('不存在的元素') >= 0));

  const bad2 = S.normalizeElements([
    { id: 'a', category: 'product', bbox: [100, 100, 300, 300], z_index: 10, occlusion: { occludes: ['b'], occluded_by: ['b'] } },
    { id: 'b', category: 'product', bbox: [100, 100, 300, 300], z_index: 20, occlusion: { occludes: ['a'], occluded_by: ['a'] } }
  ]);
  assert.ok(S.validateOcclusionGraph(bad2).some(e => e.indexOf('循环引用') >= 0));

  const bad3 = S.normalizeElements([
    { id: 'bg', category: 'background', bbox: [0, 0, 1000, 1000], z_index: 0, occlusion: { occludes: ['prod'], occluded_by: [] } },
    { id: 'prod', category: 'product', bbox: [300, 100, 700, 900], z_index: 10, occlusion: { occludes: [], occluded_by: ['bg'] } }
  ]);
  assert.ok(S.validateOcclusionGraph(bad3).some(e => e.indexOf('背景') >= 0));
});

t('pixelSelection: 不依赖多边形，输出 bbox/production/text_content 与遮挡框', () => {
  const els = S.normalizeElements([
    { id: 'bg', category: 'background', bbox: [0, 0, 1000, 1000], z_index: 0 },
    { id: 'prod', category: 'product', bbox: [300, 100, 700, 900], z_index: 10,
      production: 'preserve', extraction_priority: 1, occlusion: { occludes: ['bg'], occluded_by: ['txt'] } },
    { id: 'txt', category: 'text', bbox: [720, 200, 950, 300], z_index: 20,
      production: 'ocr_text', text_content: '新年特价', extraction_priority: 2, occlusion: { occludes: ['prod'], occluded_by: [] } }
  ]);
  const sel = S.pixelSelection(els, 'default_complete', ['prod', 'txt']);
  assert.deepStrictEqual(sel.map(s => s.id), ['prod', 'txt']);
  assert.deepStrictEqual(sel[0].bbox, [300, 100, 700, 900]);
  assert.strictEqual(sel[0].production, 'preserve');
  assert.deepStrictEqual(sel[0].subtract, [[720, 200, 950, 300]]);
  assert.strictEqual(sel[1].production, 'ocr_text');
  assert.strictEqual(sel[1].text_content, '新年特价');
});

t('PLAN_SYSTEM_V2: 只出定位不出多边形', () => {
  assert.ok(S.PLAN_SYSTEM_V2.indexOf('production') >= 0);
  assert.ok(S.PLAN_SYSTEM_V2.indexOf('bbox') >= 0);
  assert.strictEqual(S.PLAN_SYSTEM_V2.indexOf('polygon_outline'), -1);
});

t('活字字段与 pixelExtractable: 透传样式/颜色并排除背景', () => {
  const els = S.normalizeElements([
    { id: 'bg', category: 'background', bbox: [0, 0, 1000, 1000], production: 'rebuild_bg', z_index: 0 },
    { id: 'txt', category: 'text', bbox: [100, 100, 500, 140], production: 'ocr_text',
      text_content: 'POP THE MOMENT', text_style: 'bold', text_color: '#FF8800', z_index: 10 }
  ]);
  assert.strictEqual(S.pixelExtractable(els[0]), false);
  assert.strictEqual(S.pixelExtractable(els[0], true), true); // 保留原图档：背景也单独成层
  assert.strictEqual(S.pixelExtractable(els[1]), false);                 // 未开启小字活字：文字不拆
  assert.strictEqual(S.pixelExtractable(els[1], false, true), true);     // 开启且是小印刷体：打成活字
  assert.strictEqual(S.pixelExtractable(els[1], false, false), false);   // 显式关闭：并入背景
  assert.strictEqual(S.pixelExtractable(els[0], true, false), true);     // 非文字背景不受影响
  const sel = S.pixelSelection(els, 'default_complete', ['bg', 'txt']);
  assert.strictEqual(sel.length, 2); // 背景过滤由 pixelExtractable 在 extractPixel 中负责
  assert.strictEqual(sel[1].text_style, 'bold');
  assert.strictEqual(sel[1].text_color, '#FF8800');
});

t('isSmallPrint: 只放行小印刷体，硬拦手写/艺术大字', () => {
  const small = S.normalizeElements([
    { id: 'cap', category: 'text', bbox: [80, 80, 300, 115], production: 'ocr_text',
      text_content: 'SWEET COMFORT', text_kind: 'print' }
  ])[0];
  const art = S.normalizeElements([
    { id: 'title', category: 'text', bbox: [100, 300, 900, 600], production: 'ocr_text',
      text_content: '海盐芭乐冰茶', text_kind: 'display' }
  ])[0];
  assert.strictEqual(small.text_kind, 'print');
  assert.strictEqual(S.isSmallPrint(small), true);
  assert.strictEqual(S.isSmallPrint(art), false);
  assert.strictEqual(S.pixelExtractable(art, false, true), false); // display 永不拆
  // 无 text_kind 时按 bbox 面积兜底：整幅大字不算小印刷体
  assert.strictEqual(S.isSmallPrint({ category: 'text', bbox: [0, 0, 1000, 1000],
    production: 'ocr_text', text_content: '大字' }), false);
});

t('isDisplayText: 背景巨型字硬闸，print 标签也不能越闸', () => {
  // 真实百事海报：POP 单行字高 5.3% 画面高，VLM 误标 print 也必须拦住
  const pop = S.normalizeElements([
    { id: 'pop', category: 'text', bbox: [53, 790, 232, 843], production: 'ocr_text',
      text_content: 'POP', text_kind: 'print' }
  ])[0];
  const moment = S.normalizeElements([
    { id: 'moment', category: 'decoration', bbox: [53, 850, 548, 900],
      production: 'preserve', text_kind: 'display' }
  ])[0];
  const sweet = S.normalizeElements([
    { id: 'sweet', category: 'text', bbox: [45, 480, 135, 570], production: 'ocr_text',
      text_content: 'SWEET\nCOMFORT\nFOR\nALONE TIME', text_kind: 'print' }
  ])[0];
  assert.strictEqual(S.isDisplayText(pop), true);
  assert.strictEqual(S.isSmallPrint(pop), false);
  assert.strictEqual(S.pixelExtractable(pop, false, true), false);
  assert.strictEqual(S.isDisplayText(moment), true);
  assert.strictEqual(S.pixelExtractable(moment, false, true), false);
  assert.strictEqual(S.isDisplayText(sweet), false); // 4 行小字按行拆开后字高仅 2.25%
  assert.strictEqual(S.isSmallPrint(sweet), true);
});

t('PLAN_SYSTEM_V2: 含活字字段与 PS AI 兜底标记规则', () => {
  assert.ok(S.PLAN_SYSTEM_V2.indexOf('text_content') >= 0);
  assert.ok(S.PLAN_SYSTEM_V2.indexOf('text_style') >= 0);
  assert.ok(S.PLAN_SYSTEM_V2.indexOf('text_color') >= 0);
  assert.ok(S.PLAN_SYSTEM_V2.indexOf('uncertain') >= 0);
  assert.ok(S.PLAN_SYSTEM_V2.indexOf('text_kind') >= 0);
  assert.ok(S.PLAN_SYSTEM_V2.indexOf('小号规整印刷体') >= 0);
});

console.log('\n' + pass + ' tests passed' + (process.exitCode ? ' (with failures)' : ''));
