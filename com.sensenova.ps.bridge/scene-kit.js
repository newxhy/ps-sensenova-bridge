/* ============================================================
   scene-kit.js —— v0.17 成套电商出图：纯逻辑模块（无 DOM / 无 CEP 依赖）
   机位光向 JSON 校验、Style DNA 校验、背景/槽位提示词组装、阴影参数
   可在 Node 下 require 做单测，也可在面板里作为 window.SNBScene 使用
   ============================================================ */
(function (root, factory) {
  if (typeof window !== 'undefined' && window) { window.SNBScene = factory(); return; }
  if (typeof module !== 'undefined' && module.exports) { module.exports = factory(); return; }
  root.SNBScene = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var ANGLES = ['eye-level', 'top-down', 'low-angle', '45-deg'];
  var LIGHTS = ['left', 'right', 'top', 'front', 'back'];
  var ZONES = ['top', 'top-left', 'top-right', 'left', 'right', 'bottom', 'bottom-left', 'bottom-right'];

  function str(v) { return String(v === null || v === undefined ? '' : v).trim(); }
  function oneOf(v, list, dflt) {
    var s = str(v).toLowerCase();
    for (var i = 0; i < list.length; i++) if (s === list[i].toLowerCase()) return list[i];
    return dflt;
  }
  function hexList(v, max) {
    if (!Array.isArray(v)) return [];
    var out = [];
    for (var i = 0; i < v.length && out.length < (max || 5); i++) {
      var s = str(v[i]).replace(/^#/, '');
      if (/^[0-9a-fA-F]{6}$/.test(s)) out.push('#' + s.toUpperCase());
    }
    return out;
  }
  function listOfWords(v, max) {
    var arr = Array.isArray(v) ? v : str(v).split(/[,，、;；]/);
    var out = [];
    for (var i = 0; i < arr.length && out.length < (max || 6); i++) {
      var s = str(arr[i]).slice(0, 40);
      if (s) out.push(s);
    }
    return out;
  }

  /* 机位/光向分析：字段级校验，不做子串猜测 */
  var SHOT_SYSTEM = [
    '你是电商摄影分析师。只看这张产品图，输出一个 JSON 对象，不要 Markdown 代码块、不要解释。',
    '字段：{"category":"品类","dominant_colors":["#RRGGBB"],"material":"材质",',
    '"camera_angle":"eye-level|top-down|low-angle|45-deg",',
    '"light_direction":"left|right|top|front|back",',
    '"suggested_scene":"适合该产品的简洁场景描述",',
    '"negative_space_hint":"哪里留白给文案"}',
    'dominant_colors 必须是 2-4 个 6 位十六进制色值；camera_angle 与 light_direction 只能取列出的枚举值。'
  ].join('\n');

  function validateShotDNA(raw) {
    var o = raw;
    if (typeof o === 'string') { try { o = JSON.parse(o); } catch (e) { return null; } }
    if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
    var colors = hexList(o.dominant_colors, 4);
    var angle = oneOf(o.camera_angle, ANGLES, '');
    var light = oneOf(o.light_direction, LIGHTS, '');
    // 关键枚举字段必须合法，否则宁可让用户手动选，也不拿错机位去生成背景
    if (!angle || !light || !str(o.category)) return null;
    return {
      category: str(o.category).slice(0, 60),
      dominant_colors: colors,
      material: str(o.material).slice(0, 60),
      camera_angle: angle,
      light_direction: light,
      suggested_scene: str(o.suggested_scene).slice(0, 160),
      negative_space_hint: str(o.negative_space_hint).slice(0, 120)
    };
  }

  /* Style DNA：成套主图的统一锚点，可编辑但必须过字段校验 */
  var DNA_FIELDS = ['primary_color', 'secondary_color', 'background_material', 'light_direction', 'mood', 'text_zone'];
  function validateStyleDNA(raw) {
    var o = raw;
    if (typeof o === 'string') { try { o = JSON.parse(o); } catch (e) { return null; } }
    if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
    var p = hexList([o.primary_color], 1)[0] || '';
    var s = hexList([o.secondary_color], 1)[0] || '';
    var light = oneOf(o.light_direction, LIGHTS, '');
    var zone = oneOf(o.text_zone, ZONES, '');
    if (!p || !s || !light || !zone || !str(o.background_material)) return null;
    return {
      primary_color: p,
      secondary_color: s,
      background_material: str(o.background_material).slice(0, 60),
      light_direction: light,
      mood: listOfWords(o.mood, 4).join('、') || str(o.mood).slice(0, 60),
      text_zone: zone,
      raw_fields: DNA_FIELDS.slice()
    };
  }

  var NO_TEXT = '画面里绝对不出现任何文字、字母、数字、logo、水印、标签与价格牌，也不要画产品主体。';
  var ANGLE_TEXT = {
    'eye-level': '与产品平视的机位（eye-level）',
    'top-down': '正俯拍机位（top-down）',
    'low-angle': '轻微仰拍机位（low-angle）',
    '45-deg': '约 45 度俯视机位'
  };
  var LIGHT_TEXT = {
    left: '主光从画面左侧入射，影子朝右',
    right: '主光从画面右侧入射，影子朝左',
    top: '主光从正上方入射，影子贴近底部',
    front: '正面柔光，影子很浅且居中',
    back: '逆光轮廓光，影子朝前延伸'
  };

  /* 空场景底图提示词：同机位、同主光向、台面清晰、中心与文案槽位留空、禁止文字 */
  function buildBackgroundPrompt(dna, opts) {
    var d = validateShotDNA(dna);
    if (!d) return '';
    var o = opts || {};
    var parts = [
      '一张用于电商主图的空场景背景照片，不含任何商品主体与模特。',
      '机位：' + ANGLE_TEXT[d.camera_angle] + '，与后续放入的产品透视一致。',
      '布光：' + LIGHT_TEXT[d.light_direction] + '，色温与产品图一致。',
      '台面/接触面清晰可见，材质为' + (d.material || '与产品调性相符的干净材质') + '，边缘有自然的接触阴影过渡。',
      '主体色参考 ' + (d.dominant_colors.join(' / ') || '产品主色') + '，整体配色克制、不抢主体。'
    ];
    if (d.suggested_scene) parts.push('场景：' + d.suggested_scene + '，只做简洁的环境暗示，不堆道具。');
    if (d.negative_space_hint) parts.push('留白：' + d.negative_space_hint + '；该区域保持干净渐变或纯色，供后期排版。');
    parts.push('画面中心留出放置产品的空位，' + (str(o.text_zone) || '上部/侧边') + '留出大面积干净的文字槽位。');
    parts.push(NO_TEXT);
    if (str(o.extra)) parts.push(str(o.extra).slice(0, 160) + '。');
    return parts.join('');
  }

  /* 5 槽位预设（全部默认「留白不出假字」） */
  var SLOTS = [
    { id: 'slot-1', name: '主视觉首图', text: '高级场景台面 + 顶部/侧边大留白主标题位', zone: 'top', keep: '主标题区' },
    { id: 'slot-2', name: '核心卖点图', text: '主体偏一侧 + 3 条卖点文字槽位', zone: 'right', keep: '卖点列表区' },
    { id: 'slot-3', name: '场景氛围图', text: '真实使用环境/空间互动（留角标位）', zone: 'bottom-left', keep: '角标区' },
    { id: 'slot-4', name: '质感特写图', text: '聚焦材质与工艺细节（留短说明位）', zone: 'bottom', keep: '短说明区' },
    { id: 'slot-5', name: '极简白底参数图', text: '干净浅底/纯白底 + 规格/价格标签位', zone: 'bottom-right', keep: '规格价格区' }
  ];
  function slotsByIds(ids) {
    if (!Array.isArray(ids) || !ids.length) return SLOTS.slice();
    var out = [];
    for (var i = 0; i < SLOTS.length; i++) if (ids.indexOf(SLOTS[i].id) >= 0) out.push(SLOTS[i]);
    return out;
  }
  function buildSlotPrompt(slot, dna, product) {
    if (!slot || !slot.id) return '';
    var d = validateStyleDNA(dna);
    if (!d) return '';
    var p = str(product).slice(0, 80) || '该商品';
    return [
      '电商主图套系第 ' + slot.id + ' 张（' + slot.name + '）：' + slot.text + '。',
      '产品「' + p + '」保持真实外观、包装文字与材质不变。',
      '风格锚点：主色 ' + d.primary_color + '、辅色 ' + d.secondary_color +
        '，背景材质' + d.background_material + '，' + LIGHT_TEXT[d.light_direction] +
        '，氛围' + (d.mood || '干净高级') + '。',
      slot.keep + '（' + slot.zone + '）留白待后期用 Photoshop 文字层排版。',
      NO_TEXT
    ].join('');
  }
  function buildSlotPrompts(dna, ids, product) {
    if (!validateStyleDNA(dna)) return [];
    var out = [];
    var list = slotsByIds(ids);
    for (var i = 0; i < list.length; i++) {
      var prompt = buildSlotPrompt(list[i], dna, product);
      if (!prompt) continue;
      out.push({ id: list[i].id, name: list[i].name, zone: list[i].zone, prompt: prompt });
    }
    return out;
  }

  /* 阴影参数：服务端生成阴影 PNG 与 PS 层不透明度共用同一份定义 */
  function shadowParams(light, strength) {
    var s = Math.max(0, Math.min(100, Number(strength) || 55));
    var dir = oneOf(light, LIGHTS, 'left');
    var dx = 0, dy = 0;
    if (dir === 'left') { dx = 14; dy = 6; }
    else if (dir === 'right') { dx = -14; dy = 6; }
    else if (dir === 'top') { dx = 0; dy = 14; }
    else if (dir === 'back') { dx = 0; dy = 20; }
    else { dx = 0; dy = 4; }
    return { direction: dir, dx: dx, dy: dy, blur: Math.round(6 + s * 0.16),
      opacity: Math.round(s * 0.8), strength: s };
  }

  return {
    ANGLES: ANGLES, LIGHTS: LIGHTS, ZONES: ZONES, SLOTS: SLOTS,
    DNA_FIELDS: DNA_FIELDS, SHOT_SYSTEM: SHOT_SYSTEM, NO_TEXT: NO_TEXT,
    hexList: hexList, oneOf: oneOf,
    validateShotDNA: validateShotDNA,
    validateStyleDNA: validateStyleDNA,
    buildBackgroundPrompt: buildBackgroundPrompt,
    slotsByIds: slotsByIds,
    buildSlotPrompt: buildSlotPrompt,
    buildSlotPrompts: buildSlotPrompts,
    shadowParams: shadowParams
  };
});
