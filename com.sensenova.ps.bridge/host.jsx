#target photoshop
/* ============================================================
   日日新 · 生图回填 —— Photoshop host script
   所有函数返回字符串（JSON 或状态码），供面板 evalScript 调用
   ============================================================ */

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
        return _json({
            doc: true,
            name: String(d.name),
            w: s.w,
            h: s.h,
            sel: sel,
            mode: String(d.mode)
        });
    });
}

// ---------- 参考图导出 ----------
// mode: 'selection' | 'document'
// maxSide: 长边上限（0 = 原尺寸）。传 2048 可显著减小上传体积，出图 4K 也不受影响
function exportRef(mode, outPath, maxSide) {
    return _wrap(function () {
        if (app.documents.length === 0) return 'NO_DOC';
        var src = app.activeDocument;
        var rect = null;

        if (mode === 'selection') {
            if (!_hasSel(src)) return 'NO_SEL';
            rect = _selRect(src);
            if (!(rect.w > 1 && rect.h > 1)) return 'NO_SEL';
        }

        var dup = src.duplicate();
        try {
            // 副本会继承原选区，不取消的话 crop 会被旧选区夹住
            try { dup.selection.deselect(); } catch (eD) { }
            if (rect) dup.crop([rect.x, rect.y, rect.x + rect.w, rect.y + rect.h]);
            if (dup.mode !== DocumentMode.RGB) dup.changeMode(ChangeMode.RGB);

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
                rh: rect ? rect.h : out.h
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

function placeImage(path, x, y, w, h, stretch, feather, matchTexture) {
    return _wrap(function () {
        if (app.documents.length === 0) return 'NO_DOC';
        var target = app.activeDocument;
        var f = new File(path);
        if (!f.exists) return 'NO_FILE';

        var srcDoc = app.open(f);
        var layer = null;
        try {
            layer = srcDoc.activeLayer.duplicate(target, ElementPlacement.PLACEATBEGINNING);
        } catch (e) {
            try { srcDoc.close(SaveOptions.DONOTSAVECHANGES); } catch (e2) { }
            return 'ERR:' + e.message;
        }
        try { srcDoc.close(SaveOptions.DONOTSAVECHANGES); } catch (e3) { }

        app.activeDocument = target;
        target.activeLayer = layer;
        try { layer.isBackgroundLayer = false; } catch (e4) { }

        // 先转智能对象再缩放：非破坏，可反复改
        var so = layer;
        try {
            executeAction(stringIDToTypeID('newPlacedLayer'), undefined, DialogModes.NO);
            so = target.activeLayer;
        } catch (e5) { }

        var b0 = _bd(layer) || _bd(so);
        if (!b0) return 'ERR:bad bounds';
        var lw = b0[2] - b0[0];
        var lh = b0[3] - b0[1];
        if (!(lw > 0 && lh > 0)) return 'ERR:bad bounds';

        var sx = w / lw;
        var sy = h / lh;
        var kx = stretch ? sx : Math.max(sx, sy);
        var ky = stretch ? sy : Math.max(sx, sy);

        if (Math.abs(kx - 1) > 0.0005 || Math.abs(ky - 1) > 0.0005) {
            try { so.resize(kx * 100, ky * 100, AnchorPosition.TOPLEFT); } catch (e6) { }
        }

        var nb = _bd(so) || [b0[0], b0[1], b0[0] + lw * kx, b0[1] + lh * ky];
        var nw = nb[2] - nb[0];
        var nh = nb[3] - nb[1];
        var tx = stretch ? x : (x + (w - nw) / 2);
        var ty = stretch ? y : (y + (h - nh) / 2);
        try { so.translate(tx - nb[0], ty - nb[1]); } catch (e7) { }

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
                    var f = Math.min(fpx, Math.floor(Math.min(R - L, B - T) / 6));
                    if (f >= 1) {
                        // 直接把选区内缩 f 像素，再羽化。
                        // PS 2022 对贴着画布边的「整幅选区」做 contract 不缩小
                        // （bounds 仍是整幅），这样建出来的蒙版全是白的，等于没羽化。
                        target.selection.select([[L + f, T + f], [R - f, T + f], [R - f, B - f], [L + f, B - f]]);
                        target.selection.feather(UnitValue(f, 'px'));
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

        return _json({
            ok: true,
            layer: String(so.name),
            w: Math.round(nw),
            h: Math.round(nh),
            masked: masked,
            textured: textured,
            maskError: maskError
        });
    });
}
