# -*- coding: utf-8 -*-
"""打发布包：I:\\st\\ps-sensenova-bridge-v<版本>.zip

结构跟以前的 Release 一致：
  ps-sensenova-bridge/
    LICENSE  README.md  安装.bat
    com.sensenova.ps.bridge/**
    docs/**
版本号从 CSXS/manifest.xml 读，避免和面板显示的版本对不上。
"""
import os
import re
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.dirname(ROOT)
EXT = os.path.join(ROOT, "com.sensenova.ps.bridge")


def version():
    xml = open(os.path.join(EXT, "CSXS", "manifest.xml"), encoding="utf-8").read()
    m = re.search(r'ExtensionBundleVersion="([^"]+)"', xml)
    return m.group(1)


def check_versions():
    """manifest / index.html / panel.js 三处版本号必须一致，不一致直接拦下。"""
    v = version()
    html = open(os.path.join(EXT, "index.html"), encoding="utf-8").read()
    m = re.search(r'<span class="ver">v([^<]+)</span>', html)
    v_html = m.group(1) if m else None
    js = open(os.path.join(EXT, "panel.js"), encoding="utf-8").read(600)
    m2 = re.search(r'生图回填 v([0-9][0-9.]*)', js)
    v_js = m2.group(1) if m2 else None
    bad = []
    if v_html != v:
        bad.append("index.html 是 v%s" % v_html)
    if v_js != v:
        bad.append("panel.js 头是 v%s" % v_js)
    if bad:
        raise SystemExit("版本号不一致：manifest = %s，%s" % (v, "；".join(bad)))
    print("版本号一致：%s" % v)
    return v


def main():
    v = check_versions()
    out = os.path.join(OUT_DIR, "ps-sensenova-bridge-v%s.zip" % v)
    files = []
    for name in ("LICENSE", "README.md", "安装.bat"):
        files.append((os.path.join(ROOT, name), name))
    for base, dirs, names in os.walk(EXT):
        dirs[:] = [d for d in dirs if d != "__pycache__"]
        for n in names:
            if n.endswith(".pyc"):
                continue
            full = os.path.join(base, n)
            rel = os.path.relpath(full, ROOT).replace("\\", "/")
            files.append((full, rel))
    docs = os.path.join(ROOT, "docs")
    for n in sorted(os.listdir(docs)):
        full = os.path.join(docs, n)
        if os.path.isfile(full):
            files.append((full, "docs/" + n))

    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for full, rel in files:
            z.write(full, "ps-sensenova-bridge/" + rel)
    size = os.path.getsize(out)
    print("打包 %d 个文件 → %s（%.2f MB）" % (len(files), out, size / 1048576))
    with zipfile.ZipFile(out) as z:
        bad = z.testzip()
        assert bad is None, "zip 校验失败：" + str(bad)
        names = z.namelist()
        assert "ps-sensenova-bridge/com.sensenova.ps.bridge/index.html" in names
        assert any(n.endswith("styles/catalog-styles.js") for n in names)
        assert any(n.endswith("styles/thumb/feishu-case-007.webp") for n in names)
    print("zip 校验通过：入口、风格数据、缩略图都在")


if __name__ == "__main__":
    main()
