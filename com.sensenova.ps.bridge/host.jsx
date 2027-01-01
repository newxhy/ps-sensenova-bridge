#target photoshop
/* ============================================================
   日日新 · 生图回填 —— Photoshop host script
   所有函数返回字符串（JSON 或状态码），供面板 evalScript 调用
   ============================================================ */

var HOST_VER = '0.17.0';

function _jstr(s) {
    return '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"')
        .replace(/\r/g, '').replace(/\n/g, '\\n') + '"';
}

function _json(o) {
    var parts = [];
    for (var k in o) {
        if (!o.hasOwnProperty(k)) continue;
        var v = o[k];
        if (v === null || v === undefined) parts.push(_jstr(k) + ':null');
        else if (typeof v === 'object') parts.push(_jstr(k) + ':' + _json(v));
        else if (typeof v === 'number') parts.push(_jstr(k) + ':' + v);
        else if (typeof v === 'boolean') parts.push(_jstr(k) + ':' + (v ? 'true' : 'false'));
        else parts.push(_jstr(k) + ':' + _jstr(v));
    }
    return '{' + parts.join(',') + '}';
}

function _wrap(fn) {
    var oldDlg = app.displayDialogs;
    var oldUnits = app.preferences.rulerUnits;
    app.displayDialogs = DialogModes.NO;
    app.preferences.rulerUnits = Units.PIXELS;
    try {
        return fn();
    } catch (e) {
        return 'ERR:' + e.message;
    } finally {
        app.displayDialogs = oldDlg;
        app.preferences.rulerUnits = oldUnits;
    }
}

function _hasSel(d) {
    try { var b = d.selection.bounds; return b && b.length === 4; } catch (e) { return false; }
}

function _selRect(d) {
    var b = d.selection.bounds;
    var x = Math.round(b[0].as('px'));
    var y = Math.round(b[1].as('px'));
    var r = Math.round(b[2].as('px'));
    var bt = Math.round(b[3].as('px'));
    return { x: x, y: y, w: r - x, h: bt - y };
}

function _docSize(d) {
    return { w: Math.round(d.width.as('px')), h: Math.round(d.height.as('px')) };
}

function _bd(layer) {
    try {
        var b = layer.bounds;
        return [b[0].as('px'), b[1].as('px'), b[2].as('px'), b[3].as('px')];
    } catch (e) { return null; }
}

// 按 id 找图层在文档中的索引路径（复制文档后目录结构一样，按路径能找回同一层）
function _findLayerPath(container, id) {
    for (var i = 0; i < container.layers.length; i++) {
        var L = container.layers[i];
        if (L.id === id) return [i];
        if (L.typename === 'LayerSet') {
            var sub = _findLayerPath(L, id);
            if (sub) return [i].concat(sub);
        }
    }
    return null;
}

function _layerAtPath(container, path) {
    var cur = container;
    for (var i = 0; i < path.length; i++) {
        if (!cur.layers || path[i] >= cur.layers.length) return null;
        cur = cur.layers[path[i]];
    }
    return cur;
}

// 只保留 path 这一支可见：祖先组可见、同级兄弟隐藏；目标若是组则保留组内原可见性
function _showOnlyLayerPath(container, path, depth) {
    for (var i = 0; i < container.layers.length; i++) {
        var L = container.layers[i];
        if (i === path[depth]) {
            L.visible = true;
            if (depth + 1 < path.length && L.typename === 'LayerSet') {
                _showOnlyLayerPath(L, path, depth + 1);
            }
        } else {
            L.visible = false;
        }
    }
}

function _findLayerById(container, id) {
    for (var i = 0; i < container.layers.length; i++) {
        var L = container.layers[i];
        if (L.id === id) return L;
        if (L.typename === 'LayerSet') {
            var hit = _findLayerById(L, id);
            if (hit) return hit;
        }
    }
    return null;
}

// 活动层若是隐藏层，PS 在删层/合并时会把 visible 改回 true；先切到可见层
function _pickVisibleActive(d) {
    var ls = d.layers;
    for (var i = 0; i < ls.length; i++) {
        if (ls[i].visible) { try { d.activeLayer = ls[i]; } catch (e) { } return; }
    }
}

// ---------- 临时目录 ----------
// 采用宿主临时目录下的固定子目录，交给面板清理，不往工程目录写东西
function tempDir() {
    try {
        var f = new Folder(Folder.temp.fsName + '/SenseNovaBridge');
        if (!f.exists) f.create();
        return f.fsName;
    } catch (e) { return 'ERR:' + e.message; }
}

// ---------- 文档信息 ----------
function getInfo() {
    return _wrap(function () {
        if (app.documents.length === 0) return _json({ doc: false });
        var d = app.activeDocument;
        var s = _docSize(d);
        var sel = null;
        if (_hasSel(d)) {
            var r = _selRect(d);
            if (r.w > 0 && r.h > 0) sel = r;
        }
        var al = d.activeLayer;
        var ab = _bd(al);
        var box = null;
        if (ab) {
            var bx0 = Math.max(0, Math.round(ab[0]));
            var by0 = Math.max(0, Math.round(ab[1]));
            var bx1 = Math.min(s.w, Math.round(ab[2]));
            var by1 = Math.min(s.h, Math.round(ab[3]));
            if (bx1 > bx0 && by1 > by0) box = { x: bx0, y: by0, w: bx1 - bx0, h: by1 - by0 };
        }
        return _json({
            doc: true,
            name: String(d.name),
            docId: d.id,
            w: s.w,
            h: s.h,
            sel: sel,
            mode: String(d.mode),
            layerId: al.id,
            layerName: String(al.name),
            layerKind: String(al.typename),
            layerVisible: al.visible,
            layerBox: box
        });
    });
}

// ---------- 参考图导出 ----------
// mode: 'selection' | 'document'
// maxSide: 长边上限（0 = 原尺寸）。传 2048 可显著减小上传体积，出图 4K 也不受影响
// layerOnly=true：只导出当前图层（当前层是组就导出该组），不拍“可见合成截图”。
// 没有选区时裁到当前图层的实际边界；有选区时只裁这个选区的当前层像素。
function exportRef(mode, outPath, maxSide, layerOnly) {
    return _wrap(function () {
        if (app.documents.length === 0) return 'NO_DOC';
        var src = app.activeDocument;
        var rect = null;
        var path = null;
        var srcLayerId = 0;

        if (mode === 'selection') {
            if (!_hasSel(src)) return 'NO_SEL';
            rect = _selRect(src);
            if (!(rect.w > 1 && rect.h > 1)) return 'NO_SEL';
        }

        if (layerOnly) {
            var al = src.activeLayer;
            srcLayerId = al.id;
            path = _findLayerPath(src, srcLayerId);
            if (!path) return 'ERR:找不到当前图层';
            if (!rect) {
                var ab = _bd(al);
                if (!ab) return 'ERR:当前图层没有像素边界';
                var dsz = _docSize(src);
                var lx = Math.max(0, Math.round(ab[0]));
                var ly = Math.max(0, Math.round(ab[1]));
                var rx = Math.min(dsz.w, Math.round(ab[2]));
                var ry = Math.min(dsz.h, Math.round(ab[3]));
                if (rx - lx < 1 || ry - ly < 1) return 'ERR:当前图层是空的';
                rect = { x: lx, y: ly, w: rx - lx, h: ry - ly };
            }
        }

        var dup = src.duplicate();
        try {
            // 副本会继承原选区，不取消的话 crop 会被旧选区夹住
            try { dup.selection.deselect(); } catch (eD) { }
            if (rect) dup.crop([rect.x, rect.y, rect.x + rect.w, rect.y + rect.h]);
            if (dup.mode !== DocumentMode.RGB) dup.changeMode(ChangeMode.RGB);

            // 只在副本里隐藏兄弟图层；原文档的可见性完全不动
            if (layerOnly && path) _showOnlyLayerPath(dup, path, 0);

            // 合并可见：保留透明通道，比拼合更适合做参考图
            var hasVisible = false;
            for (var i = 0; i < dup.layers.length; i++) {
                if (dup.layers[i].visible) { hasVisible = true; break; }
            }
            if (dup.layers.length > 1) {
                if (hasVisible) {
                    _pickVisibleActive(dup);
                    try { dup.mergeVisibleLayers(); } catch (e1) { try { dup.flatten(); } catch (e2) { } }
                } else {
                    try { dup.flatten(); } catch (e3) { }
                }
            }

            var cap = (typeof maxSide === 'number' && maxSide > 0) ? maxSide : 0;
            var ds = _docSize(dup);
            var longSide = ds.w > ds.h ? ds.w : ds.h;
            if (cap && longSide > cap) {
                var pct = (cap / longSide) * 100;
                try { dup.resizeImage(UnitValue(pct, '%'), UnitValue(pct, '%'), null, ResampleMethod.BICUBIC); } catch (e4) { }
            }

            var f = new File(outPath);
            try { f.parent.create(); } catch (e5) { }
            var opt = new PNGSaveOptions();
            opt.interlaced = false;
            dup.saveAs(f, opt, true);

            var out = _docSize(dup);
            dup.close(SaveOptions.DONOTSAVECHANGES);
            return _json({
                ok: true,
                path: String(f.fsName),
                w: out.w,
                h: out.h,
                x: rect ? rect.x : 0,
                y: rect ? rect.y : 0,
                rw: rect ? rect.w : out.w,
                rh: rect ? rect.h : out.h,
                layerId: srcLayerId,
                layerOnly: !!layerOnly
            });
        } catch (e) {
            try { dup.close(SaveOptions.DONOTSAVECHANGES); } catch (e6) { }
            return 'ERR:' + e.message;
        }
    });
}

// ---------- 生成图回填 ----------
// 以智能对象贴入，再按回填区缩放/位移；stretch=true 拉伸铺满，false 等比放大后居中裁切
// feather > 0 时，按边缘内缩并羽化建蒙版，消除与底图之间的矩形接缝
function _maskFromSelection() {
    var d = new ActionDescriptor();
    // 标准「从选区建立图层蒙版」描述符：
    // Nw=Chnl + At→当前图层的蒙版通道 + Usng=UsrM/RvlS(显示选区)
    d.putClass(charIDToTypeID('Nw  '), charIDToTypeID('Chnl'));
    var r = new ActionReference();
    r.putEnumerated(charIDToTypeID('Chnl'), charIDToTypeID('Chnl'), charIDToTypeID('Msk '));
    d.putReference(charIDToTypeID('At  '), r);
    d.putEnumerated(charIDToTypeID('Usng'), charIDToTypeID('UsrM'), charIDToTypeID('RvlS'));
    executeAction(charIDToTypeID('Mk  '), d, DialogModes.NO);
}

function placeImage(path, x, y, w, h, stretch, feather, matchTexture, aboveLayerId) {
    return _wrap(function () {
        if (app.documents.length === 0) return 'NO_DOC';
        var target = app.activeDocument;
        var f = new File(path);
        if (!f.exists) return 'NO_FILE';

        var previousLayer = null;
        try { previousLayer = target.activeLayer; } catch (ePrev) { }
        var inserted = null;
        var changedSelection = false;

        try {
            var srcDoc = app.open(f);
            var layer = null;
            try {
                layer = srcDoc.activeLayer.duplicate(target, ElementPlacement.PLACEATBEGINNING);
                inserted = layer;
            } finally {
                try { srcDoc.close(SaveOptions.DONOTSAVECHANGES); } catch (e3) { }
            }
            if (!layer) throw new Error('没有可贴入的图层');

            app.activeDocument = target;
            target.activeLayer = layer;
            try { layer.isBackgroundLayer = false; } catch (e4) { }

            // 先转智能对象再缩放：非破坏，可反复改。转不了就直接回滚，不把普通图层假装成回填成功
            var so = layer;
            try {
                executeAction(stringIDToTypeID('newPlacedLayer'), undefined, DialogModes.NO);
                so = target.activeLayer;
                inserted = so;
            } catch (e5) {
                throw new Error('转智能对象失败：' + e5.message);
            }

            var b0 = _bd(so) || _bd(layer);
            if (!b0) throw new Error('不能读取生成图边界');
            var lw = b0[2] - b0[0];
            var lh = b0[3] - b0[1];
            if (!(lw > 0 && lh > 0)) throw new Error('生成图边界无效');

            var sx = w / lw;
            var sy = h / lh;
            var kx = stretch ? sx : Math.max(sx, sy);
            var ky = stretch ? sy : Math.max(sx, sy);

            if (Math.abs(kx - 1) > 0.0005 || Math.abs(ky - 1) > 0.0005) {
                try {
                    so.resize(kx * 100, ky * 100, AnchorPosition.TOPLEFT);
                } catch (e6) {
                    throw new Error('回填缩放失败：' + e6.message);
                }
            }

            var nb = _bd(so) || [b0[0], b0[1], b0[0] + lw * kx, b0[1] + lh * ky];
            var nw = nb[2] - nb[0];
            var nh = nb[3] - nb[1];
            var tx = stretch ? x : (x + (w - nw) / 2);
            var ty = stretch ? y : (y + (h - nh) / 2);
            try {
                so.translate(tx - nb[0], ty - nb[1]);
            } catch (e7) {
                throw new Error('回填定位失败：' + e7.message);
            }

            var t = new Date();
            function p2(n) { return (n < 10 ? '0' : '') + n; }
            so.name = 'AI回填 ' + p2(t.getHours()) + ':' + p2(t.getMinutes()) + ':' + p2(t.getSeconds());

            // 质感匹配：模型出图没有镜头柔化和噪点，和实拍底图放一起会显得过锐。
            // 0.5px 高斯模糊 + 1.5% 单色噪点，落到智能对象上会变成可随时关掉的智能滤镜。
            var textured = false;
            if (matchTexture) {
                try {
                    so.applyGaussianBlur(UnitValue(0.5, 'px'));
                    textured = true;
                } catch (eB) { }
                try {
                    so.applyAddNoise(1.5, NoiseDistribution.GAUSSIAN, true);
                } catch (eN) { }
            }

            // 边缘羽化：选区从边缘内缩 feather 像素再羽化，建蒙版，接缝就化了
            var fpx = (typeof feather === 'number' && feather > 0) ? feather : 0;
            var masked = false;
            var maskError = '';
            if (fpx > 0) {
                try {
                    var fb = _bd(so) || nb;
                    var ds = _docSize(target);
                    var L = Math.max(0, fb[0]), T = Math.max(0, fb[1]);
                    var R = Math.min(ds.w, fb[2]), B = Math.min(ds.h, fb[3]);
                    if (R - L > 8 && B - T > 8) {
                        var fpx2 = Math.min(fpx, Math.floor(Math.min(R - L, B - T) / 6));
                        if (fpx2 >= 1) {
                            // 直接把选区内缩 f 像素，再羽化。
                            // PS 2022 对贴着画布边的「整幅选区」做 contract 不缩小
                            // （bounds 仍是整幅），这样建出来的蒙版全是白的，等于没羽化。
                            changedSelection = true;
                            target.selection.select([[L + fpx2, T + fpx2], [R - fpx2, T + fpx2], [R - fpx2, B - fpx2], [L + fpx2, B - fpx2]]);
                            target.selection.feather(UnitValue(fpx2, 'px'));
                            _maskFromSelection();
                            masked = true;
                        }
                    }
                } catch (eM) {
                    // 不要静默吞掉：面板会把错误显示出来，排查时也看得到
                    maskError = String(eM && eM.message ? eM.message : eM);
                }
                try { target.selection.deselect(); } catch (eD) { }
            }

            // 图层回填：留在源图层所在组里、紧贴源图层上方；只动这一层，不覆盖上面的文字/瓶等层
            var resultName = String(so.name);
            if (aboveLayerId) {
                var anchorLayer = _findLayerById(target, aboveLayerId);
                if (!anchorLayer) throw new Error('源图层已不存在，已取消回填');
                try {
                    so.move(anchorLayer, ElementPlacement.PLACEBEFORE);
                    try { target.activeLayer = so; } catch (eA) { }
                } catch (eMove) {
                    throw new Error('插入源图层上方失败：' + eMove.message);
                }
            }

            return _json({
                ok: true,
                layer: resultName,
                w: Math.round(nw),
                h: Math.round(nh),
                masked: masked,
                textured: textured,
                maskError: maskError
            });
        } catch (e) {
            // 本次操作新插入的层是我们唯一的写入点：失败时移除它、恢复活动层，别留半成品
            if (changedSelection) {
                try { target.selection.deselect(); } catch (eD) { }
            }
            if (inserted) {
                try { inserted.remove(); } catch (eR) { }
            }
            try { if (previousLayer) target.activeLayer = previousLayer; } catch (eA2) { }
            return 'ERR:' + String(e && e.message ? e.message : e);
        }
    });
}

/* 按规划框建立真正的 Photoshop 文字图层，并校准字号/位置贴合目标矩形 */
function makeSplitTextLayer(doc, it) {
    var tl = doc.artLayers.add();
    tl.kind = LayerKind.TEXT;
    tl.name = String(it.name || '文字');
    var ti = tl.textItem;
    // JSON 解析后可能是真实换行符 \n（PS 会渲染成 □），也可能是字面 \n，统一转 PS 的 \r
    ti.contents = String(it.text || '')
        .replace(/\\r\\n/g, '\r').replace(/\\n/g, '\r').replace(/\\r/g, '\r')
        .replace(/\r\n/g, '\r').replace(/\n/g, '\r').replace(/\|/g, '\r')
        .replace(/\r{2,}/g, '\r');
    var st = String(it.style || '').toLowerCase();
    var fonts = (st.indexOf('italic') >= 0)
        ? ['Arial-BoldItalicMT', 'Arial-ItalicMT', 'AdobeHeitiStd-Regular']
        : ((st.indexOf('bold') >= 0)
            ? ['Arial-BoldMT', 'MicrosoftYaHei-Bold', 'AdobeHeitiStd-Regular']
            : ['ArialMT', 'MicrosoftYaHei', 'AdobeHeitiStd-Regular']);
    for (var fi = 0; fi < fonts.length; fi++) {
        try { ti.font = fonts[fi]; break; } catch (eF) { }
    }
    try {
        var hex = String(it.color || '#FFFFFF').replace(/#/g, '');
        if (hex.length === 3) hex = hex.charAt(0) + hex.charAt(0) + hex.charAt(1) + hex.charAt(1) + hex.charAt(2) + hex.charAt(2);
        if (hex.length === 6) {
            var col = new SolidColor();
            col.rgb.red = parseInt(hex.substr(0, 2), 16);
            col.rgb.green = parseInt(hex.substr(2, 2), 16);
            col.rgb.blue = parseInt(hex.substr(4, 2), 16);
            ti.color = col;
        }
    } catch (eC) { }
    function pxOf(v) { return (v && v.as) ? v.as('px') : Number(v); }
    ti.size = UnitValue(Math.max(6, it.h * 0.8), 'px');
    ti.position = [it.x, it.y + it.h * 0.8];
    for (var pass = 0; pass < 3; pass++) {
        var b = tl.bounds;
        var cw = pxOf(b[2]) - pxOf(b[0]);
        var chh = pxOf(b[3]) - pxOf(b[1]);
        if (cw < 1 || chh < 1) break;
        var s = Math.min(it.w / cw, it.h / chh);
        if (s < 0.05 || s > 20) break;
        ti.size = UnitValue(Math.max(4, pxOf(ti.size) * s), 'px');
        var b2 = tl.bounds;
        var p0 = pxOf(ti.position[0]), p1 = pxOf(ti.position[1]);
        ti.position = [p0 + (it.x - pxOf(b2[0])), p1 + (it.y + it.h - pxOf(b2[3]))];
    }
    return tl;
}

/* ===== splitAdapter：Photoshop 原生 AI 主体分割（PHXS 23.5.0 实测）=====
   实测可用：autoCutout、Object Selection(set+rectangle+deepSelect+objectSelectionMode:0)
   实测不可用：selectSubject、refineSelectionEdge（清空选区）、make mask
   两个必须补偿的坑：
   1) Object Selection 的 box 只是提示框，选区会溢出，须与规划 box 求交；
   2) paste() 会把内容居中放置，须按源选区 bounds 左上角 translate 补偿。 */
function psAISelPixels(doc) {
    var b;
    try { b = doc.selection.bounds; } catch (e) { return 0; }
    var W = doc.width.as('px'), H = doc.height.as('px');
    var ch = doc.channels.add();
    var px = 0;
    try { doc.selection.store(ch); px = ch.histogram[255]; } catch (e2) { }
    try { ch.remove(); } catch (e3) { }
    return px;
}

function psAIIntersectBox(doc, box, padPct) {
    var W = doc.width.as('px'), H = doc.height.as('px');
    var pad = padPct * Math.max(box[2], box[3]);
    var x0 = Math.max(0, box[0] - pad), y0 = Math.max(0, box[1] - pad);
    var x1 = Math.min(W, box[0] + box[2] + pad), y1 = Math.min(H, box[1] + box[3] + pad);
    if (x1 - x0 < 2 || y1 - y0 < 2) return;
    doc.selection.select([[x0, y0], [x1, y0], [x1, y1], [x0, y1]], SelectionType.INTERSECT, 0, false);
}

function psAITrySelect(doc, mode, box) {
    try { doc.selection.deselect(); } catch (e) { }
    var W = doc.width.as('px'), H = doc.height.as('px');
    if (mode === 'objectSelection') {
        var d = new ActionDescriptor();
        var r = new ActionReference();
        r.putProperty(stringIDToTypeID('channel'), stringIDToTypeID('selection'));
        d.putReference(stringIDToTypeID('null'), r);
        var s = new ActionDescriptor();
        var pad = 0.03 * Math.max(box[2], box[3]);
        s.putUnitDouble(stringIDToTypeID('top'), stringIDToTypeID('pixelsUnit'), Math.max(0, box[1] - pad));
        s.putUnitDouble(stringIDToTypeID('left'), stringIDToTypeID('pixelsUnit'), Math.max(0, box[0] - pad));
        s.putUnitDouble(stringIDToTypeID('bottom'), stringIDToTypeID('pixelsUnit'), Math.min(H, box[1] + box[3] + pad));
        s.putUnitDouble(stringIDToTypeID('right'), stringIDToTypeID('pixelsUnit'), Math.min(W, box[0] + box[2] + pad));
        d.putObject(stringIDToTypeID('to'), stringIDToTypeID('rectangle'), s);
        d.putBoolean(stringIDToTypeID('deepSelect'), true);
        d.putInteger(stringIDToTypeID('objectSelectionMode'), 0);
        d.putBoolean(stringIDToTypeID('magicLassoAutoEnhance'), true);
        d.putBoolean(stringIDToTypeID('smartSubtract'), true);
        executeAction(stringIDToTypeID('set'), d, DialogModes.NO);
    } else {
        executeAction(stringIDToTypeID('autoCutout'), undefined, DialogModes.NO);
    }
    var total = W * H;
    var before = psAISelPixels(doc);
    if (before < 32 || before > total * 0.96) return 0;
    psAIIntersectBox(doc, box, 0.015);
    var after = psAISelPixels(doc);
    if (after < 32 || after > total * 0.96) return 0;
    // autoCutout 是整图「主体」分割：只有当它确实落在本元素的 bbox 里（覆盖 bbox 一定比例）才算数，
    // 否则（例如图标/次要商品，主体其实是别的东西）直接判失败，交给 box 提示的 objectSelection
    if (mode === 'autoCutout') {
        var need = Math.max(32, 0.12 * box[2] * box[3]);
        if (after < need) return 0;
    }
    return after;
}

function psAIExtract(doc, srcLayer, it, idx) {
    var box = it.box, mode = null, px = 0;
    var order = ['autoCutout', 'objectSelection'];
    for (var m = 0; m < order.length; m++) {
        try {
            px = psAITrySelect(doc, order[m], box);
            if (px >= 32) { mode = order[m]; break; }
        } catch (eM) { }
    }
    if (!mode) return { ok: false, err: 'PS AI 无有效选区' };
    var sb = doc.selection.bounds;
    var sx = sb[0].as('px'), sy = sb[1].as('px');
    doc.activeLayer = srcLayer;
    doc.selection.copy();
    var W = doc.width.as('px'), H = doc.height.as('px');
    var out = app.documents.add(W, H, doc.resolution, 'PS_AI_Extract_' + idx, NewDocumentMode.RGB, DocumentFill.TRANSPARENT);
    try {
        app.activeDocument = out;
        out.paste();
        var pl = out.activeLayer;
        var pb = pl.bounds;
        var dx = sx - pb[0].as('px'), dy = sy - pb[1].as('px');
        if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) pl.translate(UnitValue(dx, 'px'), UnitValue(dy, 'px'));
        var fp = new File(Folder.temp + '/SenseNovaBridge/psai_' + Date.now() + '_' + idx + '.png');
        out.saveAs(fp, new PNGSaveOptions(), true, Extension.LOWERCASE);
        return { ok: true, mode: mode, path: fp.fsName, px: px };
    } finally {
        try { out.close(SaveOptions.DONOTSAVECHANGES); } catch (eC) { }
        try { app.activeDocument = doc; } catch (eA) { }
        try { doc.selection.deselect(); } catch (eD) { }
    }
}

/* 把面板生成的透明 PNG 逐层放回文档，按名字归组、缩放到目标矩形。
   itemsJson: '[{"path":"...","x":0,"y":0,"w":100,"h":100,"name":"标题"}]'
   textLayer:true 的项改为直接建立可编辑文字图层；
   psMask:true 的项优先走 PS 原生 AI 分割，失败自动回退原 PNG。 */
function placeSplitLayers(itemsJson) {
    return _wrap(function () {
        if (!app.documents.length) return '{"ok":0,"msg":"没有打开的文档"}';
        var doc = app.activeDocument;
        var payload = null;
        try { payload = eval('(' + itemsJson + ')'); } catch (e0) { payload = null; }
        var items = payload && payload.items ? payload.items : payload;
        if (!items || !items.length) return '{"ok":0,"msg":"没有可放置的图层"}';
        var hideSrc = !!(payload && payload.hideSrc);

        var srcLayer = doc.activeLayer;
        var made = [], i, it, f, d, l, b, cw, chh, b2;
        var aiLog = [], warns = [];
        // 先跑 splitAdapter：PS 原生 AI 分割，失败保留原 PNG 由洪水填充兜底
        for (i = 0; i < items.length && i < 12; i++) {
            it = items[i];
            if (!it.psMask || it.textLayer || !it.box) continue;
            try {
                var aiRes = psAIExtract(doc, srcLayer, it, i);
                if (aiRes.ok) {
                    it.path = aiRes.path;
                    it.psAligned = true;   // 已是文档坐标全画布对齐，主循环不得再缩放/平移
                    aiLog.push(it.name + ':' + aiRes.mode);
                } else {
                    warns.push(it.name + ' 回退洪水填充（' + aiRes.err + '）');
                }
            } catch (eAI) {
                warns.push(it.name + ' PS AI 失败回退（' + eAI.message + '）');
            }
        }
        for (i = 0; i < items.length && i < 12; i++) {
            it = items[i];
            if (it.textLayer) {
                try { made.push(makeSplitTextLayer(doc, it)); }
                catch (eT) { warns.push('文字层「' + it.name + '」创建失败: ' + eT.message); }
                continue;
            }
            f = new File(it.path);
            if (!f.exists) continue;
            d = app.open(f);
            l = d.activeLayer.duplicate(doc);
            d.close(SaveOptions.DONOTSAVECHANGES);
            doc.activeLayer = l;
            l.name = String(it.name || ('层 ' + (i + 1)));
            if (it.psAligned) { made.push(l); continue; }
            b = l.bounds;
            cw = b[2].as('px') - b[0].as('px');
            chh = b[3].as('px') - b[1].as('px');
            if (cw > 1 && chh > 1) {
                l.resize(it.w / cw * 100, it.h / chh * 100, AnchorPosition.TOPLEFT);
                b2 = l.bounds;
                l.translate(it.x - b2[0].as('px'), it.y - b2[1].as('px'));
            }
            made.push(l);
        }
        if (!made.length) return '{"ok":0,"msg":"没有成功放置的图层"}';

        var grp = doc.layerSets.add();
        grp.name = '拆分 · ' + srcLayer.name;
        for (i = 0; i < made.length; i++) made[i].move(grp, ElementPlacement.INSIDE);
        if (hideSrc) { try { srcLayer.visible = false; } catch (eV) { } }

        return _json({ ok: 1, n: made.length, group: grp.name,
            ai: aiLog.join(' | '), warns: warns.join(' | ') });
    });
}

/* ===== v0.17 模块一：产品配景三层编组 =====
   真实商品像素绝不重采样：产品层与阴影层只 translate，不 resize；
   只有 AI 生成的背景层允许 fit 到画布。每层失败不拖垮整组。 */
function buildSceneGroup(payloadJson) {
    return _wrap(function () {
        if (!app.documents.length) return '{"ok":0,"msg":"没有打开的文档"}';
        var doc = app.activeDocument;
        var srcLayer = doc.activeLayer;
        var p = null;
        try { p = eval('(' + payloadJson + ')'); } catch (e0) { p = null; }
        if (!p || !p.layers || !p.layers.length) return '{"ok":0,"msg":"没有配景图层"}';
        var made = [], names = [], errs = [], i, spec, f, d, l, b, cw, chh, tx, ty, ln;
        for (i = 0; i < p.layers.length; i++) {
            spec = p.layers[i];
            ln = String(spec.name || ('层 ' + (i + 1)));
            f = new File(spec.path);
            if (!f.exists) { errs.push(ln + ': 文件不存在'); continue; }
            try {
                d = app.open(f);
                l = d.activeLayer.duplicate(doc);
                d.close(SaveOptions.DONOTSAVECHANGES);
                doc.activeLayer = l;
                try { l.isBackgroundLayer = false; } catch (eB0) { }
                l.name = String(spec.name || ('层 ' + (i + 1)));
                b = l.bounds;
                cw = b[2].as('px') - b[0].as('px');
                chh = b[3].as('px') - b[1].as('px');
                if (spec.fit && cw > 1 && chh > 1 && spec.w > 0 && spec.h > 0) {
                    l.resize(spec.w / cw * 100, spec.h / chh * 100, AnchorPosition.TOPLEFT);
                    b = l.bounds;
                }
                tx = (typeof spec.x === 'number') ? spec.x - b[0].as('px') : 0;
                ty = (typeof spec.y === 'number') ? spec.y - b[1].as('px') : 0;
                if (tx || ty) l.translate(tx, ty);
                if (spec.blend === 'multiply') {
                    try { l.blendMode = BlendMode.MULTIPLY; } catch (eB1) { }
                }
                if (typeof spec.opacity === 'number') {
                    l.opacity = Math.max(0, Math.min(100, spec.opacity));
                }
                made.push(l);
                names.push(l.name);
            } catch (eL) { errs.push(ln + ': ' + eL.message); }
        }
        if (!made.length) return _json({ ok: 0,
            msg: '没有成功放置的图层' + (errs.length ? '（' + errs.join('；') + '）' : ''),
            errors: errs.join(' | ') });
        var grp = doc.layerSets.add();
        grp.name = String(p.group || '产品配景');
        for (i = 0; i < made.length; i++) {
            try { made[i].move(grp, ElementPlacement.INSIDE); } catch (eM) { }
        }
        grp.visible = true;
        if (p.hideSrc) { try { srcLayer.visible = false; } catch (eH) { } }
        return _json({ ok: 1, n: made.length, group: grp.name, layers: names.join(' | '),
            errors: errs.join(' | ') });
    });
}

/* ===== v0.17 模块二（阶段 C）：场景融入 · 把 AI 融合图放进三层组 =====
   层级（从下到上）：背景层 → 融合层 → 光影差异层（默认隐藏，可开关对比）→ 接触阴影层（默认隐藏）→ 产品层。
   产品层加「内缩 inset px + 羽化 feather px」保护蒙版：中心 90%+ 仍是真实原像素，
   只有外圈 2~8px 让给 AI 融合图的地面反光/边缘环境光。重跑时先移除旧的融合层/差异层/蒙版。 */
/* ===== v0.17 模块一（去本地服务）：PS 原生抠图 → 透明产品 PNG =====
   用 PS 自带「选择主体」(autoCutout) 拿选区，失败回退图层透明度；复制成透明底图层后导出 PNG。 */
function sceneCutout(outPath, srcPath) {
    return _wrap(function () {
        var temp = null, doc = null;
        if (srcPath) {
            var sf = new File(srcPath);
            if (!sf.exists) return _json({ ok: 0, msg: '产品图文件不存在' });
            temp = app.open(sf);
            doc = temp;
        } else {
            if (!app.documents.length) return _json({ ok: 0, msg: '没有打开的文档' });
            doc = app.activeDocument;
        }
        var tmp = null;
        try {
            var src = doc.activeLayer;
            var got = false;
            try { doc.selection.deselect(); } catch (e0) { }
            try { executeAction(stringIDToTypeID('autoCutout'), undefined, DialogModes.NO); got = _hasSel(doc); } catch (e1) { got = false; }
            if (!got) {
                try { doc.activeLayer = src; _selectionFromLayerTransparency(); got = _hasSel(doc); } catch (e2) { got = false; }
            }
            if (!got) return _json({ ok: 0, msg: 'PS 选择主体没拿到选区（图层没有透明底且主体识别失败）' });
            doc.activeLayer = src;
            doc.selection.copy();
            try { doc.selection.deselect(); } catch (e3) { }
            tmp = doc.paste();
            tmp.name = '__scene_cutout_tmp__';
            doc.activeLayer = tmp;
            var out = exportRef('document', outPath, 0, true);
            if (String(out).indexOf('ERR:') === 0) return out;
            var j = eval('(' + out + ')');
            return _json({ ok: 1, width: j.w, height: j.h, x: j.x, y: j.y });
        } finally {
            try { if (tmp) tmp.remove(); } catch (e4) { }
            try { doc.selection.deselect(); } catch (e5) { }
            if (temp) { try { temp.close(SaveOptions.DONOTSAVECHANGES); } catch (e6) { } }
        }
    });
}

function _findSceneGroup(doc) {
    for (var i = 0; i < doc.layerSets.length; i++) {
        if (String(doc.layerSets[i].name).indexOf('产品配景') === 0) return doc.layerSets[i];
    }
    return null;
}

function _delLayerMask() {
    try {
        var d = new ActionDescriptor();
        var r = new ActionReference();
        r.putEnumerated(charIDToTypeID('Chnl'), charIDToTypeID('Chnl'), charIDToTypeID('Msk '));
        d.putReference(charIDToTypeID('null'), r);
        d.putBoolean(charIDToTypeID('Aply'), false);
        executeAction(charIDToTypeID('Dlt '), d, DialogModes.NO);
        return true;
    } catch (e) { return false; }
}

function fuseSceneGroup(payloadJson) {
    return _wrap(function () {
        if (!app.documents.length) return _json({ ok: 0, msg: '没有打开的文档' });
        var doc = app.activeDocument;
        var p = null;
        try { p = eval('(' + payloadJson + ')'); } catch (e0) { p = null; }
        if (!p || !p.fusedPath) return _json({ ok: 0, msg: '缺少融合图' });
        if (!(new File(p.fusedPath)).exists) return _json({ ok: 0, msg: '融合图文件不存在' });
        var grp = _findSceneGroup(doc);
        if (!grp) return _json({ ok: 0, msg: '没找到「产品配景」组，先生成配景并编组' });

        var bg = null, sh = null, prod = null, old = [], i, l, n;
        for (i = 0; i < grp.layers.length; i++) {
            l = grp.layers[i];
            n = String(l.name);
            if (n.indexOf('背景层') === 0) bg = l;
            else if (n.indexOf('接触阴影层') === 0) sh = l;
            else if (n.indexOf('产品层') === 0) prod = l;
            else if (n.indexOf('融合层') === 0 || n.indexOf('光影差异层') === 0) old.push(l);
        }
        if (!bg || !prod) return _json({ ok: 0, msg: '组里找不到「背景层」或「产品层」，先重新生成配景' });
        // 重跑：先清掉上一轮的融合层/差异层，避免叠出多份
        for (i = 0; i < old.length; i++) { try { old[i].remove(); } catch (eR0) { } }

        var W = doc.width.as('px'), H = doc.height.as('px');
        var fused = _placeFullCanvas(doc, p.fusedPath, '融合层 · AI 光影统一', W, H);
        fused.move(bg, ElementPlacement.PLACEBEFORE);

        var diffName = '';
        if (p.diffPath && (new File(p.diffPath)).exists) {
            try {
                var dl = _placeFullCanvas(doc, p.diffPath, '光影差异层 · 仅阴影', W, H);
                dl.move(fused, ElementPlacement.PLACEBEFORE);
                dl.visible = !!p.showDiff;
                diffName = dl.name;
            } catch (eD) { diffName = ''; }
        }

        var shHidden = false;
        if (sh && p.hideShadow) { try { sh.visible = false; shHidden = true; } catch (eS) { } }

        var masked = false, maskErr = '', inset = 0, fpx = 0;
        try {
            inset = (typeof p.inset === 'number') ? Math.max(0, Math.round(p.inset)) : 6;
            fpx = (typeof p.feather === 'number') ? Math.max(0, p.feather) : 2;
        } catch (eN) { inset = 6; fpx = 2; }
        if (inset > 0 || fpx > 0) {
            try {
                doc.activeLayer = prod;
                _delLayerMask();
                _selectionFromLayerTransparency();
                if (inset > 0) doc.selection.contract(inset);
                if (fpx > 0) doc.selection.feather(UnitValue(fpx, 'px'));
                _maskFromSelection();
                masked = true;
            } catch (eM) { maskErr = String(eM && eM.message ? eM.message : eM); }
            try { doc.selection.deselect(); } catch (eD2) { }
        }
        try { doc.activeLayer = grp; } catch (eA) { }
        return _json({ ok: 1, group: grp.name, fused: fused.name, diff: diffName,
            masked: masked, maskErr: maskErr, inset: inset, feather: fpx,
            shadowHidden: shHidden, n: grp.layers.length });
    });
}

/* ===== 智能图像拆层（v0.16.0 MVP）：轮廓预览 + 确认后原图提取 =====
   设计原则：
   - 预览只建独立「轮廓预览」文档，绝不改动原文档与原图层；
   - 轮廓只是 polygon_outline 的描边可视化，不是像素级 Mask；
   - 用户确认（面板点「确认提取」）后，才在原文档按多边形选区 + 图层蒙版建透明图层；
   - 原始图片作为隐藏参考层保留，图层使用「元素ID · 元素名称」命名。 */

function _hexColor(hex) {
    var c = new SolidColor();
    try { c.rgb.hexValue = String(hex || 'FF3366').replace('#', ''); } catch (e) { }
    return c;
}

function _findDocById(id) {
    for (var i = 0; i < app.documents.length; i++) {
        if (app.documents[i].id === id) return app.documents[i];
    }
    return null;
}

function _findPreviewDoc() {
    for (var i = 0; i < app.documents.length; i++) {
        var n = String(app.documents[i].name);
        if (n.indexOf('轮廓预览 · ') === 0) return app.documents[i];
    }
    return null;
}

function _polyPx(poly, W, H) {
    var out = [];
    for (var i = 0; i < poly.length; i++) {
        var x = Number(poly[i][0]), y = Number(poly[i][1]);
        if (!isFinite(x) || !isFinite(y)) throw new Error('轮廓顶点不是数字');
        out.push([Math.max(0, Math.min(W, x / 1000 * W)), Math.max(0, Math.min(H, y / 1000 * H))]);
    }
    return out;
}

// 0-1000 归一化 bbox → 画布内矩形选区（蒙版链路的最终兜底，保证每个识别元素都有独立图层）
function _selectBBox(doc, bbox, W, H) {
    if (!bbox || bbox.length !== 4) throw new Error('缺少 bbox');
    var x1 = Math.max(0, Math.min(W - 1, Number(bbox[0]) / 1000 * W));
    var y1 = Math.max(0, Math.min(H - 1, Number(bbox[1]) / 1000 * H));
    var x2 = Math.max(x1 + 1, Math.min(W, Number(bbox[2]) / 1000 * W));
    var y2 = Math.max(y1 + 1, Math.min(H, Number(bbox[3]) / 1000 * H));
    doc.selection.select([[x1, y1], [x2, y1], [x2, y2], [x1, y2]], SelectionType.REPLACE, 0, true);
}

function _drawOutlineLayer(doc, el) {
    var W = doc.width.as('px'), H = doc.height.as('px');
    var pts = _polyPx(el.polygon_outline, W, H);
    var layer = doc.artLayers.add();
    layer.name = '轮廓 · ' + el.id + ' · ' + el.name;
    doc.activeLayer = layer;
    var col = _hexColor(el.color);
    var sw = Math.max(4, Math.round(Math.min(W, H) / 300));
    try {
        doc.selection.select(pts, SelectionType.REPLACE, 0, true);
        // 注意：本机 PS 23.5 的 Selection.stroke 只接受 3 个参数，传 BlendMode 会报“枚举值类型错误”
        // 深色底描边 + 彩色描边，大图上也醒目
        doc.selection.stroke(_hexColor('111111'), sw + 2, StrokeLocation.CENTER);
        doc.selection.stroke(col, sw, StrokeLocation.CENTER);
    } catch (e) { }
    try { doc.selection.deselect(); } catch (e2) { }
    return layer;
}

function _drawLabelLayer(doc, el) {
    var W = doc.width.as('px'), H = doc.height.as('px');
    var tl = doc.artLayers.add();
    tl.name = '标签 · ' + el.id;
    tl.kind = LayerKind.TEXT;
    var ti = tl.textItem;
    ti.contents = String(el.label || (el.id + ' · ' + el.name));
    try { ti.size = UnitValue(22, 'pt'); } catch (e) { }
    try { ti.color = _hexColor(el.color); } catch (e2) { }
    var lx = Math.min(W - 20, el.bbox[0] / 1000 * W + 4);
    var ly = Math.min(H - 10, el.bbox[1] / 1000 * H + 26);
    try { ti.position = [UnitValue(Math.max(0, lx), 'px'), UnitValue(Math.max(0, ly), 'px')]; } catch (e3) { }
    return tl;
}

// payload: {docId, elements:[{id,name,category,color,polygon_outline,bbox,label}]}
function openOutlinePreview(payloadJson) {
    return _wrap(function () {
        var payload = null;
        try { payload = eval('(' + payloadJson + ')'); } catch (e0) { payload = null; }
        if (!payload || !payload.elements || !payload.elements.length) {
            return _json({ ok: 0, msg: '没有可预览的轮廓' });
        }
        var src = _findDocById(payload.docId);
        if (!src) return _json({ ok: 0, msg: '找不到原文档（可能已关闭或已切换）' });
        var old = _findPreviewDoc();
        if (old) { try { old.close(SaveOptions.DONOTSAVECHANGES); } catch (e1) { } }
        app.activeDocument = src;
        var pv = src.duplicate('轮廓预览 · ' + src.name, false);
        app.activeDocument = pv;
        var els = payload.elements, made = 0;
        for (var i = 0; i < els.length; i++) {
            var el = els[i];
            if (!el || !el.polygon_outline || el.polygon_outline.length < 3) continue;
            try { _drawOutlineLayer(pv, el); made++; } catch (e2) { }
            try { if (el.label) _drawLabelLayer(pv, el); } catch (e3) { }
        }
        try { pv.selection.deselect(); } catch (e4) { }
        try { app.activeDocument = src; } catch (e5) { }
        return _json({ ok: 1, previewDoc: String(pv.name), n: made });
    });
}

// 重新绘制预览文档里的轮廓层（顶点编辑后调用）
function refreshOutlinePreview(payloadJson) {
    return _wrap(function () {
        var payload = null;
        try { payload = eval('(' + payloadJson + ')'); } catch (e0) { payload = null; }
        var pv = _findPreviewDoc();
        if (!pv) return _json({ ok: 0, msg: '预览文档不存在' });
        app.activeDocument = pv;
        for (var i = pv.artLayers.length - 1; i >= 0; i--) {
            var l = pv.artLayers[i], nm = String(l.name);
            if (nm.indexOf('轮廓 · ') === 0 || nm.indexOf('标签 · ') === 0) {
                try { l.remove(); } catch (e1) { }
            }
        }
        var els = (payload && payload.elements) || [], made = 0;
        for (var j = 0; j < els.length; j++) {
            var el = els[j];
            if (!el || !el.polygon_outline || el.polygon_outline.length < 3) continue;
            try { _drawOutlineLayer(pv, el); made++; } catch (e2) { }
            try { if (el.label) _drawLabelLayer(pv, el); } catch (e3) { }
        }
        try { pv.selection.deselect(); } catch (e4) { }
        return _json({ ok: 1, n: made });
    });
}

// payload: {id, visible}
function setOutlineVisibility(payloadJson) {
    return _wrap(function () {
        var payload = null;
        try { payload = eval('(' + payloadJson + ')'); } catch (e0) { payload = null; }
        var pv = _findPreviewDoc();
        if (!pv) return _json({ ok: 0 });
        try { app.activeDocument = pv; } catch (eA) { }
        var id = payload && payload.id ? String(payload.id) : '';
        var vis = !!(payload && payload.visible);
        var hit = 0;
        for (var i = 0; i < pv.artLayers.length; i++) {
            var l = pv.artLayers[i], nm = String(l.name);
            if (nm.indexOf('轮廓 · ' + id + ' · ') === 0 || nm === ('标签 · ' + id)) {
                try { l.visible = vis; hit++; } catch (e1) { }
            }
        }
        return _json({ ok: 1, hit: hit });
    });
}

function closeOutlinePreview() {
    return _wrap(function () {
        var pv = _findPreviewDoc();
        if (pv) { try { pv.close(SaveOptions.DONOTSAVECHANGES); } catch (e1) { } }
        return _json({ ok: 1 });
    });
}

// payload: {docId, srcLayerId, srcLayerName, feather, elements:[{id,name,polygon_outline,alpha_complex,uncertain,subtract}]}
function extractElementsFromOutlines(payloadJson) {
    return _wrap(function () {
        var payload = null;
        try { payload = eval('(' + payloadJson + ')'); } catch (e0) { payload = null; }
        if (!payload || !payload.elements || !payload.elements.length) {
            return _json({ ok: 0, msg: '没有确认要提取的元素' });
        }
        var doc = _findDocById(payload.docId);
        if (!doc) return _json({ ok: 0, msg: '找不到原文档（可能已关闭或已切换）' });
        app.activeDocument = doc;
        var src = null;
        if (payload.srcLayerId) { try { src = _findLayerById(doc, payload.srcLayerId); } catch (e1) { } }
        if (!src && payload.srcLayerName) {
            for (var li = 0; li < doc.layers.length; li++) {
                if (String(doc.layers[li].name) === String(payload.srcLayerName)) { src = doc.layers[li]; break; }
            }
        }
        if (!src) { try { src = doc.activeLayer; } catch (e2) { } }
        if (!src) return _json({ ok: 0, msg: '没有可提取的源图层' });

        var W = doc.width.as('px'), H = doc.height.as('px');
        var made = [], madeNames = [], warns = [];
        var els = payload.elements;
        for (var i = 0; i < els.length; i++) {
            var el = els[i];
            if (!el.polygon_outline || el.polygon_outline.length < 3) continue;
            var nl = null;
            try {
                doc.activeLayer = src;
                nl = src.duplicate();
                doc.activeLayer = nl;
                var pts = _polyPx(el.polygon_outline, W, H);
                doc.selection.select(pts, SelectionType.REPLACE, 0, true);
                // 被遮挡区域不作为可见像素：减去遮挡者的轮廓
                var subs = el.subtract || [];
                for (var s = 0; s < subs.length; s++) {
                    if (!subs[s] || subs[s].length < 3) continue;
                    try { doc.selection.select(_polyPx(subs[s], W, H), SelectionType.DIMINISH, 0, true); } catch (eS) { }
                }
                var f = Number(el.feather || payload.feather || 0);
                if (f > 0) { try { doc.selection.feather(f); } catch (eF) { } }
                _maskFromSelection();
                try { doc.selection.deselect(); } catch (eD) { }
                nl.name = String(el.id) + ' · ' + String(el.name);
                made.push(nl);
                madeNames.push(String(el.id));
                if (el.alpha_complex) warns.push(el.id + ' 透明边缘，建议在 PS 中精修蒙版');
            } catch (e) {
                // 失败时必须删掉未加蒙版的整图副本，否则组里会混进一张完整原图
                if (nl) { try { nl.remove(); } catch (eR) { } }
                try { doc.selection.deselect(); } catch (eD2) { }
                warns.push(el.id + ': ' + e.message);
            }
        }
        if (!made.length) return _json({ ok: 0, msg: '没有成功提取的图层；' + warns.join(' | ') });

        var grp = doc.layerSets.add();
        grp.name = '拆分 · ' + src.name;
        for (var m = 0; m < made.length; m++) {
            try { made[m].move(grp, ElementPlacement.INSIDE); } catch (eM) { }
        }
        try { src.visible = false; } catch (eV) { }
        try { doc.selection.deselect(); } catch (eN) { }

        return _json({ ok: 1, n: made.length, group: grp.name, layers: madeNames.join('|'), warns: warns.join(' | ') });
    });
}

/* ===== v0.16.4：像素蒙版回写（BiRefNet-lite / U1.6 背景）=====
   mask_path 为全画布同尺寸的 RGBA PNG（白色 RGB + 软 alpha）。
   蒙版通过「载入选区 = 图层透明度」取得，保留 0-255 灰度软边；
   主体像素完全来自源图层副本，零重绘、零位移。 */

function _selectionFromLayerTransparency() {
    // 标准「载入图层透明度为选区」：null 目标是 Chnl/fsel（选区），T 是来源引用（当前图层 Trsp）
    var d = new ActionDescriptor();
    var r = new ActionReference();
    r.putProperty(charIDToTypeID('Chnl'), charIDToTypeID('fsel'));
    d.putReference(charIDToTypeID('null'), r);
    var src = new ActionReference();
    src.putEnumerated(charIDToTypeID('Chnl'), charIDToTypeID('Chnl'), charIDToTypeID('Trsp'));
    src.putEnumerated(charIDToTypeID('Lyr '), charIDToTypeID('Ordn'), charIDToTypeID('Trgt'));
    d.putReference(charIDToTypeID('T   '), src);
    try { executeAction(stringIDToTypeID('set'), d, DialogModes.NO); }
    catch (eD) {
        // DOM 回退：从当前图层透明度载入选区
        app.activeDocument.selection.load(app.activeDocument.activeLayer, SelectionType.REPLACE);
    }
}

function _placeFullCanvas(doc, path, name, W, H) {
    var f = new File(path);
    if (!f.exists) throw new Error('文件不存在: ' + path);
    var mw = 0, mh = 0, l = null;
    var md = app.open(f);
    try {
        mw = md.width.as('px'); mh = md.height.as('px');
        // 与 placeImage 已实机验收的跨文档复制方式一致：必须带 ElementPlacement，并在关闭源文档后显式切回目标文档
        l = md.activeLayer.duplicate(doc, ElementPlacement.PLACEATBEGINNING);
    } finally {
        try { md.close(SaveOptions.DONOTSAVECHANGES); } catch (eC) { }
    }
    if (!l) throw new Error('没有可贴入的图层');
    app.activeDocument = doc;
    doc.activeLayer = l;
    // RGB 无 alpha 的 PNG 打开是背景层，不解锁会导致后续移动/选区报「内部错误 / 非法参数」
    try { l.isBackgroundLayer = false; } catch (eB) { }
    if (Math.abs(mw - W) > 0.5 || Math.abs(mh - H) > 0.5) {
        l.resize(W / mw * 100, H / mh * 100, AnchorPosition.TOPLEFT);
    }
    l.name = name;
    return l;
}

// payload: {docId,srcLayerId,srcLayerName,bgPath,elements:[{id,name,mask_path,feather,textLayer?,text?,style?,color?,x?,y?,w?,h?,psAI?,bbox?}]}
function extractElementsWithMasks(payloadJson) {
    return _wrap(function () {
        var payload = null;
        try { payload = eval('(' + payloadJson + ')'); } catch (e0) { payload = null; }
        if (!payload || !payload.elements || !payload.elements.length) {
            return _json({ ok: 0, msg: '没有确认要提取的元素' });
        }
        var doc = _findDocById(payload.docId);
        if (!doc) return _json({ ok: 0, msg: '找不到原文档（可能已关闭或已切换）' });
        app.activeDocument = doc;
        var src = null;
        if (payload.srcLayerId) { try { src = _findLayerById(doc, payload.srcLayerId); } catch (e1) { } }
        if (!src && payload.srcLayerName) {
            for (var li = 0; li < doc.layers.length; li++) {
                if (String(doc.layers[li].name) === String(payload.srcLayerName)) { src = doc.layers[li]; break; }
            }
        }
        if (!src) { try { src = doc.activeLayer; } catch (e2) { } }
        if (!src) return _json({ ok: 0, msg: '没有可提取的源图层' });

        var W = doc.width.as('px'), H = doc.height.as('px');
        var made = [], warns = [], aiLog = [], textLog = [], bgLayer = null, els = payload.elements;
        if (payload.bgPath) {
            try {
                bgLayer = _placeFullCanvas(doc, payload.bgPath, '背景·U1.6重构', W, H);
                try {
                    var bottom = doc.layers[doc.layers.length - 1];
                    if (bottom !== bgLayer) bgLayer.move(bottom, ElementPlacement.PLACEAFTER);
                } catch (eMove) { /* 已放置成功，移动失败不影响背景层本身 */ }
            } catch (eB) { warns.push('背景放置失败: ' + eB.message); }
        } else if (!payload.hasBgElement) {
            // 「底：保留原图」且没有单独拆出背景类元素时，复制原图垫底，避免前景层下有透明窟窿
            try {
                bgLayer = src.duplicate();
                bgLayer.name = '背景·原图保留';
                var bottom2 = doc.layers[doc.layers.length - 1];
                if (bottom2 !== bgLayer) bgLayer.move(bottom2, ElementPlacement.PLACEAFTER);
            } catch (eBK) { warns.push('原图底放置失败: ' + eBK.message); }
        }
        for (var i = 0; i < els.length; i++) {
            var el = els[i];
            if (!el.mask_path && !el.textLayer && !el.bbox) continue;
            var tmp = null, nl = null;
            // 可编辑文字图层：印刷体直接用 PS 活字，失败自动回退原像素矩形蒙版
            if (el.textLayer) {
                try {
                    var tl = makeSplitTextLayer(doc, el);
                    tl.name = String(el.id) + ' · ' + String(el.name || tl.name);
                    made.push(tl);
                    textLog.push(el.id);
                    continue;
                } catch (eT) {
                    warns.push('文字层「' + el.name + '」建活字失败，已回退原像素: ' + eT.message);
                    el.textLayer = false;
                }
            }
            // PS 原生 AI 分割兜底（深色反光/低对比/显著性异常）：选区直接转图层蒙版，零重绘
            if (el.psAI && el.psAIOnly && el.bbox && el.bbox.length === 4) {
                try {
                    app.activeDocument = doc;
                    var bb = el.bbox;
                    var aiBox = [bb[0] / 1000 * W, bb[1] / 1000 * H,
                                 (bb[2] - bb[0]) / 1000 * W, (bb[3] - bb[1]) / 1000 * H];
                    var aiPx = 0, aiMode = '', aiOrder = ['autoCutout', 'objectSelection'];
                    for (var m = 0; m < aiOrder.length; m++) {
                        try {
                            aiPx = psAITrySelect(doc, aiOrder[m], aiBox);
                            if (aiPx >= 32) { aiMode = aiOrder[m]; break; }
                        } catch (eM) { }
                    }
                    if (aiPx >= 32) {
                        doc.activeLayer = src;
                        nl = src.duplicate();
                        doc.activeLayer = nl;
                        var fAI = Number(el.feather || payload.feather || 0);
                        if (fAI > 0) { try { doc.selection.feather(fAI); } catch (eFA) { } }
                        _maskFromSelection();
                        try { doc.selection.deselect(); } catch (eDA) { }
                        nl.name = String(el.id) + ' · ' + String(el.name);
                        made.push(nl);
                        aiLog.push(el.id + ':' + aiMode);
                        continue;
                    }
                    warns.push(el.id + ' PS AI 无有效选区，已用 BiRefNet 蒙版');
                } catch (eAI) {
                    warns.push(el.id + ' PS AI 失败，已用 BiRefNet 蒙版: ' + eAI.message);
                }
                try { doc.selection.deselect(); } catch (eAD) { }
            }
            if (!el.mask_path) throw new Error('无蒙版文件，走矩形兜底');
            var stage = 'prepare';
            try {
                app.activeDocument = doc;
                doc.activeLayer = src;
                stage = 'duplicate';
                nl = src.duplicate();
                doc.activeLayer = nl;
                stage = 'placeMask';
                tmp = _placeFullCanvas(doc, el.mask_path, '__tmp_mask__', W, H);
                doc.activeLayer = tmp;
                stage = 'loadTransparency';
                _selectionFromLayerTransparency();
                tmp.remove(); tmp = null;
                doc.activeLayer = nl;
                var f = Number(el.feather || payload.feather || 0);
                if (f > 0) { try { doc.selection.feather(f); } catch (eF) { } }
                stage = 'makeMask';
                _maskFromSelection();
                try { doc.selection.deselect(); } catch (eD) { }
                nl.name = String(el.id) + ' · ' + String(el.name);
                made.push(nl);
            } catch (e) {
                warns.push(el.id + '[' + stage + ']: ' + e.message);
                if (tmp) { try { tmp.remove(); } catch (eT) { } }
                if (nl) { try { nl.remove(); } catch (eN) { } }
                try { doc.selection.deselect(); } catch (eX) { }
                // 蒙版链路失败时，用 bbox 原像素矩形兜底：识别多少元素就落多少层，绝不留整图副本
                if (el.bbox && el.bbox.length === 4) {
                    var rStage = 'rectFallback';
                    var rnl = null;
                    try {
                        app.activeDocument = doc;
                        doc.activeLayer = src;
                        rnl = src.duplicate();
                        doc.activeLayer = rnl;
                        _selectBBox(doc, el.bbox, W, H);
                        var fr = Number(el.feather || payload.feather || 0);
                        if (fr > 0) { try { doc.selection.feather(fr); } catch (eFR) { } }
                        _maskFromSelection();
                        try { doc.selection.deselect(); } catch (eDR) { }
                        rnl.name = String(el.id) + ' · ' + String(el.name);
                        made.push(rnl);
                        warns.push(el.id + ' 已用原像素矩形兜底');
                    } catch (eR2) {
                        if (rnl) { try { rnl.remove(); } catch (eRR) { } }
                        try { doc.selection.deselect(); } catch (eDR2) { }
                        warns.push(el.id + '[' + rStage + ']: ' + eR2.message);
                    }
                }
            }
        }
        if (!made.length) {
            if (bgLayer) { try { bgLayer.remove(); } catch (eBG) { } }
            return _json({ ok: 0, msg: '没有成功提取的图层；' + warns.join(' | ') });
        }

        var grp = doc.layerSets.add();
        grp.name = '拆分 · ' + src.name;
        for (var m = 0; m < made.length; m++) {
            try { made[m].move(grp, ElementPlacement.INSIDE); } catch (eM) { }
        }
        // 收尾守护：拆分组合与每个子层强制可见；只隐藏真正的原始源图层（若是组/已被移进组则不碰）
        var srcId = -1;
        try { srcId = src.id; } catch (eSid) { }
        try { grp.visible = true; } catch (eV0) { }
        for (var v = 0; v < made.length; v++) { try { made[v].visible = true; } catch (eV1) { } }
        try {
            if (src && src.typename === 'ArtLayer' && srcId !== grp.id && src.id !== grp.id) src.visible = false;
        } catch (eV) { }
        if (bgLayer && bgLayer.id !== grp.id) { try { bgLayer.visible = true; } catch (eV2) { } }
        try { doc.activeLayer = grp; } catch (eAL) { }
        try { doc.selection.deselect(); } catch (eZ) { }
        var namesMade = [];
        for (var n = 0; n < made.length; n++) namesMade.push(made[n].name);
        return _json({
            ok: 1, n: made.length, group: grp.name,
            bg: bgLayer ? bgLayer.name : '',
            layers: namesMade.join('|'),
            ai: aiLog.join(' | '),
            text: textLog.join(' | '),
            warns: warns.join(' | '),
            dbg: 'src=' + (src ? (src.name + '/' + src.typename + '/v' + src.visible) : 'null') + ' grpV=' + grp.visible
        });
    });
}
