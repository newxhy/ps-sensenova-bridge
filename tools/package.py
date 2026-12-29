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


def main():
    v = version()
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
