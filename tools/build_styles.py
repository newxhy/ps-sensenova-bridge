# -*- coding: utf-8 -*-
"""把 SenseNova-Skills 的 catalog-prompts.json 精简成 PS 插件可用的风格库。

来源：https://github.com/OpenSenseNova/SenseNova-Skills
      skills/sn-image-studio/assets/web/catalog-prompts.json （MIT）
筛选：mode=edit 且 category=图片编辑 且未 archived
产出：
  com.sensenova.ps.bridge/styles/catalog-styles.json   精简数据（可读、可给其他工具用）
  com.sensenova.ps.bridge/styles/catalog-styles.js     同内容包成 window.SNB_STYLE_LIB（面板用）
  com.sensenova.ps.bridge/styles/thumb/<id>.webp       宫格缩略图（宽 320）
  com.sensenova.ps.bridge/styles/preview/<id>.webp     详情大图（宽 820）
  com.sensenova.ps.bridge/styles/NOTICE.md             来源与 MIT 许可

用法：
  python tools/build_styles.py            # 构建（缺图会联网下载）
  python tools/build_styles.py --offline  # 只用 tools/source/assets 里已缓存的图
  python tools/build_styles.py --check    # 只校验：JSON 与 JS 是否一致、图片是否齐全
"""
import hashlib
import json
import os
import re
import sys
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "tools", "source", "catalog-prompts.json")
CASE_COPY = os.path.join(ROOT, "tools", "source", "case-copy.js")
CACHE = os.path.join(ROOT, "tools", "source", "assets")
OUT = os.path.join(ROOT, "com.sensenova.ps.bridge", "styles")
RAW = ("https://raw.githubusercontent.com/OpenSenseNova/SenseNova-Skills/main/"
       "skills/sn-image-studio/assets/web/")

ROLE_EN = {
    "需要改编的原始照片": "Original photo to adapt",
    "中央主图": "Main photo in the center",
    "横向辅助照片": "Supporting landscape photo",
    "竖向辅助照片": "Supporting portrait photo",
    "补充参考图": "Additional reference image",
    "原始摄影照片：上半区保留原照，下半区使用同一照片进行纸雕重构":
        "Original photograph: keep the photo in the top half, rebuild the same photo as paper sculpture in the bottom half",
}

# 常见画幅：算出来的比例能对上就用这个写法，对不上就按 1.32:1 这样写
SNAP = [(1, 1), (4, 3), (3, 4), (3, 2), (2, 3), (16, 9), (9, 16), (8, 5), (5, 8),
        (5, 4), (4, 5), (4, 7), (7, 4), (2, 1), (1, 2), (5, 3), (3, 5), (5, 7), (7, 5)]


def ratio_label(w, h):
    r = w / h
    best, err = None, 9e9
    for a, b in SNAP:
        e = abs((a / b) / r - 1)
        if e < err:
            best, err = (a, b), e
    if err <= 0.02:
        return "%d:%d" % best
    return "%.2f:1" % r


def english_names():
    """从上游 case-copy.js 里取每个 id 的英文名（格式稳定，失败就返回空表）。"""
    try:
        txt = open(CASE_COPY, encoding="utf-8").read()
    except OSError:
        return {}
    out = {}
    for m in re.finditer(r"'([A-Za-z0-9\-]+)'\s*:\s*\{(.*?)\}\s*,", txt, re.S):
        name = re.search(r'name:\s*"([^"]*)"', m.group(2))
        if name:
            out[m.group(1)] = name.group(1)
    return out


def fetch(name, offline=False):
    os.makedirs(CACHE, exist_ok=True)
    dst = os.path.join(CACHE, name)
    if os.path.exists(dst) and os.path.getsize(dst) > 0:
        return dst
    if offline:
        raise SystemExit("缺少缓存图片：%s（去掉 --offline 重跑）" % name)
    url = RAW + "assets/" + name
    req = urllib.request.Request(url, headers={"User-Agent": "ps-sensenova-bridge-build"})
    data = urllib.request.urlopen(req, timeout=90).read()
    with open(dst, "wb") as f:
        f.write(data)
    print("  ↓ %-32s %6.1f KB" % (name, len(data) / 1024))
    return dst


def resize(src, dst, max_w, quality):
    from PIL import Image
    im = Image.open(src)
    im.load()
    if im.mode not in ("RGB", "RGBA"):
        im = im.convert("RGB")
    if im.width > max_w:
        h = max(1, round(im.height * max_w / im.width))
        im = im.resize((max_w, h), Image.LANCZOS)
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    im.save(dst, "WEBP", quality=quality, method=6)


def build(offline=False):
    raw = open(SRC, "rb").read()
    sha = hashlib.sha256(raw).hexdigest()
    doc = json.loads(raw.decode("utf-8"))
    en = english_names()

    picked = []
    skipped = []
    for cid, t in doc["templates"].items():
        if t.get("mode") != "edit" or t.get("category") != "图片编辑":
            continue
        if t.get("archived"):
            skipped.append((cid, t.get("name"), "archived"))
            continue
        picked.append((cid, t))

    # 自建模板（用户提供，放在最前面）：图片在 tools/source/custom/<id>.png，缺图就留空、面板显示占位
    custom = []
    cp = os.path.join(ROOT, "tools", "source", "custom-styles.json")
    if os.path.exists(cp):
        custom = json.load(open(cp, encoding="utf-8")).get("styles", [])

    styles = []
    missing_prev = []
    for c in custom:
        item = dict(c)
        item.setdefault("mode", "generate")
        item.setdefault("needs", 0)
        item.setdefault("roles", [])
        src_img = None
        for ext in (".png", ".webp", ".jpg", ".jpeg"):
            cand = os.path.join(ROOT, "tools", "source", "custom", c["id"] + ext)
            if os.path.exists(cand):
                src_img = cand
                break
        if src_img:
            resize(src_img, os.path.join(OUT, "thumb", c["id"] + ".webp"), 320, 78)
            resize(src_img, os.path.join(OUT, "preview", c["id"] + ".webp"), 680, 78)
            item["thumb"] = "styles/thumb/%s.webp" % c["id"]
            item["preview"] = "styles/preview/%s.webp" % c["id"]
        else:
            item["thumb"] = ""
            item["preview"] = ""
            missing_prev.append(c["id"])
        styles.append(item)

    for cid, t in picked:
        name = t["name"]
        name_en = en.get(cid, name)
        prev_name = os.path.basename(t["preview"])
        src_img = fetch(prev_name, offline)
        resize(src_img, os.path.join(OUT, "thumb", cid + ".webp"), 320, 78)
        resize(src_img, os.path.join(OUT, "preview", cid + ".webp"), 680, 78)

        roles = [{"zh": r, "en": ROLE_EN.get(r, r)} for r in (t["recipe"].get("inputRoles") or [])]
        styles.append({
            "id": cid,
            "name": name,
            "nameEn": name_en,
            "category": "图片编辑",
            "mode": "edit",
            "ratio": ratio_label(t["width"], t["height"]),
            "w": t["width"],
            "h": t["height"],
            "needs": t.get("requiredInputs") or 1,
            "roles": roles,
            "style": t["style"],
            "styleEn": name_en + ". Use the preview and template as references, then adapt the subject, "
                                 "content, and visual treatment to your brief.",
            "suggestion": t["suggestion"],
            "suggestionEn": "Apply this style to my uploaded photo",
            "effect": t["recipe"].get("effect") or "",
            "preserve": t["recipe"].get("preserve") or [],
            "editable": t["recipe"].get("editable") or [],
            "checks": t["recipe"].get("checks") or [],
            "preservedText": (t.get("promptLocalization") or {}).get("preservedText") or [],
            "prompt": t["originalPrompt"],
            "promptEn": (t.get("promptLocales") or {}).get("en") or "",
            "thumb": "styles/thumb/%s.webp" % cid,
            "preview": "styles/preview/%s.webp" % cid,
            "beforeLabel": t.get("beforeLabel") or "",
        })

    lib = {
        "version": 1,
        "generated": "2026-12-23",
        "source": {
            "repo": "https://github.com/OpenSenseNova/SenseNova-Skills",
            "path": "skills/sn-image-studio/assets/web/catalog-prompts.json",
            "catalogVersion": doc.get("version"),
            "sha256": sha,
            "license": "MIT",
        },
        "count": len(styles),
        "skipped": [{"id": c, "name": n, "why": w} for c, n, w in skipped],
        "styles": styles,
    }

    os.makedirs(OUT, exist_ok=True)
    data = json.dumps(lib, ensure_ascii=False, indent=1)
    with open(os.path.join(OUT, "catalog-styles.json"), "w", encoding="utf-8", newline="\n") as f:
        f.write(data + "\n")
    header = ("/* 自动生成，别手改：python tools/build_styles.py\n"
              "   数据来自 SenseNova-Skills catalog-prompts.json（MIT），sha256 %s */\n" % sha[:16])
    with open(os.path.join(OUT, "catalog-styles.js"), "w", encoding="utf-8", newline="\n") as f:
        f.write(header + "window.SNB_STYLE_LIB = " + data + ";\n")
    write_notice(sha, len(styles))

    thumbs = [os.path.join(OUT, s["thumb"].split("/", 1)[1]) for s in styles if s.get("thumb")]
    prevs = [os.path.join(OUT, s["preview"].split("/", 1)[1]) for s in styles if s.get("preview")]
    size = sum(os.path.getsize(p) for p in thumbs + prevs)
    print("\n风格 %d 个（跳过 %d：%s）" % (
        len(styles), len(skipped), ", ".join("%s %s" % (n, w) for _, n, w in skipped) or "无"))
    print("图片 %d 张，共 %.2f MB（thumb %.0f KB / preview %.0f KB 平均）" % (
        len(thumbs) + len(prevs), size / 1048576,
        sum(os.path.getsize(p) for p in thumbs) / len(thumbs) / 1024,
        sum(os.path.getsize(p) for p in prevs) / len(prevs) / 1024))
    print("  其中自建 %d、上游 %d" % (len(custom), len(picked)))
    if missing_prev:
        print("  ! 缺预览图（面板显示占位）：%s" % ", ".join(missing_prev))
    print("JSON %.0f KB" % (os.path.getsize(os.path.join(OUT, "catalog-styles.json")) / 1024))
    check()


def write_notice(sha, count):
    lic = ""
    try:
        req = urllib.request.Request(
            "https://raw.githubusercontent.com/OpenSenseNova/SenseNova-Skills/main/LICENSE",
            headers={"User-Agent": "ps-sensenova-bridge-build"})
        lic = urllib.request.urlopen(req, timeout=30).read().decode("utf-8", "replace")
    except Exception as e:  # 没网就用固定文案，不阻塞构建
        print("  ! 取 LICENSE 失败（%s），用内置文案" % e)
        lic = ("MIT License\n\nCopyright (c) SenseNova-Skills contributors\n\n"
               "Permission is hereby granted, free of charge, to any person obtaining a copy of this software "
               "and associated documentation files (the \"Software\"), to deal in the Software without "
               "restriction, including without limitation the rights to use, copy, modify, merge, publish, "
               "distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the "
               "Software is furnished to do so, subject to the following conditions:\n\n"
               "The above copyright notice and this permission notice shall be included in all copies or "
               "substantial portions of the Software.\n")
    body = (
        "# 风格样式库来源\n\n"
        "本目录下的风格提示词与预览图来自 **SenseNova-Skills** 项目的图像工作台：\n\n"
        "- 仓库：<https://github.com/OpenSenseNova/SenseNova-Skills>\n"
        "- 文件：`skills/sn-image-studio/assets/web/catalog-prompts.json`（catalog version 2）\n"
        "- 源文件 sha256：`%s`\n"
        "- 收录：%d 个「图片编辑」模板（已排除 archived）\n"
        "- 另有 18 个「电商主图」文生图模板为用户提供，预览图由本项目用 AI 生成，不属上游资产\n"
        "- 许可：MIT（全文见下）\n\n"
        "预览图仅做了等比缩小与 WebP 重编码，提示词原样保留。\n\n"
        "## MIT License\n\n```\n%s\n```\n" % (sha, count, lic.strip())
    )
    with open(os.path.join(OUT, "NOTICE.md"), "w", encoding="utf-8", newline="\n") as f:
        f.write(body)


def check():
    """校验：JSON 与 JS 内容一致、每个风格的两张图都在、必填字段齐全。"""
    jp = os.path.join(OUT, "catalog-styles.json")
    lib = json.load(open(jp, encoding="utf-8"))
    js = open(os.path.join(OUT, "catalog-styles.js"), encoding="utf-8").read()
    body = js.split("window.SNB_STYLE_LIB = ", 1)[1].rsplit(";", 1)[0]
    assert json.loads(body) == lib, "catalog-styles.js 与 json 不一致"
    assert lib["count"] == len(lib["styles"]), "count 与条目数不一致"
    ids = [s["id"] for s in lib["styles"]]
    assert len(ids) == len(set(ids)), "id 重复"
    bad = []
    for s in lib["styles"]:
        for k in ("id", "name", "nameEn", "ratio", "prompt", "needs", "roles", "mode"):
            if s.get(k) in (None, ""):
                bad.append("%s 缺 %s" % (s["id"], k))
        if s.get("mode") == "edit" and not s.get("promptEn"):
            bad.append("%s 编辑模板缺英文提示词" % s["id"])
        for key in ("thumb", "preview"):
            if s.get(key) and not os.path.exists(os.path.join(ROOT, "com.sensenova.ps.bridge", s[key])):
                bad.append("%s 缺图 %s" % (s["id"], s[key]))
    assert not bad, "校验失败：\n" + "\n".join(bad[:20])
    print("校验通过：%d 个风格，JSON/JS 一致，缩略图与预览图齐全" % len(ids))
    return lib


if __name__ == "__main__":
    if "--check" in sys.argv:
        check()
    else:
        build(offline="--offline" in sys.argv)