# -*- coding: utf-8 -*-
"""
节点：🎯 局部重绘 · 入口（加载 / 框选 / 裁切）
      🧩 局部重绘 · 出口（合成 / 自动差异蒙版）

这一对节点专给「Qwen-Image-2.1 图像编辑工作流」做局部重绘的进出门：

    入口 —— 从原图裁出一块选区，交给中间修图工作流
    中间 —— Qwen 只看到这块小图，编辑更准、显存更省
    出口 —— 把修好的图贴回原图的原位置

数据契约（GULU_EDIT_CTX，Python dict，跨节点一根线传）：
    {
      "image":    原图张量 [B,H,W,C]，
      "bbox":     (x, y, w, h)  源图像素，整数，w == h（锁 1:1），
      "src_size": (W, H)        原图尺寸，
      "size":     s             实际裁切边长（已对齐倍数），
    }
    出口节点靠这个包知道「贴回哪、多大多小」，不需要另接原图/坐标三根线。

尺寸口径（B 口径：任意尺寸 + 对齐，但不做 1024 逆缩放）：
    · 裁切边长向下对齐到「对齐倍数」（默认 64）——Qwen 的 VAE 下采样是 8 的倍数，
      64 对齐最稳，也便于工作流不强制 1024 时做到零缩放。
    · 入口把 s×s 原样交出去；出口把 Qwen 输出 resize 回 s×s（Qwen 若输出同尺寸则等于不缩放）。
    · 不做 1024 强制放大/缩小，避免来回重采样。

合成口径（自动差异蒙版）：
    · 逐像素比「Qwen 输出」与「原选区」，差异超过阈值的才替换，其余保留原图；
    · 蒙版先膨胀 1px 再高斯羽化，避免补丁硬边；
    · 模式可切「全量替换」（整块换掉）；
    · offset(dx,dy) 只改「贴回位置」，不移动混合用的原选区（内容整体平移）。

只做机械图像处理，不改写任何语义；坏输入尽量降级，不因为一格写错整批跑不了。
"""

import base64
import io
import json
import os
import re
import time
from datetime import datetime

import numpy as np
import torch
from PIL import Image, ImageFilter

from .core import (
    load_pil,
    pil_to_tensor,
    resolve_file_path,
    save_temp_preview,
    tensor_to_pil,
)

CATEGORY_EDIT = "GULU工具箱/局部重绘"

# 自定义类型名：入口的「编辑包」输出 → 出口的「编辑包」输入，靠这个名字配对
EDIT_CTX = "GULU_EDIT_CTX"

DEFAULT_ALIGN = 64
MIN_EDGE = 32
MAX_EDGE = 16384

# 自动差异蒙版的默认阈值（0~255 的通道最大差）
DEFAULT_DIFF_THRESHOLD = 8
# 羽化半径上限
MAX_FEATHER = 64

# ---------------------------------------------------------------- 隐藏输入归一

def _hidden_val(v):
    """旧式 hidden 会把值包成 list 再传进来，这里统一拆成裸值。

    见 ComfyUI `execution.get_input_data`：`input_data_all[x] = [value]`。
    """
    if isinstance(v, (list, tuple)):
        return v[0] if len(v) else None
    return v


# ---------------------------------------------------------------- 手动擦除（P3）# 合成模式选「手动擦除」时，出口节点执行到一半会**停下来等人**：
#   1. 先把「Qwen 结果（已缩到选区尺寸）」和「默认差异蒙版」存盘；
#   2. 通过 WebSocket 把 job 信息推给前端，前端弹出擦除界面；
#   3. 后端在本线程里轮询 done.json，用户点确认（写入 mask.png）后继续合成。
# 阻塞期间整个队列暂停 —— 这正是「运行到此节点自动暂停」的语义。
MASK_DIR = "gulu_edit_mask"          # input/gulu_edit_mask/
MASK_WAIT_SEC = 600                  # 等待上限（秒），超时抛错而不是静默出图
MASK_POLL_SEC = 0.25
MASK_KEEP_MAX = 24                   # 目录里最多留多少个文件


# ---------------------------------------------------------------- 通用小工具

def _align_down(v, a):
    """向下取整到 a 的倍数；a<=1 原样返回。"""
    v = int(v)
    a = int(a or 0)
    if a <= 1:
        return max(1, v)
    return max(a, (v // a) * a)


def _clamp(v, lo, hi):
    return max(lo, min(hi, v))


def _parse_box(raw):
    """
    解析框选坐标。接受三种写法，认不出返回 None：
        "100,200,512,512"
        "100 200 512 512"
        {"x":100,"y":200,"w":512,"h":512}
    """
    text = str(raw or "").strip()
    if not text:
        return None
    # JSON 对象
    if text.startswith("{"):
        try:
            o = json.loads(text)
            return (int(o.get("x", 0)), int(o.get("y", 0)),
                    int(o.get("w", 0)), int(o.get("h", 0)))
        except Exception:
            return None
    parts = [p for p in re.split(r"[,\s;]+", text) if p]
    if len(parts) != 4:
        return None
    try:
        return tuple(int(float(p)) for p in parts)
    except ValueError:
        return None


def _resolve_box(W, H, raw, edge, align):
    """
    把「用户填的框 / 边长」解成最终 (x, y, w, h)。

    规则：
        · 框能解析就用它的 x/y/w/h；解析不出则居中放一个最大正方形。
        · edge > 0 时强制正方形边长（向下对齐）；
          edge = 0 时用框自己的宽高，各自向下对齐（支持非正方形比例）。
        · 宽高不允许超过原图，x/y 不允许越界（贴边时自动收进图内）。
    """
    a = max(1, int(align or 1))
    max_w = _align_down(W, a)
    max_h = _align_down(H, a)

    parsed = _parse_box(raw)
    centered = parsed is None
    if parsed:
        px, py, pw, ph = parsed
    else:
        px = py = 0
        pw = ph = 0

    want = int(edge or 0)
    if want > 0:
        # 强制正方形边长
        s = _align_down(max(MIN_EDGE, min(want, max_w, max_h)), a)
        s = max(a, min(s, max_w, max_h))
        w = h = s
    else:
        src_w = pw if pw > 0 else min(W, max_w)
        src_h = ph if ph > 0 else min(H, max_h)
        if centered:
            side = min(W, H)
            src_w = src_h = side
        w = _align_down(max(MIN_EDGE, min(src_w, max_w)), a)
        h = _align_down(max(MIN_EDGE, min(src_h, max_h)), a)
        w = max(a, min(w, max_w))
        h = max(a, min(h, max_h))

    if centered:
        x = max(0, (W - w) // 2)
        y = max(0, (H - h) // 2)
    else:
        x = _clamp(int(px), 0, max(0, W - w))
        y = _clamp(int(py), 0, max(0, H - h))
    return x, y, w, h


def _to_pil_batch_first(image):
    """IMAGE 张量 -> 第一张 PIL。批 >1 时只取第一张并提示。"""
    if image is None:
        raise ValueError("没有输入图像")
    if hasattr(image, "dim") and image.dim() == 3:
        image = image.unsqueeze(0)
    return tensor_to_pil(image[0])


def _mask_to_pil(mask_arr):
    """0~1 浮点蒙版 -> L 通道 PIL（0~255）。"""
    return Image.fromarray(
        np.clip(mask_arr * 255.0, 0, 255).astype(np.uint8), mode="L"
    )


def _color_align(src, ref, strength=0.85, max_shift=12.0, max_ratio=0.15):
    """把 src 的颜色统计（逐通道均值/标准差）向 ref 靠拢。

    为什么需要：Qwen 输出经过 VAE 编解码，几乎总会整体偏亮/偏色。即使蒙版完美，
    贴回边界处也能看出一块「颜色不一样」的补丁。

    做法是 Reinhard 统计迁移的 RGB 版，但**带硬上限**：
        · 均值最多移动 max_shift（默认 12 色阶）
        · 标准差最多变化 ±max_ratio（默认 ±15%）
    这两条上限是必须的 —— 没有它，一旦 Qwen 真把灰背景换成红衣服，
    统计迁移会把新内容硬拉回旧色调，改色反而被抹掉。带上限后只修「小偏色」。

    只调颜色不改形状，因此必须在**算完差异蒙版之后**再套，否则 diff 会被压小。
    """
    try:
        a = np.asarray(src.convert("RGB"), dtype=np.float32)
        b = np.asarray(ref.convert("RGB"), dtype=np.float32)
        if a.shape != b.shape:
            return src
        k = float(max(0.0, min(1.0, strength)))
        if k <= 0:
            return src
        pa = a.reshape(-1, 3)
        pb = b.reshape(-1, 3)
        ma, sa = pa.mean(axis=0), pa.std(axis=0) + 1e-6
        mb, sb = pb.mean(axis=0), pb.std(axis=0) + 1e-6

        shift = np.clip(mb - ma, -float(max_shift), float(max_shift))
        ratio = np.clip(sb / sa, 1.0 - float(max_ratio), 1.0 + float(max_ratio))

        s_t = sa * (1.0 + (ratio - 1.0) * k)
        m_t = ma + shift * k
        out = (a - ma) / sa * s_t + m_t
        return Image.fromarray(np.clip(out, 0.0, 255.0).astype(np.uint8), "RGB")
    except Exception as e:
        print("[GULU局部重绘] 色彩对齐失败（按原样使用）：%s" % e)
        return src


# ---------------------------------------------------------------- 入口节点

# ---------------------------------------------------------------- HTTP 路由

# 前端框选要在「运行之前」就看到原图，所以按路径现读现出。
# 只喂 ComfyUI 能解析的路径（绝对路径 / input 目录 / 根目录相对），读不到返回 404。
PREVIEW_MAX_EDGE = 1600     # 框选预览缩到这个边长以内，坐标仍按原图算


# ---------------------------------------------------------------- 最近一次合成预览
# 为什么需要：ComfyUI 缓存命中时不会重发 executed 事件，刷新浏览器更是收不到，
# 出口节点上的合成图就永远是空的。这里把「最近一次合成预览」落到 input 目录，
# 前端刷新/重开工作流时读它恢复显示，不必为了看一眼结果再跑一遍。
# ★ 用 input 而不是 temp：ComfyUI 重启可能清理 temp 目录，input 里的归档才跨重启可见。

COMP_KEEP_DIR = "gulu_edit_comp"     # input/gulu_edit_comp/
COMP_KEEP_MAX = 8                    # 只留最近 8 张，避免堆积


def _comp_last_file():
    try:
        import folder_paths
        base = folder_paths.get_input_directory()
    except Exception:
        import tempfile
        base = tempfile.gettempdir()
    try:
        os.makedirs(base, exist_ok=True)
    except Exception:
        pass
    return os.path.join(base, "gulu_edit_last_comp.json")


def _prune_keep(base, keep):
    try:
        files = [os.path.join(base, f) for f in os.listdir(base)
                 if f.lower().endswith(".jpg") and f.startswith("gulu_edit_comp_")]
        files.sort(key=os.path.getmtime, reverse=True)
        for p in files[int(keep):]:
            try:
                os.remove(p)
            except Exception:
                pass
    except Exception:
        pass


def _save_keep(pil, prefix="gulu_edit_comp"):
    """把预览图归档到 input/gulu_edit_comp/，返回 {filename, subfolder, type} 或 None。"""
    try:
        import folder_paths
        base = os.path.join(folder_paths.get_input_directory(), COMP_KEEP_DIR)
    except Exception:
        return None
    try:
        from datetime import datetime
        os.makedirs(base, exist_ok=True)
        pv = pil.copy()
        pv.thumbnail((PREVIEW_MAX_EDGE, PREVIEW_MAX_EDGE))
        if pv.mode != "RGB":
            pv = pv.convert("RGB")
        stamp = datetime.now().strftime("%Y%m%d_%H%M%S_%f")[:-3]
        name = "%s_%s.jpg" % (prefix, stamp)
        pv.save(os.path.join(base, name), "JPEG", quality=88)
        _prune_keep(base, COMP_KEEP_MAX)
        return {"filename": name, "subfolder": COMP_KEEP_DIR, "type": "input"}
    except Exception as e:
        print("[GULU工具箱] 合成预览归档失败（不影响处理）：%s" % e)
        return None


def _save_comp_last(keep, width, height):
    """记录最近一次合成预览。失败只打印，绝不打断出图。"""
    try:
        if not (keep and keep.get("filename")):
            return
        with open(_comp_last_file(), "w", encoding="utf-8") as f:
            json.dump({
                "filename": str(keep["filename"]),
                "subfolder": str(keep.get("subfolder") or ""),
                "type": str(keep.get("type") or "input"),
                "width": int(width),
                "height": int(height),
            }, f)
    except Exception as e:
        print("[GULU工具箱] 合成预览记录失败（不影响处理）：%s" % e)


def _load_comp_last():
    try:
        with open(_comp_last_file(), "r", encoding="utf-8") as f:
            rec = json.load(f)
        if isinstance(rec, dict) and rec.get("filename"):
            return rec
    except Exception:
        pass
    return None


# ---------------------------------------------------------------- 手动擦除的 job 存取

def _mask_base():
    try:
        import folder_paths
        base = os.path.join(folder_paths.get_input_directory(), MASK_DIR)
    except Exception:
        import tempfile
        base = os.path.join(tempfile.gettempdir(), MASK_DIR)
    try:
        os.makedirs(base, exist_ok=True)
    except Exception:
        pass
    return base


def _mask_paths(job):
    d = _mask_base()
    return {
        "dir": d,
        "candidate": os.path.join(d, "%s_candidate.png" % job),
        "mask0": os.path.join(d, "%s_mask0.png" % job),
        "mask": os.path.join(d, "%s_mask.png" % job),
        "done": os.path.join(d, "%s_done.json" % job),
        "meta": os.path.join(d, "%s_meta.json" % job),
        "waiting": os.path.join(d, "waiting_%s.json" % job),   # 刷新后前端据此找回
    }


def _mask_prune():
    """按 mtime 只留最近 MASK_KEEP_MAX 个文件，避免目录无限增长。"""
    try:
        d = _mask_base()
        files = [os.path.join(d, f) for f in os.listdir(d)]
        files = [p for p in files if os.path.isfile(p)]
        files.sort(key=os.path.getmtime, reverse=True)
        for p in files[MASK_KEEP_MAX:]:
            try:
                os.remove(p)
            except Exception:
                pass
    except Exception:
        pass


def _mask_prepare(job, new, base_mask, meta):
    """把候选图 + 默认蒙版落盘，并写 waiting 记录（刷新浏览器后也能找回）。"""
    p = _mask_paths(job)
    try:
        new.convert("RGB").save(p["candidate"], "PNG")
        _mask_to_pil(np.asarray(base_mask, dtype=np.float32) / 255.0).save(p["mask0"], "PNG")
        info = dict(meta)
        info.update({
            "job": job,
            "subfolder": MASK_DIR,
            "candidate": os.path.basename(p["candidate"]),
            "base_mask": os.path.basename(p["mask0"]),
            "type": "input",
        })
        with open(p["meta"], "w", encoding="utf-8") as f:
            json.dump(info, f, ensure_ascii=False)
        with open(p["waiting"], "w", encoding="utf-8") as f:
            json.dump(info, f, ensure_ascii=False)
        return info
    except Exception as e:
        print("[GULU局部重绘] 手动擦除准备失败（退回自动蒙版）：%s" % e)
        return None


def _mask_wait(job, timeout=None):
    """阻塞等待用户确认。返回 done 记录（含 action），超时返回 None。

    timeout 默认**运行时**读 MASK_WAIT_SEC（别写成默认参数，否则改模块变量不生效）。
    """
    t = float(MASK_WAIT_SEC if timeout is None else timeout)
    p = _mask_paths(job)
    t0 = time.time()
    while time.time() - t0 < t:
        if os.path.isfile(p["done"]):
            try:
                with open(p["done"], "r", encoding="utf-8") as f:
                    rec = json.load(f)
                if isinstance(rec, dict):
                    return rec
            except Exception:
                pass                       # 正在写，下一轮再读
        time.sleep(MASK_POLL_SEC)
    return None


def _mask_read_user(job, size):
    """读用户提交的蒙版，缩放到位并转 L。读不到返回 None。"""
    p = _mask_paths(job)
    if not os.path.isfile(p["mask"]):
        return None
    try:
        m = Image.open(p["mask"]).convert("L")
        if m.size != tuple(size):
            m = m.resize(tuple(size), Image.Resampling.BILINEAR)
        return m
    except Exception as e:
        print("[GULU局部重绘] 手动蒙版读取失败：%s" % e)
        return None


def _mask_cleanup(job):
    p = _mask_paths(job)
    for k in ("candidate", "mask0", "done", "meta", "waiting"):
        try:
            if os.path.isfile(p[k]):
                os.remove(p[k])
        except Exception:
            pass


def _mask_notify(node_id, info, client_id=None):
    """把 job 推给前端（弹擦除界面）。没有服务端时静默跳过。"""
    try:
        from server import PromptServer
        payload = dict(info)
        payload["node"] = str(node_id or "")
        PromptServer.instance.send_sync("gulu-edit-mask", payload, sid=client_id)
        return True
    except Exception as e:
        print("[GULU局部重绘] 手动擦除事件推送失败：%s" % e)
        return False


try:
    from aiohttp import web
    from server import PromptServer

    @PromptServer.instance.routes.get("/gulu/edit_image")
    async def _gulu_edit_image(request):
        raw = request.rel_url.query.get("path", "")
        path = resolve_file_path(raw)
        if not path:
            return web.json_response({"ok": False, "error": "读不到图片：%s" % raw}, status=404)
        try:
            pil = load_pil(path)
        except Exception as e:
            return web.json_response({"ok": False, "error": str(e)}, status=500)

        W, H = pil.size
        preview_name = None
        try:
            preview_name = save_temp_preview(pil, prefix="gulu_edit_view", max_edge=PREVIEW_MAX_EDGE)
        except Exception:
            preview_name = None

        if not preview_name:
            return web.json_response({"ok": False, "error": "预览生成失败"}, status=500)

        return web.json_response({
            "ok": True,
            "filename": preview_name,
            "src_w": int(W),
            "src_h": int(H),
            "path": path,
        })

    @PromptServer.instance.routes.get("/gulu/edit_crop")
    async def _gulu_edit_crop(request):
        """按框选坐标返回「对齐后的实际裁切图 + 实际坐标」，框选确认后立刻看到真结果。"""
        raw = request.rel_url.query.get("path", "")
        box = request.rel_url.query.get("box", "")
        try:
            align = int(request.rel_url.query.get("align", DEFAULT_ALIGN) or DEFAULT_ALIGN)
        except ValueError:
            align = DEFAULT_ALIGN
        try:
            edge = int(request.rel_url.query.get("edge", "0") or 0)
        except ValueError:
            edge = 0

        path = resolve_file_path(raw)
        if not path:
            return web.json_response({"ok": False, "error": "读不到图片：%s" % raw}, status=404)
        try:
            pil = load_pil(path)
        except Exception as e:
            return web.json_response({"ok": False, "error": str(e)}, status=500)

        W, H = pil.size
        x, y, w, h = _resolve_box(W, H, box, edge, align)
        crop = pil.crop((x, y, x + w, y + h))
        name = save_temp_preview(crop, prefix="gulu_edit_crop")

        return web.json_response({
            "ok": True,
            "filename": name or "",
            "x": int(x), "y": int(y), "w": int(w), "h": int(h),
            "src_w": int(W), "src_h": int(H),
            "align": int(align),
        })

    @PromptServer.instance.routes.get("/gulu/edit_last_comp")
    async def _gulu_edit_last_comp(request):
        """最近一次合成预览（前端刷新后恢复显示用）。"""
        rec = _load_comp_last()
        if not rec:
            return web.json_response({"ok": False, "error": "还没有合成结果"}, status=404)
        return web.json_response({"ok": True, **rec})

    @PromptServer.instance.routes.get("/gulu/edit_mask_job")
    async def _gulu_edit_mask_job(request):
        """查正在等待的擦除 job：带 job 查单个，带 node 查该节点当前那个。"""
        job = (request.rel_url.query.get("job", "") or "").strip()
        node = (request.rel_url.query.get("node", "") or "").strip()

        def _read(p):
            try:
                with open(p, "r", encoding="utf-8") as f:
                    return json.load(f)
            except Exception:
                return None

        if job:
            p = _mask_paths(job)
            info = _read(p["meta"]) if os.path.isfile(p["meta"]) else None
            if not info:
                return web.json_response({"ok": False, "error": "job 不存在"}, status=404)
            info["waiting"] = not os.path.isfile(p["done"])
            return web.json_response({"ok": True, **info})

        d = _mask_base()
        best = None
        try:
            names = [f for f in os.listdir(d) if f.startswith("waiting_") and f.endswith(".json")]
            # 取最新的那个：进程崩过 / 超时过可能留下历史 waiting，按 mtime 倒序才不会认错
            names.sort(key=lambda f: os.path.getmtime(os.path.join(d, f)), reverse=True)
        except Exception:
            names = []
        for f in names:
            info = _read(os.path.join(d, f))
            if not info:
                continue
            if node and str(info.get("node", "")) != node:
                continue
            jd = _mask_paths(str(info.get("job") or ""))["done"]
            if os.path.isfile(jd):
                continue                       # 已处理完，不算在等
            best = info
            break
        if not best:
            return web.json_response({"ok": False, "error": "没有在等待的擦除任务"}, status=404)
        best["waiting"] = True
        return web.json_response({"ok": True, **best})

    @PromptServer.instance.routes.post("/gulu/edit_mask_save")
    async def _gulu_edit_mask_save(request):
        """接收前端画好的蒙版（base64 PNG）或取消指令，唤醒被阻塞的出口节点。"""
        try:
            body = await request.json()
        except Exception:
            return web.json_response({"ok": False, "error": "请求体不是 JSON"}, status=400)
        if not isinstance(body, dict):
            return web.json_response({"ok": False, "error": "请求体格式不对"}, status=400)

        job = str(body.get("job") or "").strip()
        if not job or not re.match(r"^[A-Za-z0-9_.-]+$", job):
            return web.json_response({"ok": False, "error": "job 非法"}, status=400)
        p = _mask_paths(job)
        if not os.path.isfile(p["meta"]):
            return web.json_response({"ok": False, "error": "job 已失效（可能已超时）"}, status=404)

        action = str(body.get("action") or "apply").lower()
        try:
            if action == "cancel":
                with open(p["done"], "w", encoding="utf-8") as f:
                    json.dump({"action": "cancel"}, f)
                return web.json_response({"ok": True, "action": "cancel"})

            raw = str(body.get("mask") or "").strip()
            if not raw:
                return web.json_response({"ok": False, "error": "没有蒙版数据"}, status=400)
            if raw.startswith("data:") and "," in raw:
                raw = raw.split(",", 1)[1]
            img = Image.open(io.BytesIO(base64.b64decode(raw))).convert("L")
            img.save(p["mask"], "PNG")
            with open(p["done"], "w", encoding="utf-8") as f:
                json.dump({"action": "apply", "w": int(img.size[0]), "h": int(img.size[1])}, f)
        except Exception as e:
            return web.json_response({"ok": False, "error": "蒙版保存失败：%s" % e}, status=500)

        return web.json_response({"ok": True, "action": "apply",
                                  "w": int(img.size[0]), "h": int(img.size[1])})

    print("[GULU工具箱] 已挂载 /gulu/edit_image · /gulu/edit_crop · /gulu/edit_last_comp · /gulu/edit_mask_job · /gulu/edit_mask_save")
except Exception as _e:   # 脱离 ComfyUI 服务端时静默跳过
    print(f"[GULU工具箱] /gulu/edit_image 未挂载：{_e}")


class GuluEditLoadCN:
    """🎯 局部重绘 · 入口：加载 / 框选 / 裁切

    输入一张图（或图片路径），按框选坐标裁出正方形选区，同时把
    「原图 + 坐标 + 实际边长」打成编辑包，供出口节点贴回。

    P1 阶段坐标用文本填（"x,y,w,h"）；P2 会加右键框选界面直接写这个值。
    """

    CATEGORY = CATEGORY_EDIT
    FUNCTION = "run"
    RETURN_TYPES = ("IMAGE", "IMAGE", EDIT_CTX, "INT", "INT", "INT", "INT")
    RETURN_NAMES = ("选区图", "原图", "编辑包", "框X", "框Y", "框宽", "框高")
    OUTPUT_NODE = False
    DESCRIPTION = (
        "局部重绘入口：从原图裁一块正方形选区交给 Qwen 编辑工作流，"
        "同时输出原图、编辑包、精确坐标。框选用文本填 x,y,w,h，边长向下对齐到指定倍数。"
    )

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "图片路径": ("STRING", {
                    "default": "",
                    "tooltip": "原图文件路径；接了下面的 image 端口时以端口为准。支持绝对路径、input 目录文件名、ComfyUI 根目录相对路径。",
                }),
                "框选": ("STRING", {
                    "default": "",
                    "multiline": True,
                    "tooltip": "选区坐标：x,y,w,h（源图像素）。留空 = 居中放一个最大正方形。P2 的右键框选界面会直接写这里。",
                }),
                "边长": ("INT", {
                    "default": 0, "min": 0, "max": MAX_EDGE, "step": 8,
                    "tooltip": "强制裁切边长（会向下对齐到「对齐倍数」）。填 0 = 用框选的宽；框也空则取原图短边。",
                }),
                "对齐倍数": ("INT", {
                    "default": DEFAULT_ALIGN, "min": 1, "max": 256, "step": 1,
                    "tooltip": "裁切边长向下取整到这个倍数。Qwen 的 VAE 是 8 的倍数，默认 64 最稳；工作流不强制 1024 时可做到零缩放。",
                }),
            },
            "optional": {
                "image": ("IMAGE", {
                    "tooltip": "可选：直接接现成的 IMAGE（如官方 LoadImage），优先级高于「图片路径」。",
                }),
            },
        }

    def run(self, 图片路径, 框选="", 边长=0, 对齐倍数=DEFAULT_ALIGN, image=None):
        if image is not None:
            pil = _to_pil_batch_first(image)
            src = "图像端口"
        else:
            path = resolve_file_path(图片路径)
            if not path:
                raise ValueError(
                    "没有可用的原图：既没接 image 端口，也没找到图片路径 %r" % (图片路径,)
                )
            pil = load_pil(path)
            src = path

        W, H = pil.size
        x, y, w, h = _resolve_box(W, H, 框选, 边长, 对齐倍数)

        crop = pil.crop((x, y, x + w, y + h))

        ctx = {
            "image": pil_to_tensor(pil),
            "bbox": (int(x), int(y), int(w), int(h)),
            "src_size": (int(W), int(H)),
            "size": int(max(w, h)),
        }

        # 预览：原图 + 选区各写一张 temp 小图，前端框选模态在**原图**上画框
        orig_preview = save_temp_preview(pil, prefix="gulu_edit_orig")
        crop_preview = save_temp_preview(crop, prefix="gulu_edit_crop")

        print(
            "[GULU局部重绘] 入口：原图 %d×%d → 选区 x=%d y=%d %d×%d（对齐 %d）| 来源 %s"
            % (W, H, x, y, w, h, int(对齐倍数), src)
        )

        return {
            "ui": {
                "gulu_show": [{
                    "filename": crop_preview or "",
                    "width": int(w), "height": int(h),
                    "name": "选区 %d×%d" % (w, h),
                    "mode": "single", "index": 0, "total": 1,
                }],
                # P2 框选面板专用：原图预览 + 源图尺寸 + 当前框
                "gulu_edit": [{
                    "orig": orig_preview or "",
                    "crop": crop_preview or "",
                    "src_w": int(W), "src_h": int(H),
                    "x": int(x), "y": int(y), "w": int(w), "h": int(h),
                    "align": int(对齐倍数),
                    "src": src if src == "图像端口" else str(src),
                }],
            },
            "result": (
                pil_to_tensor(crop).unsqueeze(0),
                ctx["image"].unsqueeze(0),   # IMAGE 必须是 [B,H,W,C]
                ctx,
                int(x), int(y), int(w), int(h),
            ),
        }


# ---------------------------------------------------------------- 出口节点

class GuluEditCompositeCN:
    """🧩 局部重绘 · 出口：合成 / 自动差异蒙版

    拿 Qwen 修好的图 + 入口给的编辑包 + 原图，把修改贴回原位置。

    合成策略：
        · 自动差异（默认）——只替换 Qwen 真正改动的像素，其余保留原图；
        · 全量替换——整块换成 Qwen 输出。
    蒙版处理：差异二值化 → 膨胀 1px → 高斯羽化，避免补丁硬边。
    offset 只平移「贴回位置」，不移动混合用的原选区。
    """

    CATEGORY = CATEGORY_EDIT
    FUNCTION = "run"
    RETURN_TYPES = ("IMAGE", "MASK")
    RETURN_NAMES = ("合成图", "差异蒙版")
    OUTPUT_NODE = False
    DESCRIPTION = (
        "局部重绘出口：把 Qwen 编辑后的图贴回原图原位置。默认按像素差异自动决定替换范围"
        "（只换真正改动的部分），可切全量替换；蒙版自动羽化；offset 做像素级平移微调。"
    )

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "编辑图": ("IMAGE", {
                    "tooltip": "中间 Qwen 修图工作流的输出。尺寸不必等于选区尺寸，会自动缩放对齐。",
                }),
                "编辑包": (EDIT_CTX, {
                    "tooltip": "接入口节点（🎯 局部重绘 · 入口）的「编辑包」输出。",
                }),
                "合成模式": (["自动差异", "全量替换", "手动擦除"], {
                    "default": "自动差异",
                    "tooltip": "自动差异=只替换 Qwen 改动的像素；全量替换=整块换成 Qwen 输出；"
                               "手动擦除=运行到此节点暂停，右键节点画好蒙版再继续合成。",
                }),
                "差异阈值": ("INT", {
                    "default": DEFAULT_DIFF_THRESHOLD, "min": 0, "max": 255, "step": 1,
                    "tooltip": "自动差异模式：通道最大差超过这个值才算「改动」。0=只要有差就换；越大越保守。",
                }),
                "羽化": ("INT", {
                    "default": 4, "min": 0, "max": MAX_FEATHER, "step": 1,
                    "tooltip": "蒙版高斯羽化半径（像素）。0=硬边；4~8 通常最自然。",
                }),
                "offset_x": ("INT", {
                    "default": 0, "min": -4096, "max": 4096, "step": 1,
                    "tooltip": "贴回位置的水平微调（像素）。P3 会用方向键直接改它。",
                }),
                "offset_y": ("INT", {
                    "default": 0, "min": -4096, "max": 4096, "step": 1,
                    "tooltip": "贴回位置的垂直微调（像素）。",
                }),
            },
            "hidden": {
                "unique_id": "UNIQUE_ID",     # 手动擦除要把 job 推给「这个」节点
                "client_id": "CLIENT_ID",
            },
        }

    def run(self, 编辑图, 编辑包, 合成模式="自动差异", 差异阈值=DEFAULT_DIFF_THRESHOLD,
            羽化=4, offset_x=0, offset_y=0, unique_id=None, client_id=None):
        if 编辑图 is None:
            raise ValueError("没有接到编辑图")
        if not isinstance(编辑包, dict) or "image" not in 编辑包:
            raise ValueError("编辑包无效：请接「🎯 局部重绘 · 入口」的「编辑包」输出")

        # ★★★ 旧式 hidden（INPUT_TYPES["hidden"]）在这版 ComfyUI 里有两个坑：
        #   ① 值会**包成 list** 传进来（execution.get_input_data 里 `input_data_all[x] = [value]`）
        #      → 不拆开的话 job 名会变成 n['700']_xxx，路由校验直接 400；
        #   ② 只认 PROMPT/DYNPROMPT/UNIQUE_ID/EXTRA_PNGINFO 等 8 个键，**没有 CLIENT_ID**
        #      → client_id 恒为 None，手动擦除会误走「无界面退化」。这里从服务端当前客户端兜底。
        unique_id = _hidden_val(unique_id)
        client_id = _hidden_val(client_id)
        if not client_id:
            try:
                from server import PromptServer
                client_id = getattr(PromptServer.instance, "client_id", None)
            except Exception:
                client_id = None

        orig = tensor_to_pil(编辑包["image"])
        bx, by, bw, bh = [int(v) for v in 编辑包["bbox"]]
        W, H = orig.size

        # 钳制：入口已经保证不越界，这里再兜一层，防止手改编辑包
        bw = max(1, min(bw, W))
        bh = max(1, min(bh, H))
        bx = _clamp(bx, 0, W - bw)
        by = _clamp(by, 0, H - bh)

        crop = orig.crop((bx, by, bx + bw, by + bh))
        new = _to_pil_batch_first(编辑图).convert("RGB")
        if new.size != (bw, bh):
            new = new.resize((bw, bh), Image.Resampling.LANCZOS)

        # 差异蒙版必须用**未调色**的 Qwen 结果算：先做色彩对齐会把 diff 压小，
        # 该替换的区域就判不出来。调色后的版本只用于最终合成 / 手动候选图。
        new_raw = new
        new = _color_align(new, crop)      # Qwen 的 VAE 色偏 → 拉回原图统计，减边界色块

        # ---- 蒙版 ----
        # 三条口径各自产出 mask(灰度 PIL) + mask_arr(0/1，用于统计与调试)
        skip_feather = False       # 自动差异分支自己做边缘渐隐，别在末尾再糊一次
        if 合成模式 == "全量替换":
            mask_arr = np.ones((bh, bw), dtype=np.float32)
            mask = _mask_to_pil(mask_arr)
            mask = mask.filter(ImageFilter.MaxFilter(3))      # 膨胀 1px
        elif 合成模式 == "手动擦除" and client_id:
            # 只有带前端 client（UI 提交）才暂停等人；API 批量提交时退化成自动差异，
            # 否则一个没界面的任务会把整个队列卡到超时。
            # 默认蒙版 = 差异蒙版，用户在它基础上擦掉多余的、补上漏掉的
            a = np.asarray(crop.convert("RGB"), dtype=np.float32)
            b = np.asarray(new_raw.convert("RGB"), dtype=np.float32)
            diff = np.abs(a - b).max(axis=2)
            base = (diff > float(差异阈值)).astype(np.float32)
            job = "n%s_%s" % (unique_id or "0", datetime.now().strftime("%Y%m%d_%H%M%S_%f")[:-3])
            _mask_prune()
            info = _mask_prepare(job, new, base * 255.0, {
                "node": str(unique_id or ""),
                "w": int(bw), "h": int(bh),
                "bbox": [int(bx), int(by), int(bw), int(bh)],
            })
            mask = None
            if info:
                _mask_notify(unique_id, info, client_id)
                print("[GULU局部重绘] 出口：手动擦除等待中 job=%s（%d×%d）—— 画好蒙版点确认即可继续"
                      % (job, bw, bh))
                rec = _mask_wait(job)
                if rec is None:
                    _mask_cleanup(job)
                    raise RuntimeError("手动擦除等待超时（%d 秒），已中止本次合成" % MASK_WAIT_SEC)
                if str(rec.get("action") or "") == "cancel":
                    _mask_cleanup(job)
                    raise RuntimeError("手动擦除被取消，已中止本次合成")
                mask = _mask_read_user(job, (bw, bh))
                _mask_cleanup(job)

            if mask is None:
                # 前端拿不到 / job 准备失败 → 退回默认差异蒙版，别让整批卡死
                print("[GULU局部重绘] 出口：没拿到手动蒙版，退回自动差异蒙版")
                mask = _mask_to_pil(base)
            mask_arr = (np.asarray(mask, dtype=np.float32) > 127.0).astype(np.float32)
            # 手动蒙版**不膨胀**：手画的是精确范围，MaxFilter 会把细笔弄粗
        else:
            if 合成模式 == "手动擦除":
                # 没有前端 client（API / 队列脚本提交）→ 不能等人，直接按自动差异走
                print("[GULU局部重绘] 出口：手动擦除需要前端界面，本次按自动差异合成")
            a = np.asarray(crop.convert("RGB"), dtype=np.float32)
            b = np.asarray(new_raw.convert("RGB"), dtype=np.float32)
            diff = np.abs(a - b).max(axis=2)          # 0~255

            # ---- 自动差异 v2：软权重 + 语义扩张 + 填洞 + 边缘渐隐 ----
            # 旧版是硬二值（diff > 阈值 ? 1 : 0），有两个毛病：
            #   ① 差异刚好在阈值附近的过渡区被硬切，视觉上留一圈原图；
            #   ② Qwen 图缩回来时边缘常有几像素错位，二值边界圈不住 → 沿边「原图残留」。
            # 现在改成连续权重 w，再叠一层形态学闭运算填内部小洞。
            lo = float(差异阈值)
            band = max(16.0, lo * 2.0)                # 软边宽度：差值到这个量才算「全换」
            w = np.clip((diff - lo) / band, 0.0, 1.0).astype(np.float32)

            # 语义扩张：d 是「Qwen 来回缩放/对齐后可能残留旧内容」的宽度估计。
            # 硬边再往外放 d 像素（合计 2d），让残边落在权重=1 的实心区里；
            # 渐隐带只出现在残边之外，两边都照顾到。
            d = max(2, int(round(min(bw, bh) / 128.0)))
            grow = min(2 * d, 16)
            k = 2 * grow + 1
            hard = _mask_to_pil((w >= 0.5).astype(np.float32))
            # 膨胀→腐蚀 = 闭运算：把「被替换区内部的孤立小洞」填上，外轮廓不外扩
            hard = hard.filter(ImageFilter.MaxFilter(k)).filter(ImageFilter.MinFilter(k))
            closed = np.asarray(hard, dtype=np.float32) / 255.0
            # 闭运算外轮廓不变，所以再单独做一次膨胀，把边界往外推 grow 像素
            grown = _mask_to_pil(np.maximum(closed, (w >= 0.5).astype(np.float32)))
            grown = grown.filter(ImageFilter.MaxFilter(k))
            grown_arr = np.asarray(grown, dtype=np.float32) / 255.0
            w = np.maximum(w, grown_arr)              # 填掉的洞/推出去的边给 1，软带仍保留

            mask_arr = (w >= 0.5).astype(np.float32)
            mask = _mask_to_pil(w)

            # 边缘渐隐：过渡带 = max(用户羽化, d)，保证外侧一定柔和
            r = max(float(羽化 or 0), float(d))
            mask = mask.filter(ImageFilter.GaussianBlur(radius=r))
            skip_feather = True

            print("[GULU局部重绘] 出口：自动差异 v2 软边 %d · 扩张 %d · 渐隐 %d · 替换占比 %.1f%%"
                  % (int(band), int(grow), int(r), float((w >= 0.5).mean() * 100.0)))

        f = int(羽化 or 0)
        if not skip_feather and f > 0:
            mask = mask.filter(ImageFilter.GaussianBlur(radius=float(f)))

        blended = Image.composite(new, crop, mask)

        # ---- 贴回（offset 只改落点；PIL 会在越界时自动裁剪） ----
        dx, dy = int(offset_x or 0), int(offset_y or 0)
        out = orig.copy()
        out.paste(blended, (bx + dx, by + dy))

        # 全图蒙版（便于外部查看/调试）
        full_mask = np.zeros((H, W), dtype=np.float32)
        m_arr = np.asarray(mask, dtype=np.float32) / 255.0
        px0 = _clamp(bx + dx, 0, W)
        py0 = _clamp(by + dy, 0, H)
        pw = min(bw, W - px0)
        ph = min(bh, H - py0)
        if pw > 0 and ph > 0:
            src = m_arr[0:ph, 0:pw]
            full_mask[py0:py0 + ph, px0:px0 + pw] = src

        changed = int(mask_arr.sum())
        # 先归档到 input（跨重启可见 + 前端恢复用），失败再退回 temp
        keep = _save_keep(out, prefix="gulu_edit_comp")
        if keep:
            _save_comp_last(keep, W, H)
            preview, subfolder, ptype = keep["filename"], keep["subfolder"], keep["type"]
        else:
            preview = save_temp_preview(out, prefix="gulu_edit_comp")
            subfolder, ptype = "", "temp"

        print(
            "[GULU局部重绘] 出口：%d×%d 选区贴回 (%d,%d) offset(%d,%d) | %s | 阈值 %d 羽化 %d | 改动 %d px"
            % (bw, bh, bx, by, dx, dy, 合成模式, int(差异阈值), f, changed)
        )

        return {
            "ui": {"gulu_show": [{
                "filename": preview or "",
                "subfolder": subfolder,
                "type": ptype,
                "width": W,
                "height": H,
                "name": "合成 %d×%d" % (W, H),
                "mode": "single",
                "index": 0,
                "total": 1,
            }]},
            "result": (
                pil_to_tensor(out).unsqueeze(0),        # IMAGE 必须是 [B,H,W,C]
                torch.from_numpy(full_mask)[None, ...],  # MASK 按 ComfyUI 惯例给 [B,H,W]
            ),
        }
