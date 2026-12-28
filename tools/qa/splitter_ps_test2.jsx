#target photoshop
/* 元素提取集成测试 2：1781x2353 原图 + 组件模式 + 原图层像素不变性 */
function ser(v) {
    if (v === null || v === undefined) return 'null';
    if (typeof v === 'number' || typeof v === 'boolean') return String(v);
    if (typeof v === 'string') return String.fromCharCode(34) + v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r/g, '').replace(/\n/g, '\\n') + String.fromCharCode(34);
    if (v instanceof Array) { var a = []; for (var i = 0; i < v.length; i++) a.push(ser(v[i])); return '[' + a.join(',') + ']'; }
    var pr = []; for (var k in v) if (v.hasOwnProperty(k)) pr.push(ser(k) + ':' + ser(v[k])); return '{' + pr.join(',') + '}';
}
(function () {
    app.displayDialogs = DialogModes.NO;
    var ROOT = 'I:/USER/文档/deepseek-harness/default-workspace/';
    var QA = ROOT + 'ps-sensenova-bridge/tools/qa/';
    $.evalFile(new File(ROOT + 'ps-sensenova-bridge/com.sensenova.ps.bridge/host.jsx'));
    var imgPath = QA + 'u15_v2_1781x2353.png';
    for (var i = app.documents.length - 1; i >= 0; i--) {
        var d0 = app.documents[i];
        if (String(d0.name).indexOf('u15_v2') === 0 || String(d0.name).indexOf('轮廓预览') === 0) d0.close(SaveOptions.DONOTSAVECHANGES);
    }
    var doc = app.open(new File(imgPath));
    var W = Math.round(doc.width.as('px')), H = Math.round(doc.height.as('px'));
    var out = { opened: String(doc.name), w: W, h: H, layers: doc.layers.length };
    // 原图快照（before）
    var dup0 = doc.duplicate('tmp_before', true);
    dup0.saveAs(new File(QA + 'orig_before.png'), new PNGSaveOptions(), true, Extension.LOWERCASE);
    dup0.close(SaveOptions.DONOTSAVECHANGES);
    app.activeDocument = doc;
    var jf = new File(ROOT + 'u15_v2_elements_phase2.json');
    jf.encoding = 'UTF-8'; jf.open('r'); var txt = jf.read(); jf.close();
    var data = eval('(' + txt + ')');
    var byId = {};
    for (var k = 0; k < data.elements.length; k++) byId[data.elements[k].id] = data.elements[k];
    var docId = doc.id;
    var srcLayer = doc.layers[doc.layers.length - 1];
    var sb = srcLayer.bounds;
    out.srcName = String(srcLayer.name);
    out.srcBoundsBefore = [sb[0].as('px'), sb[1].as('px'), sb[2].as('px'), sb[3].as('px')];
    // 预览（4 个元素）
    var ids = ['product_bottle_complete_000', 'branch_left_005', 'branch_right_006', 'stone_mill_004'];
    var colors = ['#e6194b', '#3cb44b', '#4363d8', '#f58231'];
    var previewEls = [];
    for (var p = 0; p < ids.length; p++) {
        var e = byId[ids[p]];
        previewEls.push({ id: e.id, name: e.name, category: e.category, color: colors[p],
            polygon_outline: e.polygon_outline, bbox: e.bbox, label: e.id + ' · ' + e.name });
    }
    out.preview = String(openOutlinePreview(ser({ docId: docId, elements: previewEls })));
    var pvDoc = null;
    for (var q = 0; q < app.documents.length; q++) if (String(app.documents[q].name).indexOf('轮廓预览') === 0) pvDoc = app.documents[q];
    if (pvDoc) {
        app.activeDocument = pvDoc;
        pvDoc.saveAs(new File(QA + 'out_preview2.png'), new PNGSaveOptions(), true, Extension.LOWERCASE);
        out.previewLayers = pvDoc.layers.length;
    }
    app.activeDocument = doc;
    closeOutlinePreview();
    // 默认模式：只提取完整商品
    var poly = byId['product_bottle_complete_000'].polygon_outline;
    out.extract = String(extractElementsFromOutlines(ser({ docId: docId, srcLayerId: srcLayer.id, srcLayerName: String(srcLayer.name), feather: 0,
        elements: [{ id: 'product_bottle_complete_000', name: byId['product_bottle_complete_000'].name, polygon_outline: poly, alpha_complex: true, uncertain: false, subtract: [] }] })));
    var grp = null;
    for (var g = 0; g < doc.layers.length; g++) if (doc.layers[g].typename === 'LayerSet') grp = doc.layers[g];
    if (grp) {
        out.group = String(grp.name);
        out.groupLayers = grp.layers.length;
        var nl = grp.layers[0];
        out.newLayerName = String(nl.name);
        var nb = nl.bounds;
        out.newBounds = [nb[0].as('px'), nb[1].as('px'), nb[2].as('px'), nb[3].as('px')];
        var x1 = 1e9, y1 = 1e9, x2 = -1e9, y2 = -1e9;
        for (var z = 0; z < poly.length; z++) {
            var px = poly[z][0] / 1000 * W, py = poly[z][1] / 1000 * H;
            if (px < x1) x1 = px; if (px > x2) x2 = px; if (py < y1) y1 = py; if (py > y2) y2 = py;
        }
        out.expectedBounds = [Math.round(x1 * 100) / 100, Math.round(y1 * 100) / 100, Math.round(x2 * 100) / 100, Math.round(y2 * 100) / 100];
        out.delta = [Math.abs(nb[0].as('px') - x1), Math.abs(nb[1].as('px') - y1), Math.abs(nb[2].as('px') - x2), Math.abs(nb[3].as('px') - y2)];
    }
    out.srcVisibleAfter = srcLayer.visible;
    var sb2 = srcLayer.bounds;
    out.srcBoundsAfter = [sb2[0].as('px'), sb2[1].as('px'), sb2[2].as('px'), sb2[3].as('px')];
    // 原图快照（after）：隐藏提取组、只显示原图层
    var dup1 = doc.duplicate('tmp_after', false);
    dup1.layers[0].visible = false;
    dup1.layers[dup1.layers.length - 1].visible = true;
    dup1.flatten();
    dup1.saveAs(new File(QA + 'orig_after.png'), new PNGSaveOptions(), true, Extension.LOWERCASE);
    dup1.close(SaveOptions.DONOTSAVECHANGES);
    app.activeDocument = doc;
    // 组件模式：再提取瓶塞与标签
    var compIds = ['bottle_cap_013', 'label_paper_009'];
    var compEls = [];
    for (var c = 0; c < compIds.length; c++) {
        var ce = byId[compIds[c]];
        compEls.push({ id: ce.id, name: ce.name, polygon_outline: ce.polygon_outline, alpha_complex: !!ce.alpha_complex, uncertain: !!ce.uncertain, subtract: [] });
    }
    out.extractComp = String(extractElementsFromOutlines(ser({ docId: docId, srcLayerId: srcLayer.id, srcLayerName: String(srcLayer.name), feather: 0, elements: compEls })));
    var groups = [];
    for (var h = 0; h < doc.layers.length; h++) if (doc.layers[h].typename === 'LayerSet') groups.push(String(doc.layers[h].name) + '(' + doc.layers[h].layers.length + ')');
    out.groups = groups;
    out.docWAfter = Math.round(doc.width.as('px'));
    out.docHAfter = Math.round(doc.height.as('px'));
    // 合成图与 PSD
    app.activeDocument = doc;
    doc.saveAs(new File(QA + 'out_composite2.png'), new PNGSaveOptions(), true, Extension.LOWERCASE);
    doc.saveAs(new File(QA + 'out_test2.psd'), new PhotoshopSaveOptions(), true, Extension.LOWERCASE);
    return ser(out);
})();
