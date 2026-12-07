# -*- coding: utf-8 -*-
"""
节点：📏 分辨率计算 + 📐 按边压缩

📏 分辨率计算（2026-12-06 从压缩节点拆出）：
    只看输入图朝向，按固定比例算宽高，不碰图像本身。
    竖图 2:3 / 横图 16:9 / 正方形 1:1，短边固定。

📐 按边压缩：
    按长边或短边等比压缩图片，可选把宽高对齐到指定倍数，
    输出压缩后的图像，以及压缩后的宽度和高度。

规则：
    · 只缩不放 —— 选定的那条边不大于目标边长时，图片完全不缩放
    · 缩放后按「对齐倍数」向下取整，保证不会越过目标值
    · 未缩放时，宽高输出端口可选给「实际尺寸」或「对齐后尺寸」（此时图像仍保持原样）
    · 新增可选端口「目标宽度 / 目标高度」：两个都 >0 时改按指定尺寸压缩
      （一般接「📏 分辨率计算」的输出）；都 =0 时完全走上面的老规则
"""

import torch

from .core import (
    CATEGORY_RESIZE, EDGE_MODES, FALLBACK_MODES,
    DEFAULT_LANDSCAPE_RATIO, DEFAULT_PORTRAIT_RATIO,
    ORIENT_LANDSCAPE, ORIENT_PORTRAIT, ORIENT_SQUARE,
    align_down, calc_edge_resize, calc_forced_size, calc_ratio_size,
    pil_to_tensor, resize_image, tensor_to_pil,
)


class ImageRatioSizeCN:
    """📏 分辨率计算：只看输入图的朝向，按固定比例算宽高，不碰图像本身。

    从「📐 按边压缩」里拆出来的纯计算节点：
        · 宽 > 高 -> 横图，用横图比例（默认 16:9）
        · 宽 < 高 -> 竖图，用竖图比例（默认 2:3）
        · 宽 = 高 -> 正方形，固定 1:1
    短边固定（和「📝 批量提示词顺序导入」同一套口径），按对齐倍数向下取整。
    批量图只取第一张判断朝向 —— 一批图理应同一朝向。
    """

    CATEGORY = CATEGORY_RESIZE
    FUNCTION = "run"
    RETURN_TYPES = ("INT", "INT", "STRING", "STRING")
    RETURN_NAMES = ("宽度", "高度", "朝向", "比例")
    OUTPUT_NODE = True
    DESCRIPTION = (
        "只算分辨率不改图：识别输入图是横图 / 竖图 / 正方形，"
        "按各自固定比例推输出宽高（短边固定，默认竖 2:3、横 16:9、正方形 1:1）。"
        "输出的宽高可以直接接进「📐 按边压缩」新加的「目标宽度 / 目标高度」端口。"
    )

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "image": ("IMAGE", {
                    "tooltip": "只用来判断横竖（取第一张的宽高），图像本身不会被改动。",
                }),
                "目标边长": ("INT", {
                    "default": 1024, "min": 64, "max": 16384, "step": 8,
                    "tooltip": "固定短边的像素值。竖图=宽、横图=高、正方形=两边；长边按比例自动推。",
                }),
                "竖图比例": ("STRING", {
                    "default": DEFAULT_PORTRAIT_RATIO,
                    "tooltip": "竖图的 宽:高，默认 2:3（短边 1024 → 1024×1536）。冒号 / 斜杠 / x 都认，填错自动退回 2:3。",
                }),
                "横图比例": ("STRING", {
                    "default": DEFAULT_LANDSCAPE_RATIO,
                    "tooltip": "横图的 宽:高，默认 16:9（短边 1024 → 1820×1024）。冒号 / 斜杠 / x 都认，填错自动退回 16:9。",
                }),
                "对齐倍数": ("INT", {
                    "default": 8, "min": 0, "max": 256, "step": 1,
                    "tooltip": "把算出的宽高各自向下取整到这个倍数（常用 8 / 16 / 32 / 64）。填 0 或 1 = 不对齐。",
                }),
            },
        }

    def run(self, image, 目标边长, 竖图比例, 横图比例, 对齐倍数):
        if image is None or len(image) == 0:
            raise ValueError("没有输入图像")

        if hasattr(image, "dim") and image.dim() == 3:
            image = image.unsqueeze(0)

        pil = tensor_to_pil(image[0])
        sw, sh = pil.size
        ow, oh, orient, ratio = calc_ratio_size(
            sw, sh, 目标边长, 竖图比例, 横图比例, 对齐倍数
        )

        n = len(image)
        print(
            f"[GULU工具箱] 分辨率计算：{sw}×{sh} -> {ow}×{oh}"
            f" | {orient} {ratio} | 短边 {目标边长} | 对齐 {对齐倍数} | {n} 张"
        )

        return {
            "ui": {
                "gulu_resize": [{
                    "width": int(ow),
                    "height": int(oh),
                    "src_width": sw,
                    "src_height": sh,
                    "scaled": False,
                    "count": n,
                    "edge": "短边",
                    "target": int(目标边长),
                    "align": int(对齐倍数),
                    "mode": "仅计算",
                    "note": f"{orient} {ratio} · 短边 {目标边长}",
                    "orient": orient,
                    "ratio": ratio,
                }],
            },
            "result": (int(ow), int(oh), orient, ratio),
        }


class ImageEdgeResizeCN:
    """📐 按边压缩：长边 / 短边 + 目标边长 + 对齐倍数"""

    CATEGORY = CATEGORY_RESIZE
    FUNCTION = "run"
    RETURN_TYPES = ("IMAGE", "INT", "INT")
    RETURN_NAMES = ("图像", "宽度", "高度")
    OUTPUT_NODE = True
    DESCRIPTION = (
        "按长边或短边等比压缩图片，可选把宽高对齐到 8/16/32/64 等倍数，"
        "输出压缩后的图像与宽高，节点下方直接显示计算结果。原图不大于设定值时不会放大。"
        "另有可选端口「目标宽度 / 目标高度」：接上「📏 分辨率计算」的输出即按指定尺寸压缩；"
        "两个都留 0 则完全按老规则跑。"
    )

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "image": ("IMAGE", {
                    "tooltip": "要压缩的图像（支持批量，逐张按同一套规则处理）。",
                }),
                "基准边": (EDGE_MODES, {
                    "default": "长边",
                    "tooltip": "长边：按画面较长的那条边缩放（竖图就按高度算）；短边：按较短的那条边缩放。",
                }),
                "目标边长": ("INT", {
                    "default": 1024, "min": 8, "max": 16384, "step": 8,
                    "tooltip": "希望基准边压缩到的像素值。只缩不放 —— 原图这条边比它小就保持原样。",
                }),
                "对齐倍数": ("INT", {
                    "default": 8, "min": 0, "max": 256, "step": 1,
                    "tooltip": "把宽高各自向下取整到这个倍数（常用 8 / 16 / 32 / 64）。填 0 或 1 = 不对齐。",
                }),
                "未缩放时尺寸": (FALLBACK_MODES, {
                    "default": "输出实际尺寸",
                    "tooltip": "原图没超过目标边长时不会缩放，这里决定右侧「宽度 / 高度」端口输出什么值：\n· 输出实际尺寸 —— 原图是多少就多少\n· 输出对齐后尺寸 —— 原图宽高各自向下对齐到倍数\n· 强制按目标边长计算 —— 不管原图多小，都按「目标边长 + 对齐倍数」算出宽高\n三种都只改数值，图像本身保持原样。",
                }),
            },
            "optional": {
                "目标宽度": ("INT", {
                    "default": 0, "min": 0, "max": 16384, "step": 8,
                    "tooltip": "可选：接上「📏 分辨率计算」的宽度。必须和目标高度同时 >0 才生效，否则走上面的按边压缩。",
                }),
                "目标高度": ("INT", {
                    "default": 0, "min": 0, "max": 16384, "step": 8,
                    "tooltip": "可选：接上「📏 分辨率计算」的高度。必须和目标宽度同时 >0 才生效，否则走上面的按边压缩。",
                }),
            },
        }

    def run(self, image, 基准边, 目标边长, 对齐倍数, 未缩放时尺寸, 目标宽度=0, 目标高度=0):
        if image is None or len(image) == 0:
            raise ValueError("没有输入图像")

        # 兼容偶发的 3 维单图张量（标准是 [B,H,W,C]）
        if hasattr(image, "dim") and image.dim() == 3:
            image = image.unsqueeze(0)

        # 两个都 >0 才接管；只填一个 / 都填 0 -> 保持原来的按边压缩，老工作流零影响
        fixed_w = max(0, int(目标宽度 or 0))
        fixed_h = max(0, int(目标高度 or 0))
        fixed_mode = fixed_w > 0 and fixed_h > 0
        if (fixed_w > 0) != (fixed_h > 0):
            print("[GULU工具箱] 按边压缩：目标宽度/高度只填了一个，已忽略，仍按基准边压缩")

        outs = []
        out_w = out_h = 0
        src_size = (0, 0)
        scaled_any = False

        for i in range(len(image)):
            pil = tensor_to_pil(image[i])
            w, h = pil.size
            if i == 0:
                src_size = (w, h)

            if fixed_mode:
                # 外部指定尺寸（一般来自「📏 分辨率计算」）：直接压到精确宽高
                ow, oh = fixed_w, fixed_h
                if (w, h) != (ow, oh):
                    pil = resize_image(pil, ow, oh)
                    scaled_any = True
            else:
                tw, th, scaled = calc_edge_resize(w, h, 基准边, 目标边长, 对齐倍数)

                if scaled:
                    pil = resize_image(pil, tw, th)
                    ow, oh = tw, th
                    scaled_any = True
                else:
                    # 不缩放：图像原封不动，只决定尺寸端口给什么值
                    if 未缩放时尺寸 == "输出对齐后尺寸":
                        ow, oh = align_down(w, h, 对齐倍数)
                    elif 未缩放时尺寸 == "强制按目标边长计算":
                        ow, oh = calc_forced_size(w, h, 基准边, 目标边长, 对齐倍数)
                    else:
                        ow, oh = w, h

            if i == 0:
                out_w, out_h = ow, oh
            outs.append(pil_to_tensor(pil))

        if len(outs) > 1:
            try:
                out_tensor = torch.stack(outs, dim=0)
            except Exception:
                # 批量里尺寸不一致时无法合成一个张量，只往下传第一张
                print("[GULU工具箱] 按边压缩：批量内图像尺寸不一致，只输出第一张")
                out_tensor = outs[0].unsqueeze(0)
        else:
            out_tensor = outs[0].unsqueeze(0)

        n = len(image)
        if fixed_mode:
            state = "按外部指定尺寸"
            rule = f"指定 {fixed_w}×{fixed_h}"
        else:
            state = "已缩放" if scaled_any else "未缩放(原图未超过目标边长)"
            rule = f"基准{基准边} {目标边长} | 对齐 {对齐倍数}"
        print(
            f"[GULU工具箱] 按边压缩：{src_size[0]}×{src_size[1]} -> {out_w}×{out_h}"
            f" | {state} | {rule} | {n} 张"
        )

        return {
            "ui": {
                "gulu_resize": [{
                    "width": int(out_w),
                    "height": int(out_h),
                    "src_width": src_size[0],
                    "src_height": src_size[1],
                    "scaled": bool(scaled_any),
                    "count": n,
                    "edge": 基准边,
                    "target": int(目标边长),
                    "align": int(对齐倍数),
                    "mode": "外部指定尺寸" if fixed_mode else 未缩放时尺寸,
                    "note": f"外部指定 {fixed_w}×{fixed_h}" if fixed_mode else "",
                }],
            },
            "result": (out_tensor, int(out_w), int(out_h)),
        }
