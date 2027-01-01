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
  var ZONE_TEXT = {
    'top': '画面上部', 'top-left': '画面左上', 'top-right': '画面右上',
    'left': '画面左侧', 'right': '画面右侧', 'bottom': '画面底部',
    'bottom-left': '画面左下', 'bottom-right': '画面右下'
  };
  /* 放宽的数值解析：0 是合法值，不能被 || 默认值顶掉；空串/null/undefined/非数字才回退 */
  function toNum(v, dflt) {
    if (v === null || v === undefined) return dflt;
    if (typeof v === 'string' && !v.trim()) return dflt;
    var n = Number(v);
    return isFinite(n) ? n : dflt;
  }

  /* 空场景底图提示词（v0.17.1 重写）：U1.6 对否定句不敏感，
     所以正着写「只有台面/背景/光线」，并把 DNA 里带「瓶/产品/商品/主体」的词过滤掉，
     否则模型会照着词在空镜里画一个瓶子（实测画出过别的品牌的瓶子）。 */
  var PROD_WORDS = /(瓶身|瓶|产品|商品|主体|包装|罐|杯|水果|饮料|可乐|汽水|logo|标签)/gi;
  function scrubSceneText(v) {
    return str(v).replace(PROD_WORDS, '').replace(/[，,、；;]{2,}/g, '，')
      .replace(/^[，,、；;\s]+/, '').replace(/[，,、；;\s]+$/, '');
  }
  function buildBackgroundPrompt(dna, opts) {
    var d = validateShotDNA(dna);
    if (!d) return '';
    var o = opts || {};
    var parts = [
      '一张空镜照片（空场景底图）：画面里只有台面、背景和光线，空无一物，没有任何物品。',
      '机位：' + ANGLE_TEXT[d.camera_angle] + '。',
      '布光：' + LIGHT_TEXT[d.light_direction] + '。',
      '台面/接触面清晰可见，材质为' + (scrubSceneText(d.material) || '干净哑光材质') + '，台面平整干净。',
      '配色参考 ' + (d.dominant_colors.join(' / ') || '素净中性色') + '，整体克制。'
    ];
    var scene = scrubSceneText(d.suggested_scene);
    if (scene) parts.push('环境：' + scene + '，只有环境与台面，不摆任何道具。');
    var hint = scrubSceneText(d.negative_space_hint);
    if (hint) parts.push('留白：' + hint + '，该区域保持干净的渐变或纯色。');
    parts.push('画面中央和四周都要留出大面积干净的留白。');
    parts.push('整张图里没有任何瓶子、罐子、杯子、盒子、水果、人物，也没有任何文字、字母、数字、logo、水印或价签。');
    if (str(o.extra)) parts.push(str(o.extra).slice(0, 160) + '。');
    return parts.join('');
  }

  /* 场景融入（模块二 · 阶段 C）融合提示词：AI 只负责统一光影，
     主体中心像素由 PS 保护蒙版守住（内缩 + 羽化），所以提示词约束必须写死。 */
  var FUSE_RULES = '严格保持产品主体的外观、形状、结构、包装文字、logo、颜色、比例与在画面中的位置完全不变；' +
    '不增减任何物体，不改背景构图，不新增任何文字、字母、数字、水印、标签或道具。';
  function buildFusePrompt(dna, opts) {
    var o = opts || {};
    var d = validateShotDNA(dna);
    var parts = [
      '对这张电商产品合成图做轻量光影统一融合。' + FUSE_RULES,
      '只做四件事：让主体受光方向与场景一致；在主体底部及与台面接触处补自然接触阴影与环境遮蔽；' +
      '必要时加很淡的地面倒影；让主体边缘吃到一点环境反光。'
    ];
    if (d) {
      parts.push('主光方向：' + LIGHT_TEXT[d.light_direction] + '；场景氛围：' +
        (d.suggested_scene || d.material || '与台面一致的干净环境') + '。');
    }
    if (str(o.extra)) parts.push(str(o.extra).slice(0, 120) + '。');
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

  /* 阴影参数：服务端生成阴影 PNG 与 PS 层不透明度共用同一份定义
     强度 0 是合法值（不要阴影），不能被默认值顶掉；语义=阴影强度：
     强度越大 → 偏移越长（build_shadow 的 k）、模糊越大、PS 层不透明度越高 */
  function shadowParams(light, strength) {
    var s = Math.max(0, Math.min(100, toNum(strength, 55)));
    var dir = oneOf(light, LIGHTS, 'left');
    var dx = 0, dy = 0;
    if (dir === 'left') { dx = 14; dy = 6; }
    else if (dir === 'right') { dx = -14; dy = 6; }
    else if (dir === 'top') { dx = 0; dy = 14; }
    else if (dir === 'back') { dx = 0; dy = 20; }
    else { dx = 0; dy = 4; }
    var k = 0.6 + s / 100 * 0.6;   // 与 biref_segment.build_shadow 的 k 同式：有效偏移 = dx*k / dy*k
    return { direction: dir, dx: dx, dy: dy, k: Math.round(k * 100) / 100,
      blur: Math.round(6 + s * 0.16),
      opacity: Math.round(s * 0.8), strength: s };
  }

  return {
    ANGLES: ANGLES, LIGHTS: LIGHTS, ZONES: ZONES, SLOTS: SLOTS,
    DNA_FIELDS: DNA_FIELDS, SHOT_SYSTEM: SHOT_SYSTEM, NO_TEXT: NO_TEXT,
    hexList: hexList, oneOf: oneOf,
    validateShotDNA: validateShotDNA,
    validateStyleDNA: validateStyleDNA,
    buildBackgroundPrompt: buildBackgroundPrompt,
    buildFusePrompt: buildFusePrompt,
    slotsByIds: slotsByIds,
    buildSlotPrompt: buildSlotPrompt,
    buildSlotPrompts: buildSlotPrompts,
    shadowParams: shadowParams
  };
});
