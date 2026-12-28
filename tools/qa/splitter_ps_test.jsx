#target photoshop
/* 智能拆层 Photoshop 集成测试：轮廓预览 + 确认提取（u15_v2.png 1781x2353） */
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
    var host = new File(ROOT + 'ps-sensenova-bridge/com.sensenova.ps.bridge/host.jsx');
    $.evalFile(host);
    var imgPath = ROOT + 'work/u15_v2.png';
    for (var i = app.documents.length - 1; i >= 0; i--) {
        var d0 = app.documents[i];
        if (d0.name.indexOf('u15_v2') === 0 || d0.name.indexOf('轮廓预览') === 0) {
            d0.close(SaveOptions.DONOTSAVECHANGES);
        }
    }
    var doc = app.open(new File(imgPath));
    var W = Math.round(doc.width.as('px')), H = Math.round(doc.height.as('px'));
    var out = { opened: String(doc.name), w: W, h: H, layers: doc.layers.length };
    var jf = new File(ROOT + 'u15_v2_elements_phase2.json');
    jf.encoding = 'UTF-8'; jf.open('r'); var txt = jf.read(); jf.close();
    var data = eval('(' + txt + ')');
    var byId = {};
    for (var k = 0; k < data.elements.length; k++) byId[data.elements[k].id] = data.elements[k];
    var docId = doc.id;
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
    for (var q = 0; q < app.documents.length; q++) {
        if (String(app.documents[q].name).indexOf('轮廓预览') === 0) pvDoc = app.documents[q];
    }
    if (pvDoc) {
        app.activeDocument = pvDoc;
        out.previewDoc = String(pvDoc.name);
        out.previewDocLayers = pvDoc.layers.length;
        var pf = new File(ROOT + 'ps-sensenova-bridge/tools/qa/out_preview.png');
        pvDoc.saveAs(pf, new PNGSaveOptions(), true, Extension.LOWERCASE);
    }
    app.activeDocument = doc;
    var srcLayer = doc.layers[doc.layers.length - 1];
    out.srcName = String(srcLayer.name);
    out.srcVisibleBefore = srcLayer.visible;
    var sb = srcLayer.bounds;
    out.srcBoundsBefore = [sb[0].as('px'), sb[1].as('px'), sb[2].as('px'), sb[3].as('px')];
    var poly = byId['product_bottle_complete_000'].polygon_outline;
    var exPayload = { docId: docId, srcLayerId: srcLayer.id, srcLayerName: String(srcLayer.name), feather: 0,
        elements: [{ id: 'product_bottle_complete_000', name: byId['product_bottle_complete_000'].name,
            polygon_outline: poly, alpha_complex: true, uncertain: false, subtract: [] }] };
    out.extract = String(extractElementsFromOutlines(ser(exPayload)));
    var grp = null;
    for (var g = 0; g < doc.layers.length; g++) if (doc.layers[g].typename === 'LayerSet') grp = doc.layers[g];
    if (grp) {
        out.group = String(grp.name);
        out.groupLayers = grp.layers.length;
        var nl = grp.layers[0];
        out.newLayerName = String(nl.name);
        var nb = nl.bounds;
        out.newBounds = [nb[0].as('px'), nb[1].as('px'), nb[2].as('px'), nb[3].as('px')];
        out.newKind = String(nl.kind);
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
    out.docWAfter = Math.round(doc.width.as('px'));
    out.docHAfter = Math.round(doc.height.as('px'));
    app.activeDocument = doc;
    var cf = new File(ROOT + 'ps-sensenova-bridge/tools/qa/out_composite.png');
    doc.saveAs(cf, new PNGSaveOptions(), true, Extension.LOWERCASE);
    var psdF = new File(ROOT + 'ps-sensenova-bridge/tools/qa/out_test.psd');
    doc.saveAs(psdF, new PhotoshopSaveOptions(), true, Extension.LOWERCASE);
    return ser(out);
})();
