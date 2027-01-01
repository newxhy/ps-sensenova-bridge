# -*- coding: utf-8 -*-
"""
biref_segment.py —— 图像到图层统一本地服务（v0.16.4）

一个端口同时提供多个引擎：
  POST /segment     BiRefNet-lite 像素级主体蒙版（替代 VLM 手画多边形）
  POST /background  U1.6 Lite 免费 API 背景重建（clean 干净底 / scene 去叠加层场景底）
  POST /shadow      v0.17 产品 alpha → 接触阴影 RGBA（按主光向偏移 + 模糊）
  POST /blend_diff  v0.17 融合图差分 → 仅阴影/光效 RGBA 层

启动：双击 start_biref.cmd，或 python biref_segment.py [port]   默认 127.0.0.1:17862
"""
import os
import sys
import io
import json
import time
import base64
import threading
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler

import numpy as np
import requests
import torch
from PIL import Image, ImageFilter
from torchvision import transforms

os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
from transformers import AutoModelForImageSegmentation

MODEL_ID = "ZhengPeng7/BiRefNet_lite"
U1_MODEL = "sensenova-u1.6-lite"
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 17862

_tf = transforms.Compose([
    transforms.Resize((1024, 1024)),
    transforms.ToTensor(),
    transforms.Normalize([0.485, 0.456, 0.406], [0.229, 0.224, 0.225]),
])

_model = None
_device = None
_lock = threading.Lock()


def get_model():
    global _model, _device
    if _model is None:
        with _lock:
            if _model is None:
                use_cuda = torch.cuda.is_available()
                if use_cuda:
                    try:
                        m = AutoModelForImageSegmentation.from_pretrained(
                            MODEL_ID, trust_remote_code=True).to("cuda").half().eval()
                        _ = m(_tf(Image.new("RGB", (64, 64))).unsqueeze(0).half().cuda())
                        _model, _device = m, "cuda"
                    except Exception:
                        _model = None
                if _model is None:
                    m = AutoModelForImageSegmentation.from_pretrained(
                        MODEL_ID, trust_remote_code=True)
                    _model, _device = m.to("cpu").float().eval(), "cpu"
    return _model, _device


@torch.no_grad()
def _infer(pil):
    m, dev = get_model()
    dt = torch.float16 if dev == "cuda" else torch.float32
    x = _tf(pil).unsqueeze(0).to(dev, dt)
    p = m(x)[-1].sigmoid()
    p = torch.nn.functional.interpolate(
        p, size=(pil.height, pil.width), mode="bilinear", align_corners=False)[0, 0]
    return p.cpu().numpy().astype(np.float32)


def _bbox_pixels(bbox, W, H):
    return (max(0, int(round(bbox[0] / 1000.0 * W))),
            max(0, int(round(bbox[1] / 1000.0 * H))),
            min(W, int(round(bbox[2] / 1000.0 * W))),
            min(H, int(round(bbox[3] / 1000.0 * H))))


def segment(pil, bbox=None, mode="intersect", feather=0, target=None):
    """返回 0..255 uint8 alpha，尺寸为 target=(W,H) 或 pil.size。"""
    W, H = pil.size
    t0 = time.time()
    if mode == "rect" and bbox:
        # 文字 / 纯色形状 / 显著性模型失效时的原像素矩形兜底
        x0, y0, x1, y1 = _bbox_pixels(bbox, W, H)
        keep = np.zeros((H, W), dtype=np.uint8)
        keep[y0:y1, x0:x1] = 255
        alpha = keep.astype(np.float32) / 255.0
        if feather > 0:
            alpha = np.asarray(Image.fromarray(keep).filter(
                ImageFilter.GaussianBlur(radius=feather)), dtype=np.float32) / 255.0
        a8 = Image.fromarray(np.clip(alpha * 255, 0, 255).astype(np.uint8), "L")
        if target and tuple(target) != a8.size:
            a8 = a8.resize((int(target[0]), int(target[1])), Image.BILINEAR)
        return np.asarray(a8, dtype=np.uint8), (time.time() - t0) * 1000
    if mode == "roi" and bbox:
        x0, y0, x1, y1 = _bbox_pixels(bbox, W, H)
        cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
        half = max(x1 - x0, y1 - y0) / 2 + int(0.08 * max(x1 - x0, y1 - y0))
        rx0, ry0 = max(0, int(cx - half)), max(0, int(cy - half))
        rx1, ry1 = min(W, int(cx + half)), min(H, int(cy + half))
        sub = _infer(pil.crop((rx0, ry0, rx1, ry1)))
        alpha = np.zeros((H, W), dtype=np.float32)
        alpha[ry0:ry1, rx0:rx1] = sub
    else:
        alpha = _infer(pil)
        if mode == "intersect" and bbox:
            x0, y0, x1, y1 = _bbox_pixels(bbox, W, H)
            keep = np.zeros((H, W), dtype=np.float32)
            keep[y0:y1, x0:x1] = 1.0
            keep_img = Image.fromarray((keep * 255).astype(np.uint8)).filter(
                ImageFilter.GaussianBlur(radius=4))
            alpha *= np.asarray(keep_img, dtype=np.float32) / 255.0
    if feather > 0:
        alpha = np.asarray(Image.fromarray((alpha * 255).astype(np.uint8)).filter(
            ImageFilter.GaussianBlur(radius=feather)), dtype=np.float32) / 255.0
    a8 = Image.fromarray(np.clip(alpha * 255, 0, 255).astype(np.uint8), "L")
    if target and tuple(target) != a8.size:
        a8 = a8.resize((int(target[0]), int(target[1])), Image.BILINEAR)
    return np.asarray(a8, dtype=np.uint8), (time.time() - t0) * 1000


def load_u1_cred():
    p = os.path.expanduser("~/.workbuddy/models.json")
    d = json.load(open(p, encoding="utf-8"))
    found = None

    def walk(x):
        nonlocal found
        if isinstance(x, dict):
            if "sensenova-u1.6-lite" in str(x.get("id", "")) and x.get("apiKey"):
                found = (x["url"], x["apiKey"])
            for v in x.values():
                walk(v)
        elif isinstance(x, list):
            for v in x:
                walk(v)

    walk(d)
    if not found:
        raise RuntimeError("models.json 未找到 sensenova-u1.6-lite 凭据")
    base = found[0].rstrip("/")
    if base.endswith("/v1"):
        base = base[:-3]
    return base, found[1]


def legal_size(w, h):
    cw = max(512, min(4096, round(w / 32) * 32))
    ch = max(512, min(4096, round(h / 32) * 32))
    if cw / ch > 3:
        cw = ch * 3
    if ch / cw > 3:
        ch = cw * 3
    return "%dx%d" % (cw, ch)


def erase_text_boxes(bg, boxes):
    """U1.6 常擦不干净小字：按识别到的文字 bbox，只把「明显偏离周围底色的像素」inpaint 掉。
    boxes 为千分比 [x0,y0,x1,y1]；不动背景渐变，也不碰主体（空背景档主体本来就不在底图里）。"""
    import cv2
    arr = np.asarray(bg.convert("RGB"))
    H, W = arr.shape[:2]
    out = arr.copy()
    mask_all = np.zeros((H, W), np.uint8)
    for bx in boxes or []:
        try:
            x0, y0, x1, y1 = [int(v) for v in bx[:4]]
            x0 = max(0, int(x0 / 1000 * W) - 4); y0 = max(0, int(y0 / 1000 * H) - 4)
            x1 = min(W, int(x1 / 1000 * W) + 4); y1 = min(H, int(y1 / 1000 * H) + 4)
            if x1 - x0 < 4 or y1 - y0 < 4:
                continue
            # 取矩形外一圈的中位色作为该处底色参考
            ring = []
            if y0 > 10: ring.append(arr[y0-10:y0, x0:x1])
            if y1 < H-10: ring.append(arr[y1:y1+10, x0:x1])
            if x0 > 10: ring.append(arr[y0:y1, x0-10:x0])
            if x1 < W-10: ring.append(arr[y0:y1, x1:x1+10])
            if not ring:
                continue
            ref = np.median(np.concatenate([r.reshape(-1, 3) for r in ring]), axis=0)
            roi = arr[y0:y1, x0:x1].astype(np.int16)
            diff = np.abs(roi - ref).max(axis=2)
            hit = (diff > 22).astype(np.uint8) * 255
            hit = cv2.dilate(hit, np.ones((3, 3), np.uint8), iterations=1)
            mask_all[y0:y1, x0:x1] = np.maximum(mask_all[y0:y1, x0:x1], hit)
        except Exception:
            continue
    if mask_all.any():
        out = cv2.inpaint(out, mask_all, 5, cv2.INPAINT_TELEA)
    return Image.fromarray(out)


def keep_display_boxes(bg, src, boxes):
    """主视觉/背景大字（POP / THE MOMENT / 手写毛笔字等）不建活字也不单独拆层：
    按 bbox 从原图取原像素笔画，回贴到 U1.6 空底上，让它成为背景层的一部分。
    VLM 的 bbox 常有几十像素偏移，所以先在扩展窗口内用「原图自身的高对比笔画」
    重新求一个紧框，再把紧框内的原图像素整块羽化贴回 U1.6 空底。
    不做连通域/颜色类别筛选（会把深蓝斜切光影误判成笔画或漏掉字母），
    因此白字、下划线、图标与光影全是零漂移原像素，且与空底之间没有硬矩形边界。"""
    if not boxes:
        return bg
    W, H = bg.size
    src2 = src.convert("RGB")
    if src2.size != bg.size:
        src2 = src2.resize(bg.size, Image.LANCZOS)
    s = np.asarray(src2).astype(np.int16)
    out = np.asarray(bg.convert("RGB")).copy()
    for bx in boxes:
        try:
            x0, y0, x1, y1 = [int(v) for v in bx[:4]]
            x0 = max(0, int(x0 / 1000 * W)); y0 = max(0, int(y0 / 1000 * H))
            x1 = min(W, int(x1 / 1000 * W)); y1 = min(H, int(y1 / 1000 * H))
            bw, bh = x1 - x0, y1 - y0
            if bw < 4 or bh < 4:
                continue
            px, py = max(40, int(bw * 0.3)), max(60, int(bh * 1.0))
            ax, ay, bx2, by2 = max(0, x0 - px), max(0, y0 - py), min(W, x1 + px), min(H, y1 + py)
            roi = s[ay:by2, ax:bx2]
            ref = np.median(roi.reshape(-1, 3), axis=0)
            hit = np.abs(roi - ref).max(axis=2) > 100
            ys, xs = np.where(hit)
            if len(xs) < 50:
                cx0, cy0, cx1, cy1 = x0, y0, x1, y1
            else:
                qx0, qx1 = np.percentile(xs, [1, 99]); qy0, qy1 = np.percentile(ys, [1, 99])
                cx0, cy0 = ax + int(qx0) - 6, ay + int(qy0) - 6
                cx1, cy1 = ax + int(qx1) + 7, ay + int(qy1) + 7
                # 紧框不许暴涨，避免把相邻图标/瓶子拉进背景层
                maxw, maxh = int(bw * 1.5), int(bh * 2.0)
                mx, my = (cx0 + cx1) // 2, (cy0 + cy1) // 2
                if cx1 - cx0 > maxw: cx0, cx1 = mx - maxw // 2, mx + maxw // 2
                if cy1 - cy0 > maxh: cy0, cy1 = my - maxh // 2, my + maxh // 2
                cx0, cy0, cx1, cy1 = max(0, cx0), max(0, cy0), min(W, cx1), min(H, cy1)
            h, w = cy1 - cy0, cx1 - cx0
            if w < 4 or h < 4:
                continue
            gy, gx = np.mgrid[0:h, 0:w]
            dist = np.minimum.reduce([gx, w - 1 - gx, gy, h - 1 - gy]).astype(np.float32)
            feather = max(4, min(12, min(w, h) // 8))
            m = np.clip(dist / feather, 0, 1)[:, :, None]
            sr = s[cy0:cy1, cx0:cx1].astype(np.float32)
            dst = out[cy0:cy1, cx0:cx1].astype(np.float32)
            out[cy0:cy1, cx0:cx1] = (sr * m + dst * (1 - m)).astype(np.uint8)
        except Exception:
            continue
    return Image.fromarray(out)


def rebuild_background(pil, mode="clean", hint="", target=None):
    base, key = load_u1_cred()
    buf = io.BytesIO()
    pil.save(buf, format="JPEG", quality=94)
    media = "image/jpeg"
    if mode == "clean":
        # 注意：不要在这里列举 sky / mountains / grass 等具体场景名词，
        # U1.6 会把举例当成目标内容，给纯色底海报凭空补出蓝天草地山景。
        prompt = (
            "Remove the main subject AND every overlay from this image: remove the person/model/product, "
            "and remove ALL text, headlines, titles, paragraphs, captions, logo, barcode and watermark. "
            "Output ONLY the original empty background. Fill every area that was covered by extending "
            "the SAME background already visible around it: identical solid color or paper/wall texture, "
            "the same gradient, soft shadows, lighting and color temperature. "
            "Do NOT invent or add any new scenery, landscape, objects, sky, clouds, mountains, grass, "
            "furniture, patterns or decorations. Do not change camera angle, perspective or composition. "
            "The result must be a clean uniform empty backdrop: no people, no product, no text, "
            "no letters, no watermark, no ghost silhouettes, no halos, no residual shadows of "
            "the removed objects."
        )
    else:
        prompt = (
            "Edit this image by removing ONLY these later-added overlay elements: " +
            (hint or "the product, logo and text overlays") +
            ". KEEP EVERYTHING ELSE EXACTLY AS IS: the entire generated scene including background, "
            "walls, light beams, floor reflections, decorative objects and shadows. "
            "Seamlessly inpaint and complete any hidden parts, matching original perspective, lighting and texture. "
            "No removed overlay objects, no added text, no watermark."
        )
    body = {
        "model": U1_MODEL, "prompt": prompt, "n": 1, "watermark": False,
        "prompt_extend": False, "response_format": "b64_json",
        "size": legal_size(pil.width, pil.height),
        "images": [{"image_url": "data:" + media + ";base64," +
                    base64.b64encode(buf.getvalue()).decode("ascii")}],
    }
    r = requests.post(base + "/v1/images/edits",
                      headers={"Authorization": "Bearer " + key,
                               "Content-Type": "application/json"},
                      json=body, timeout=180)
    if not r.ok:
        raise RuntimeError("U1.6 HTTP %d: %s" % (r.status_code, r.text[:400]))
    item = (r.json().get("data") or [None])[0]
    if not item or not item.get("b64_json"):
        raise RuntimeError("U1.6 未返回图片")
    bg = Image.open(io.BytesIO(base64.b64decode(item["b64_json"]))).convert("RGB")
    size = tuple(int(v) for v in target) if target else pil.size
    if bg.size != size:
        bg = bg.resize(size, Image.LANCZOS)
    return bg


def _num_or(v, default):
    """0 是合法数值，不能被 or 默认值顶掉；None/空串/非数字才回退。"""
    if v is None or (isinstance(v, str) and not v.strip()):
        return default
    try:
        return float(v)
    except (TypeError, ValueError):
        return default


def build_shadow(alpha, light="left", strength=55):
    """产品 alpha → 接触阴影 RGBA：按主光向偏移 + 高斯模糊。
    输出只有黑色 + alpha，PS 里设正片叠底并调不透明度即可；不碰产品像素。"""
    import cv2
    a = np.asarray(alpha.convert("L"), dtype=np.float32) / 255.0
    H, W = a.shape
    s = max(0.0, min(100.0, _num_or(strength, 55.0)))
    # 强度 0 = 不要阴影：直接出全透明层，不参与任何偏移/模糊
    if s <= 0.0:
        return Image.fromarray(np.zeros((H, W, 4), dtype=np.uint8), "RGBA")
    dx, dy = 0.0, 4.0
    if light == "left": dx, dy = 14.0, 6.0
    elif light == "right": dx, dy = -14.0, 6.0
    elif light == "top": dx, dy = 0.0, 14.0
    elif light == "back": dx, dy = 0.0, 20.0
    # 强度语义 = 阴影强度（与 scene-kit.shadowParams 一致）：越强 → 偏移越长、模糊越大、越浓
    # 有效偏移 = dx*k / dy*k，k 从 0.6 单调升到 1.2
    k = 0.6 + s / 100.0 * 0.6
    sh = cv2.warpAffine(a, np.float32([[1, 0, dx * k], [0, 1, dy * k]]), (W, H), borderValue=0)
    sh = cv2.GaussianBlur(sh, (0, 0), 6 + s * 0.16)
    # 贴地感：下半部略强，避免整只产品被一圈均匀黑晕包住
    yy = np.linspace(0.72, 1.0, H, dtype=np.float32)[:, None]
    sh = np.clip(sh * yy * (0.6 + s / 100.0 * 0.7), 0, 1)
    a8 = (sh * 255).astype(np.uint8)
    black = np.zeros((H, W, 3), dtype=np.uint8)
    return Image.fromarray(np.dstack([black, a8]), "RGBA")


def blend_diff(composite, fused, mode="all"):
    """AI 融合图 vs 原合成图的差分 → 仅阴影/光效 RGBA 层（ComfyUI_LayerStyle 差分思路）。
    mode=shadow 只保留变暗部分（接触阴影 / AO），便于设计师随时开关对比。"""
    import cv2
    a = np.asarray(Image.open(composite).convert("RGB")).astype(np.int16)
    b = np.asarray(Image.open(fused).convert("RGB")).astype(np.int16)
    if b.shape != a.shape:
        b = cv2.resize(b.astype(np.float32), (a.shape[1], a.shape[0])).astype(np.int16)
    if mode == "shadow":
        d = np.clip(a.mean(axis=2) - b.mean(axis=2), 0, 255)
    else:
        d = np.abs(b - a).max(axis=2)
    d = cv2.GaussianBlur(d.astype(np.uint8), (0, 0), 1)
    rgb = np.clip(b, 0, 255).astype(np.uint8)
    return Image.fromarray(np.dstack([rgb, d]), "RGBA")


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def _send(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path.startswith("/health"):
            _, dev = get_model()
            self._send({"ok": True, "device": dev, "model": MODEL_ID})
        else:
            self._send({"ok": False, "msg": "not found"}, 404)

    def do_POST(self):
        try:
            n = int(self.headers.get("Content-Length", "0"))
            req = json.loads(self.rfile.read(n).decode("utf-8"))
            target = req.get("target_size")
            if target and len(target) == 2:
                target = (int(target[0]), int(target[1]))
            else:
                target = None

            # v0.17 模块一：产品 alpha → 接触阴影层（不吃真实商品像素）
            if self.path.startswith("/shadow"):
                ap = req.get("alpha")
                if ap and os.path.exists(ap):
                    alpha = Image.open(ap).convert("L")
                else:
                    s0 = req.get("image")
                    if not s0 or not os.path.exists(s0):
                        raise ValueError("shadow 需要 alpha 或 image")
                    a8, _ = segment(Image.open(s0).convert("RGB"), None, "full", 0, None)
                    alpha = Image.fromarray(a8, "L")
                if target:
                    alpha = alpha.resize(target, Image.LANCZOS)
                sh = build_shadow(alpha, req.get("light_direction") or "left",
                                  _num_or(req.get("strength"), 55.0))
                out = req.get("out_shadow") or "snb_shadow_%d.png" % int(time.time() * 1000)
                os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
                sh.save(out)
                self._send({"ok": True, "out_shadow": out, "width": sh.width, "height": sh.height})
                return

            # v0.17 模块二预备：融合差分 → 仅阴影/光效 RGBA 层
            if self.path.startswith("/blend_diff"):
                c, f = req.get("composite"), req.get("fused")
                if not c or not f or not os.path.exists(c) or not os.path.exists(f):
                    raise ValueError("composite / fused 不存在")
                d = blend_diff(c, f, req.get("diff_mode") or "all")
                out = req.get("out_diff") or "snb_diff_%d.png" % int(time.time() * 1000)
                os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
                d.save(out)
                self._send({"ok": True, "out_diff": out, "width": d.width, "height": d.height})
                return

            src = req.get("image")
            if not src or not os.path.exists(src):
                raise ValueError("image 不存在: " + str(src))
            pil = Image.open(src).convert("RGB")
            if self.path.startswith("/segment"):
                bbox = req.get("bbox")
                bbox = [float(v) for v in bbox] if bbox and len(bbox) == 4 else None
                mode = req.get("mode") or ("intersect" if bbox else "full")
                a8, ms = segment(pil, bbox, mode, float(req.get("feather") or 0), target)
                out = req.get("out_alpha")
                if out:
                    os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
                    Image.fromarray(a8, "L").save(out)
                res = {"ok": True, "out_alpha": out, "width": a8.shape[1],
                       "height": a8.shape[0], "fg_ratio": round(float((a8 > 127).mean()), 4),
                       "ms": round(ms, 1), "mode": mode}
                # PS 侧用「载入选区 = 图层透明度」，需要白色 RGB + alpha 的 RGBA 蒙版层
                if req.get("out_rgba_mask"):
                    white = np.full((a8.shape[0], a8.shape[1], 3), 255, dtype=np.uint8)
                    mp = req["out_rgba_mask"]
                    os.makedirs(os.path.dirname(os.path.abspath(mp)), exist_ok=True)
                    Image.fromarray(np.dstack([white, a8]), "RGBA").save(mp)
                    res["out_rgba_mask"] = mp
                # v0.17 产品配景：原图 RGB + BiRefNet alpha，RGB 一个像素都不重采样
                if req.get("out_rgba_product"):
                    pp = req["out_rgba_product"]
                    os.makedirs(os.path.dirname(os.path.abspath(pp)), exist_ok=True)
                    rgb = np.asarray(pil) if pil.size == (a8.shape[1], a8.shape[0]) \
                        else np.asarray(pil.resize((a8.shape[1], a8.shape[0]), Image.LANCZOS))
                    Image.fromarray(np.dstack([rgb, a8]), "RGBA").save(pp)
                    res["out_rgba_product"] = pp
                self._send(res)
            elif self.path.startswith("/background"):
                bg = rebuild_background(pil, req.get("bg_mode") or "clean",
                                        req.get("hint") or "", target)
                if req.get("erase_boxes"):
                    bg = erase_text_boxes(bg, req["erase_boxes"])
                    if target and bg.size != tuple(int(v) for v in target):
                        bg = bg.resize(tuple(int(v) for v in target), Image.LANCZOS)
                # 大字最后回贴：避免被 erase_boxes 顺手擦掉
                if req.get("keep_boxes"):
                    bg = keep_display_boxes(bg, pil, req["keep_boxes"])
                out = req.get("out_bg") or os.path.splitext(src)[0] + "_bg.png"
                os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
                bg.save(out)
                self._send({"ok": True, "out_bg": out, "width": bg.width, "height": bg.height})
            else:
                self._send({"ok": False, "msg": "not found"}, 404)
        except Exception as e:
            self._send({"ok": False, "msg": "%s: %s" % (type(e).__name__, e)}, 500)


if __name__ == "__main__":
    m, dev = get_model()
    print("BiRefNet-lite ready:", dev, "on 127.0.0.1:%d" % PORT, flush=True)
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
