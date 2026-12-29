/* v0.17 scene-kit 单元测试：node tools/qa/scene-kit.test.js */
const assert = require('assert');
const K = require('../../com.sensenova.ps.bridge/scene-kit.js');

let pass = 0;
function t(name, fn) { try { fn(); pass++; console.log('ok  ' + name); } catch (e) { console.log('FAIL ' + name + ': ' + e.message); process.exitCode = 1; } }

const SHOT = {
  category: '玻璃奶瓶', dominant_colors: ['#FF3366', 'ffcc00', 'bad'], material: '高硼硅玻璃',
  camera_angle: 'eye-level', light_direction: 'left',
  suggested_scene: '浅灰水泥台面与柔和晨光', negative_space_hint: '上方三分之一留白'
};
const DNA = {
  primary_color: '#FF3366', secondary_color: 'ffcc00', background_material: '浅灰水泥',
  light_direction: 'left', mood: ['干净', '高级', '柔和'], text_zone: 'top'
};

// ---- 机位光向 JSON 字段级校验 ----
t('validateShotDNA: 合法对象归一化', () => {
  const d = K.validateShotDNA(SHOT);
  assert.strictEqual(d.category, '玻璃奶瓶');
  assert.deepStrictEqual(d.dominant_colors, ['#FF3366', '#FFCC00']);
  assert.strictEqual(d.camera_angle, 'eye-level');
  assert.strictEqual(d.light_direction, 'left');
});
t('validateShotDNA: 接受 JSON 字符串', () =>
  assert.strictEqual(K.validateShotDNA(JSON.stringify(SHOT)).material, '高硼硅玻璃'));
t('validateShotDNA: 枚举非法 / 缺品类一律拒绝', () => {
  assert.strictEqual(K.validateShotDNA(Object.assign({}, SHOT, { camera_angle: '随便' })), null);
  assert.strictEqual(K.validateShotDNA(Object.assign({}, SHOT, { light_direction: '斜上方' })), null);
  assert.strictEqual(K.validateShotDNA(Object.assign({}, SHOT, { category: '' })), null);
  assert.strictEqual(K.validateShotDNA('不是 JSON'), null);
  assert.strictEqual(K.validateShotDNA([]), null);
});

// ---- Style DNA 校验 ----
t('validateStyleDNA: 合法锚点', () => {
  const d = K.validateStyleDNA(DNA);
  assert.strictEqual(d.primary_color, '#FF3366');
  assert.strictEqual(d.secondary_color, '#FFCC00');
  assert.strictEqual(d.mood, '干净、高级、柔和');
  assert.strictEqual(d.text_zone, 'top');
});
t('validateStyleDNA: 色值/光向/文字区/材质缺一不可', () => {
  assert.strictEqual(K.validateStyleDNA(Object.assign({}, DNA, { primary_color: 'red' })), null);
  assert.strictEqual(K.validateStyleDNA(Object.assign({}, DNA, { light_direction: '斜的' })), null);
  assert.strictEqual(K.validateStyleDNA(Object.assign({}, DNA, { text_zone: '中间' })), null);
  assert.strictEqual(K.validateStyleDNA(Object.assign({}, DNA, { background_material: '' })), null);
  assert.strictEqual(K.validateStyleDNA({}), null);
});

// ---- 背景 / 槽位提示词组装 ----
t('buildBackgroundPrompt: 同机位同光向 + 留白 + 禁字', () => {
  const p = K.buildBackgroundPrompt(SHOT, { extra: '浅灰水泥台面', text_zone: 'top' });
  assert.ok(p.indexOf('平视') >= 0 && p.indexOf('左侧入射') >= 0);
  assert.ok(p.indexOf('上方三分之一留白') >= 0);
  assert.ok(p.indexOf('不出现任何文字') >= 0 && p.indexOf('不画产品主体') >= 0 || p.indexOf('也不要画产品主体') >= 0);
  assert.ok(p.indexOf('浅灰水泥台面') >= 0);
});
t('buildBackgroundPrompt: 非法 DNA 不出提示词', () =>
  assert.strictEqual(K.buildBackgroundPrompt({ category: 'x' }), ''));
t('slotsByIds: 默认 5 槽位 / 勾选过滤', () => {
  assert.strictEqual(K.slotsByIds(null).length, 5);
  assert.deepStrictEqual(K.slotsByIds(['slot-2', 'slot-5']).map(s => s.id), ['slot-2', 'slot-5']);
});
t('buildSlotPrompts: 每张都带锚点、留白位与禁字', () => {
  const list = K.buildSlotPrompts(DNA, null, '宽口径玻璃奶瓶');
  assert.strictEqual(list.length, 5);
  list.forEach(s => {
    assert.ok(s.prompt.indexOf('#FF3366') >= 0 && s.prompt.indexOf('浅灰水泥') >= 0, s.id);
    assert.ok(s.prompt.indexOf('宽口径玻璃奶瓶') >= 0, s.id);
    assert.ok(s.prompt.indexOf('留白待后期') >= 0, s.id);
    assert.ok(s.prompt.indexOf('不出现任何文字') >= 0, s.id);
    assert.ok(s.zone && s.name, s.id);
  });
  assert.strictEqual(K.buildSlotPrompts({ bad: 1 }, null, 'x').length, 0);
});

// ---- 阴影参数 ----
t('shadowParams: 主光向决定偏移方向', () => {
  assert.ok(K.shadowParams('left', 55).dx > 0);
  assert.ok(K.shadowParams('right', 55).dx < 0);
  assert.strictEqual(K.shadowParams('top', 55).dx, 0);
  assert.ok(K.shadowParams('top', 55).dy > K.shadowParams('front', 55).dy);
});
t('shadowParams: 强度边界与单调', () => {
  const a = K.shadowParams('left', 0), b = K.shadowParams('left', 100);
  assert.ok(b.opacity > a.opacity && b.blur > a.blur);
  assert.strictEqual(K.shadowParams('left', 999).strength, 100);
  assert.strictEqual(K.shadowParams('不在枚举里', 50).direction, 'left');
});

console.log('\n' + pass + ' tests passed');
