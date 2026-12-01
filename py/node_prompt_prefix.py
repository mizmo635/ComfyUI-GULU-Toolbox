# -*- coding: utf-8 -*-
"""
节点主体：🧩 前置提示词拼接（分段可开关）

作用：
    输入的文生图提示词不含人物基本信息，由本节点在前面拼一段"固定文本"
    （拆成多个词段，逐段开关 / 微调），再把外面接进来的提示词拼在后面。

    输出 = 启用的词段（按顺序用分隔符连接） + 分隔符 + 输入的提示词

词段数据结构（存进隐藏的「词段清单」widget，JSON）：
    [
      {"note": "人物主体", "text": "1girl, adult woman", "on": true},
      {"note": "发型发色", "text": "long silver hair",    "on": true},
      ...
    ]
    · note 只给自己看，不进输出
    · text 是真正拼进提示词的词
    · on   = false 的段直接跳过

前端面板负责增删 / 排序 / 开关 / 编辑；后端只做机械拼接，不改写语义。
"""

import json

try:
    from .core import CATEGORY_TEXT
except Exception:  # 脱离 ComfyUI 单独 import 时也能跑逻辑
    CATEGORY_TEXT = "GULU工具箱/文本"


def _clean_seg(s):
    """清掉词段首尾空白与多余逗号，避免 join 后出现双逗号。"""
    return str(s or "").strip().strip(",").strip()


def _parse_items(raw):
    """词段清单 JSON → 合法词段列表。任何异常都退化成空列表，不让节点报错。"""
    try:
        data = json.loads(raw or "[]")
    except Exception:
        return []
    if not isinstance(data, list):
        return []
    out = []
    for it in data:
        if not isinstance(it, dict):
            continue
        out.append({
            "note": str(it.get("note", "") or ""),
            "text": str(it.get("text", "") or ""),
            "on": it.get("on", True) is not False,
        })
    return out


class PromptPrefixCN:
    """🧩 前置提示词拼接 —— (词段清单 + text) → STRING"""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "词段清单": ("STRING", {
                    "default": "[]",
                    "multiline": True,
                    "tooltip": "内部数据：每段含备注 / 内容 / 开关。用节点上的面板编辑，不要手改这里。",
                }),
                "分隔符": ("STRING", {
                    "default": ", ",
                    "tooltip": "词段之间、以及前缀与输入提示词之间的分隔符。英文词组流默认 ', '。",
                }),
                "前缀后加分隔符": ("BOOLEAN", {
                    "default": True,
                    "label_on": "加",
                    "label_off": "不加",
                    "tooltip": "关掉则前缀与输入提示词直接相连（前缀末尾请先自己留好空格）。",
                }),
            },
            "optional": {
                "text": ("STRING", {
                    "forceInput": True,
                    "tooltip": "外面接进来的文生图提示词，会拼在前缀之后。不接则只输出前缀。",
                }),
            },
        }

    RETURN_TYPES = ("STRING", "STRING")
    RETURN_NAMES = ("完整提示词", "仅前置段")
    FUNCTION = "run"
    CATEGORY = CATEGORY_TEXT
    OUTPUT_NODE = False

    def run(self, 词段清单, 分隔符=", ", 前缀后加分隔符=True, text=""):
        items = _parse_items(词段清单)
        segs = [_clean_seg(it["text"]) for it in items if it["on"]]
        segs = [s for s in segs if s]

        sep = 分隔符 if isinstance(分隔符, str) else ", "
        prefix = sep.join(segs) if segs else ""

        incoming = str(text or "").strip()
        if incoming and prefix:
            if 前缀后加分隔符 and sep:
                full = prefix + sep + incoming.lstrip(",").lstrip()
            else:
                full = prefix + incoming
        elif incoming:
            full = incoming
        else:
            full = prefix

        print("[GULU前置提示词] %d 段启用 / 共 %d 段，前缀 %d 字，完整 %d 字"
              % (len(segs), len(items), len(prefix), len(full)))

        return {
            "ui": {"gulu_prefix": [{
                "full": full,
                "prefix": prefix,
                "segments": len(segs),
                "chars": len(full),
            }]},
            "result": (full, prefix),
        }
