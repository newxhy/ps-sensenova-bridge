/* panel.js 纯逻辑单元测试：node tools/qa/panel-helpers.test.js
   从 CEP 面板脚本里抽出不依赖 DOM/Node 的纯函数，在 vm 沙箱里跑。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const src = fs.readFileSync(path.join(__dirname, '../../com.sensenova.ps.bridge/panel.js'), 'utf8');
function slice(from, to) {
  const i = src.indexOf(from), j = src.indexOf(to);
  assert(i > 0 && j > i, '抽取失败: ' + from);
  return src.slice(i, j);
}
const ctx = {};
vm.createContext(ctx);
vm.runInContext(
  slice('  // 尺寸解析：PNG(IHDR)', '  // ---------- 自动对齐') + '\n' +
  slice('  // 未填的文案占位符短句自动移除', '  // 用「海报文案」输入框替换'), ctx);

let pass = 0;
function t(name, fn) { try { fn(); pass++; console.log('ok  ' + name); } catch (e) { console.log('FAIL ' + name + ': ' + e.message); process.exitCode = 1; } }

// ---- 文件头 / 后缀 ----
function pngBuf(w, h) {
  const b = Buffer.alloc(40);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.write('IHDR', 12, 'ascii'); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20);
  return b;
}
function jpegBuf(w, h) {
  const b = Buffer.alloc(64);
  b[0] = 0xff; b[1] = 0xd8; b[2] = 0xff; b[3] = 0xe0; b.writeUInt16BE(16, 4);
  b[20] = 0xff; b[21] = 0xc0; b.writeUInt16BE(17, 22); b[24] = 8;
  b.writeUInt16BE(h, 25); b.writeUInt16BE(w, 27);
  return b;
}
function webpBuf(kind, w, h) {
  const b = Buffer.alloc(48);
  b.write('RIFF', 0, 'ascii'); b.writeUInt32LE(40, 4); b.write('WEBP', 8, 'ascii');
  b.write(kind, 12, 'ascii'); b.writeUInt32LE(20, 16);
  if (kind === 'VP8X') {
    const wm = w - 1, hm = h - 1;
    b[24] = wm & 0xff; b[25] = (wm >> 8) & 0xff; b[26] = (wm >> 16) & 0xff;
    b[27] = hm & 0xff; b[28] = (hm >> 8) & 0xff; b[29] = (hm >> 16) & 0xff;
  } else if (kind === 'VP8 ') {
    b[23] = 0x9d; b[24] = 0x01; b[25] = 0x2a;
    b.writeUInt16LE(w & 0x3fff, 26); b.writeUInt16LE(h & 0x3fff, 28);
  } else if (kind === 'VP8L') {
    b[20] = 0x2f; b.writeUInt32LE((((h - 1) & 0x3fff) << 14) | ((w - 1) & 0x3fff), 21);
  }
  return b;
}
function big(buf) { return Buffer.concat([buf, Buffer.alloc(2048)]); }

t('imageMime: PNG / JPEG / WebP / 垃圾', () => {
  assert.strictEqual(ctx.imageMime(pngBuf(800, 600)), 'image/png');
  assert.strictEqual(ctx.imageMime(jpegBuf(800, 600)), 'image/jpeg');
  assert.strictEqual(ctx.imageMime(webpBuf('VP8X', 800, 600)), 'image/webp');
  assert.strictEqual(ctx.imageMime(Buffer.alloc(2048, 0x3c)), '');
});
t('imageExt: 落盘后缀随 MIME 变化', () => {
  assert.strictEqual(ctx.imageExt(pngBuf(1, 1)), '.png');
  assert.strictEqual(ctx.imageExt(jpegBuf(1, 1)), '.jpg');
  assert.strictEqual(ctx.imageExt(webpBuf('VP8X', 1, 1)), '.webp');
});
t('isImageBuf: 文件头判定，极小合法图也放行', () => {
  assert.strictEqual(ctx.isImageBuf(big(jpegBuf(2, 2))), true);
  assert.strictEqual(ctx.isImageBuf(big(webpBuf('VP8L', 2, 2))), true);
  assert.strictEqual(ctx.isImageBuf(pngBuf(2, 2)), true, '40 字节合法 PNG 头');
  assert.strictEqual(ctx.isImageBuf(Buffer.alloc(30000, 0x3c)), false, '够长的错误响应体也不过关');
  assert.strictEqual(ctx.isImageBuf(Buffer.alloc(20, 0x3c)), false);
});
t('pngDim: PNG IHDR', () => assert.strictEqual(ctx.pngDim(pngBuf(2048, 2731)), '2048x2731'));
t('pngDim: JPEG SOF0', () => assert.strictEqual(ctx.pngDim(jpegBuf(1600, 1200)), '1600x1200'));
t('pngDim: WebP VP8X / VP8 / VP8L', () => {
  assert.strictEqual(ctx.pngDim(webpBuf('VP8X', 1000, 800)), '1000x800');
  assert.strictEqual(ctx.pngDim(webpBuf('VP8 ', 1024, 768)), '1024x768');
  assert.strictEqual(ctx.pngDim(webpBuf('VP8L', 640, 480)), '640x480');
});
t('pngDim: 非图片返回 ?', () => assert.strictEqual(ctx.pngDim(Buffer.alloc(2048, 0x3c)), '?'));

// ---- critique 判定（否定句优先 + 结构化 JSON）----
t('hasFixCritique: 否定句不再误命中', () => {
  ['无', '无。', '没问题', '没有发现错字', '未发现乱码', '不存在错字',
    '无明显错误', '文字均正确，没有发现问题'].forEach(s =>
    assert.strictEqual(ctx.hasFixCritique(s), false, s));
});
t('hasFixCritique: 正向指令 / 坐标仍放行', () => {
  ['把[100,100,200,200]内的“苹裹”改为“苹果”', '右上角应为「11.11」',
    '标题需修正为双11狂欢', '把[1,2,3,4]内的“A”纠正为“B”', '这是一处错字'].forEach(s =>
    assert.strictEqual(ctx.hasFixCritique(s), true, s));
});
t('hasFixCritique: 否定 + 明确指令，以指令为准', () =>
  assert.strictEqual(ctx.hasFixCritique('没有发现乱码，但把[1,2,3,4]内的“A”改为“B”'), true));
t('parseFixCritique: has_error=false 的 JSON', () => {
  const r = ctx.parseFixCritique('```json\n{"has_error":false,"issues":[]}\n```');
  assert.strictEqual(r.hasError, false); assert.strictEqual(r.crit, '');
});
t('parseFixCritique: has_error=true 且 issues 转成纠错指令', () => {
  const r = ctx.parseFixCritique('{"has_error":true,"issues":[{"position":[10,20,30,40],"wrong":"苹裹","right":"苹果"}]}');
  assert.strictEqual(r.hasError, true);
  assert.ok(r.crit.indexOf('[10,20,30,40]') >= 0 && r.crit.indexOf('改为') >= 0);
});
t('parseFixCritique: 非 JSON 文本回退', () => {
  assert.strictEqual(ctx.parseFixCritique('没有发现错字').hasError, false);
  assert.strictEqual(ctx.parseFixCritique('右上角应为「11.11」').hasError, true);
});
t('parseFixCritique: 坏 JSON 不当成结构化结果', () => {
  assert.strictEqual(ctx.parseFixCritique('{"has_error":').hasError, false);
});

// ---- 海报未填占位符短句清理 ----
const P02 = '该促销信息图以「[主标题]」为主标题，画面比例 3:4，[配色]撞色底。\n' +
  '- 顶部横条写「[主标题]」，白字粗体；右上角小字写「[副标题]」。\n' +
  '- 中部左侧放[产品]的抠图，右侧用巨大数字写价格「[价格]」，下方一行小字「[卖点4]」。\n' +
  '- 底部三栏并排，分别写「[卖点1]」「[卖点2]」「[卖点3]」，每栏上方一个简洁图标。\n' +
  '- 左上角放日期「[日期]」，右下角放「立即抢购」小标签。';
t('stripUnfilledPlaceholders: 未填 [卖点4] 短句被移除', () => {
  const out = ctx.stripUnfilledPlaceholders(P02);
  assert.ok(out.indexOf('[卖点4]') < 0);
  assert.ok(out.indexOf('下方一行小字') < 0);
  assert.ok(out.indexOf('巨大数字写价格') >= 0, '结构行别误删');
  assert.ok(out.indexOf('[配色]') >= 0, '风格型占位符保留');
  assert.ok(out.indexOf('[产品]') >= 0, '结构行占位符保留');
});
t('stripUnfilledPlaceholders: 已填内容不受影响', () => {
  const filled = P02.split('[卖点4]').join('限时直降');
  const out = ctx.stripUnfilledPlaceholders(filled);
  assert.ok(out.indexOf('限时直降') >= 0);
  assert.ok(out.indexOf('[卖点1]') >= 0);
});
t('stripUnfilledPlaceholders: 独立短句行整行删除', () => {
  const out = ctx.stripUnfilledPlaceholders('第一行说明\n小字「[卖点4]」。\n末行说明');
  assert.strictEqual(out, '第一行说明\n末行说明');
});

console.log('\n' + pass + ' tests passed');
