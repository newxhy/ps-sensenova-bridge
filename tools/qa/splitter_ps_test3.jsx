#target photoshop
/* 智能拆层集成测试 3：预览可见性开关 + 顶点修改后重绘 */
(function () {
    app.displayDialogs = DialogModes.NO;
    var ROOT = 'I:/USER/文档/deepseek-harness/default-workspace/';
    var QA = ROOT + 'ps-sensenova-bridge/tools/qa/';
    $.evalFile(new File(ROOT + 'ps-sensenova-bridge/com.sensenova.ps.bridge/host.jsx'));
    var jf = new File(ROOT + 'u15_v2_elements_phase2.json');
    jf.encoding = 'UTF-8'; jf.open('r'); var txt = jf.read(); jf.close();
    var data = eval('(' + txt + ')');
    var byId = {};
    for (var k = 0; k < data.elements.length; k++) byId[data.elements[k].id] = data.elements[k];
    var doc = null;
    for (var i = 0; i < app.documents.length; i++) if (String(app.documents[i].name).indexOf('u15_v2') === 0) doc = app.documents[i];
    if (!doc) doc = app.open(new File(QA + 'u15_v2_1781x2353.png'));
    app.activeDocument = doc;
    var ids = ['product_bottle_complete_000', 'branch_left_005', 'branch_right_006', 'stone_mill_004'];
    var colors = ['#e6194b', '#3cb44b', '#4363d8', '#f58231'];
    function els(list) {
        var a = [];
        for (var j = 0; j < list.length; j++) {
            var e = byId[list[j]];
            a.push({ id: e.id, name: e.name, category: e.category, color: colors[j], polygon_outline: e.polygon_outline, bbox: e.bbox, label: e.id + ' · ' + e.name });
        }
        return a;
    }
    function ser(v) {
        if (v === null || v === undefined) return 'null';
        if (typeof v === 'number' || typeof v === 'boolean') return String(v);
        if (typeof v === 'string') return String.fromCharCode(34) + v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r/g, '').replace(/\n/g, '\\n') + String.fromCharCode(34);
        if (v instanceof Array) { var a = []; for (var i = 0; i < v.length; i++) a.push(ser(v[i])); return '[' + a.join(',') + ']'; }
        var pr = []; for (var kk in v) if (v.hasOwnProperty(kk)) pr.push(ser(kk) + ':' + ser(v[kk])); return '{' + pr.join(',') + '}';
    }
    var out = {};
    out.open = String(openOutlinePreview(ser({ docId: doc.id, elements: els(ids) })));
    out.hide = String(setOutlineVisibility(ser({ id: 'branch_left_005', visible: false })));
    var pv = null;
    for (var q = 0; q < app.documents.length; q++) if (String(app.documents[q].name).indexOf('轮廓预览') === 0) pv = app.documents[q];
    if (pv) {
        var hidden = 0, shown = 0;
        for (var l = 0; l < pv.artLayers.length; l++) {
            var nm = String(pv.artLayers[l].name);
            if (nm.indexOf('轮廓 · branch_left_005') === 0 || nm === '标签 · branch_left_005') { if (!pv.artLayers[l].visible) hidden++; }
            if (nm.indexOf('轮廓 · product_bottle_complete_000') === 0) { if (pv.artLayers[l].visible) shown++; }
        }
        out.leftHidden = hidden; out.bottleShown = shown;
        out.show = String(setOutlineVisibility(ser({ id: 'branch_left_005', visible: true })));
        // 顶点修改后重绘
        var e2 = byId['product_bottle_complete_000'];
        var poly = [];
        for (var p = 0; p < e2.polygon_outline.length; p++) poly.push(e2.polygon_outline[p]);
        poly[0] = [poly[0][0] + 20, poly[0][1] + 20];
        var mod = { id: e2.id, name: e2.name, category: e2.category, color: '#e6194b', polygon_outline: poly, bbox: e2.bbox, label: e2.id + ' · ' + e2.name };
        out.refresh = String(refreshOutlinePreview(ser({ elements: [mod] })));
        out.pvLayersAfter = pv.artLayers.length;
        out.pvLayerNames = [];
        for (var m = 0; m < pv.artLayers.length; m++) out.pvLayerNames.push(String(pv.artLayers[m].name));
    }
    app.activeDocument = doc;
    out.close = String(closeOutlinePreview());
    return ser(out);
})();
