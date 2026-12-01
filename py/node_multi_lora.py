# -*- coding: utf-8 -*-
"""
节点：🧬 多 LoRA 加载器

一条链上叠多个 LoRA，每个单独开关 / 单独调强度，
清单里的顺序 = 应用顺序（也就是 LoRA 的加载顺序），可以按住左边「⋮」拖动重排。

比串一排 LoRA Loader 省地方，也方便整组开关、临时摘掉某一个再对比。

清单数据结构（存进隐藏的「LoRA清单」widget，JSON）：
    {
      "rows": [
        {"lora": "Krea2_自建人物\\krea2-人物卡-XX.safetensors", "on": true,  "strength": 0.80},
        {"lora": "Krea2_自建人物\\krea2-身材-YY.safetensors",   "on": false, "strength": 0.55}
      ]
    }
    · on = false 的行直接跳过（不加载、不影响任何东西）
    · 只作用于扩散模型（等价官方的 LoRA Model Only），不碰 CLIP / text encoder，
      所以这个节点只有 MODEL 进、MODEL 出，没有 CLIP 端口

旧格式（直接就是一个数组、或带 clip 字段的旧信封）也能读，多余字段忽略。

前端面板负责增删 / 拖拽排序 / 开关 / 调强度，后端只按顺序机械加载，不改写任何东西。
"""

import json
import os
import time

import comfy.sd
import comfy.utils
import folder_paths

from .core import CATEGORY_LORA

# 复用 LoRA 轮转节点的名字解析 / 带缓存读取，避免两套逻辑各写一遍
from .node_lora_cycle import _load_lora, resolve_lora

DEFAULT_LIST = '{"rows": []}'

STRENGTH_MIN = -10.0
STRENGTH_MAX = 10.0


# ---------------------------------------------------------------- 清单解析

def _clamp(v):
    try:
        v = float(v)
    except Exception:
        return 1.0
    if v != v:  # NaN
        return 1.0
    return max(STRENGTH_MIN, min(STRENGTH_MAX, v))


def parse_list(raw):
    """
    清单 JSON -> [(名字, 是否启用, 强度), ...]   顺序即加载顺序
    任何坏数据都尽量降级，不因为一格写错就整批跑不了。
    """
    text = (raw or "").strip()
    if not text:
        return []

    try:
        data = json.loads(text)
    except Exception as e:
        raise ValueError(f"LoRA 清单不是合法 JSON：{e}")

    if isinstance(data, dict):
        data = data.get("rows", [])

    rows = []
    if isinstance(data, list):
        for item in data:
            if not isinstance(item, dict):
                continue
            name = str(item.get("lora") or "").strip()
            if not name:
                continue
            rows.append((
                name,
                item.get("on", True) is not False,
                _clamp(item.get("strength", 1.0)),
            ))
    return rows


# ---------------------------------------------------------------- LoRA 信息接口

def _lora_meta(path):
    """
    只读 safetensors 头部的元数据（毫秒级，不解张量）。
    kohya 训练出来的 LoRA 一般带 ss_output_name / ss_tag_frequency 等。
    """
    try:
        from safetensors import safe_open
        with safe_open(path, framework="pt", device="cpu") as f:
            return dict(f.metadata() or {})
    except Exception:
        return {}


def _top_tags(meta, limit=12):
    """把 ss_tag_frequency 里各 bucket 的标签频次合并，取前 limit 个。"""
    raw = meta.get("ss_tag_frequency")
    if not raw:
        return []
    try:
        data = json.loads(raw) if isinstance(raw, str) else raw
    except Exception:
        return []

    total = {}
    if isinstance(data, dict):
        for bucket in data.values():
            if not isinstance(bucket, dict):
                continue
            for tag, n in bucket.items():
                try:
                    total[str(tag)] = total.get(str(tag), 0) + int(n)
                except Exception:
                    continue
    ranked = sorted(total.items(), key=lambda kv: kv[1], reverse=True)
    return [{"tag": t, "n": n} for t, n in ranked[:limit]]


def _lora_info(name):
    """拼一份前端 ⓘ 弹层要用的信息。"""
    raw = str(name or "").strip()
    if not raw:
        return {"ok": False, "error": "没给 LoRA 名字"}

    try:
        resolved = resolve_lora(raw)
        path = folder_paths.get_full_path_or_raise("loras", resolved)
    except Exception as e:
        return {"ok": False, "name": raw, "error": str(e)}

    info = {"ok": True, "name": resolved, "path": path}
    try:
        st = os.stat(path)
        info["size_mb"] = round(st.st_size / 1048576.0, 1)
        info["mtime"] = time.strftime("%Y-%m-%d %H:%M", time.localtime(st.st_mtime))
    except Exception:
        pass

    meta = _lora_meta(path)
    info["meta"] = {
        "输出名": meta.get("ss_output_name") or "",
        "底模": meta.get("ss_base_model_version") or meta.get("modelspec.architecture") or "",
        "网络维度": meta.get("ss_network_dim") or "",
        "网络alpha": meta.get("ss_network_alpha") or "",
        "训练轮数": meta.get("ss_epoch") or meta.get("ss_num_epochs") or "",
        "触发词": meta.get("modelspec.trigger_phrase") or "",
        "标签": _top_tags(meta),
    }
    return info


try:
    from aiohttp import web
    from server import PromptServer

    @PromptServer.instance.routes.get("/gulu/lora_info")
    async def _gulu_lora_info(request):
        name = request.rel_url.query.get("name", "")
        try:
            payload = _lora_info(name)
        except Exception as e:
            payload = {"ok": False, "name": name, "error": str(e)}
        return web.json_response(payload)

    print("[GULU工具箱] 已挂载 /gulu/lora_info（多 LoRA 加载器的 ⓘ 用）")
except Exception as _e:  # 脱离 ComfyUI 服务端时静默跳过，不影响节点本身
    print(f"[GULU工具箱] /gulu/lora_info 未挂载：{_e}")


# ---------------------------------------------------------------- 节点

class MultiLoraLoaderCN:
    """🧬 多 LoRA 加载器 —— 一条链叠多个 LoRA，顺序可拖"""

    CATEGORY = CATEGORY_LORA
    FUNCTION = "load_loras"
    RETURN_TYPES = ("MODEL",)
    RETURN_NAMES = ("模型",)
    DESCRIPTION = (
        "把清单里的 LoRA 按顺序逐个叠到模型上（顺序即加载顺序，可拖动重排）；"
        "每行可单独开关、单独调强度。全部关掉时原样输出。"
        "只作用于扩散模型，不碰 CLIP。"
    )

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "model": ("MODEL", {"tooltip": "基础模型（接 Checkpoint / UNet 加载器）。"}),
                "LoRA清单": ("STRING", {
                    "default": DEFAULT_LIST,
                    "multiline": True,
                    "tooltip": "由节点面板自动维护（JSON），不用手改。用面板加 LoRA、开关、调强度、拖 ⋮ 调顺序。",
                }),
            },
        }

    def load_loras(self, model, LoRA清单):
        rows = parse_list(LoRA清单)
        active = [r for r in rows if r[1]]

        if not active:
            print(f"[GULU多LoRA] 清单 {len(rows)} 行，没有启用的 → 原样输出模型")
            return (model,)

        model_out = model
        pbar = comfy.utils.ProgressBar(len(active))

        for i, (name, _on, strength) in enumerate(active, 1):
            resolved = resolve_lora(name)
            lora, metadata = _load_lora(resolved)

            sm = float(strength)
            # clip 传 None：只作用于扩散模型，不碰文本编码器
            model_out, _ = comfy.sd.load_lora_for_models(
                model_out, None, lora, sm, 0.0, lora_metadata=metadata
            )
            pbar.update(1)
            print(f"[GULU多LoRA] {i}/{len(active)}  {resolved}  强度 {sm:.2f}")

        skipped = len(rows) - len(active)
        print(f"[GULU多LoRA] 共加载 {len(active)} 个（跳过关闭的 {skipped} 个），仅作用于模型")
        return (model_out,)
