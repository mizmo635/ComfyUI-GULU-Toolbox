# -*- coding: utf-8 -*-
"""
节点：📝 批量提示词顺序导入（单文件模式）

一个文本文件里放多条**正面提示词**，用空行（或指定分隔符）隔开。
每轮工作流取一条，整轮跑完前端自动推进到下一条，最后一条跑完自动停。

复用了「📂 图像批量顺序导入」的循环推进机制：
    后端返回 ui.gulu_show（index / total / next / more）
    前端在 execution_success 之后把「循环位置」+1 并重新提交下一轮。

和图片批量的区别：
    · 不需要图片张量，直接输出字符串，内存占用可以忽略
    · 每轮都重新读文件（几十 KB），你在两轮之间改了文件，下一轮就生效
    · 空文件 / 只有注释的文件会报错，而不是默默输出空提示词（避免白白出废图）
"""

import os
import re

from .core import CATEGORY_LOADER, resolve_file_path

# 分隔符模式
SEP_MODES = ["空行", "---", "自定义"]

# 没写标记时的兜底朝向（老值保留在列表里，避免老工作流提交时报「值不在列表中」）
ORIENT_FALLBACK = ["竖屏 2:3", "横屏 16:9", "竖屏 9:16", "横屏 3:2"]

# 缺参数时的兜底值（老工作流里这两个字段是空的）
DEFAULT_SHORT_EDGE = 1440
DEFAULT_ORIENT = "竖屏 2:3"

# 默认的宽高比（写成 宽:高，节点上可以随时改）
DEFAULT_PORTRAIT_RATIO = "2:3"
DEFAULT_LANDSCAPE_RATIO = "16:9"

# 解析失败时的兜底倍数（由上面两个默认值算出来）
PORTRAIT_RATIO = 2160 / 1440        # 1.5   = 2:3
LANDSCAPE_RATIO = 2560 / 1440       # 1.778 = 16:9

# 允许的极端比例范围（短边 : 长边），挡住 1:99 这种手滑填法把显存打爆
# 4 倍已经够用（1440 → 5760），再大就该拆图了
RATIO_MIN = 0.25
RATIO_MAX = 4.0

# 注释行前缀（整行以它开头就跳过）
COMMENT_PREFIX = "#"

# 解码顺序：utf-8-sig 先吃掉 BOM；gb18030 兜底中文 Windows 记事本存的 GBK
ENCODINGS = ("utf-8-sig", "utf-8", "gb18030", "latin-1")

# 默认留空：不猜用户的目录，填了才跑
DEFAULT_FILE = ""

# ---------------------------------------------------------------- 横竖屏识别码
#
# 写在提示词里任意位置（括号包起来，中英文括号都认），输出前会被剔掉：
#     [2:3]  [3:2]  [9:16]  [16:9]  [竖]  [横]  [竖屏]  [横屏]  [portrait]  [landscape]
# 标记只决定「朝向」，具体像素由上面的 PORTRAIT_RATIO / LANDSCAPE_RATIO 决定。
# 认不出来的按「未标朝向」参数处理，不报错。
ORIENT_TOKENS = {
    "2:3": True, "3:2": False,
    "9:16": True, "16:9": False,
    "竖": True, "横": False,
    "竖屏": True, "横屏": False,
    "portrait": True, "landscape": False,
}

# 括号包起来的识别码（半角 [] 与全角 【】 都认；大小写不敏感）
ORIENT_RE = re.compile(
    r"[\[【]\s*(2:3|3:2|9:16|16:9|竖屏|横屏|竖|横|portrait|landscape)\s*[\]】]",
    re.IGNORECASE,
)


def split_orientation(text):
    """从提示词里抠出横竖屏标记。返回 (清理后的文本, True=竖屏 / False=横屏 / None=没标)。"""
    found = None
    for m in ORIENT_RE.finditer(text):
        if found is None:
            found = ORIENT_TOKENS.get(m.group(1).lower())
    if found is None:
        return text, None
    cleaned = ORIENT_RE.sub(" ", text)
    cleaned = re.sub(r"[ \t]{2,}", " ", cleaned).strip()
    return cleaned, found


def as_int(value, default):
    """把参数转成 int；空串 / None / 乱填都退回 default。

    必须容错：老工作流存的是按位置的 widgets_values，没有这几个新参数，
    前端会把它们当成空字符串塞进来，直接 int('') 会炸。
    """
    try:
        text = str(value).strip()
        if not text:
            return default
        return int(float(text))
    except (TypeError, ValueError):
        return default


def parse_ratio(text, default_ratio):
    """
    把用户填的 "2:3" / "16:9" 解析成 (宽, 高)。

    容错优先：全角冒号、斜杠、x、星号都当分隔符；写错了就用默认值，不报错、不中断批量。
    """
    raw = str(text or "").strip().lower()
    if raw:
        for ch in ("：", "/", "\\", "x", "*", "比"):
            raw = raw.replace(ch, ":")
        parts = [p.strip() for p in raw.split(":") if p.strip()]
        if len(parts) == 2:
            try:
                w, h = float(parts[0]), float(parts[1])
                if w > 0 and h > 0:
                    return w, h
            except ValueError:
                pass
    return default_ratio


def calc_size(portrait, short_edge,
              portrait_ratio=DEFAULT_PORTRAIT_RATIO,
              landscape_ratio=DEFAULT_LANDSCAPE_RATIO):
    """
    短边固定，按朝向各自的宽高比推另一边：
        竖屏：宽 = 短边，高 = 短边 × (高/宽)   → 2:3  + 1440 = 1440×2160
        横屏：高 = 短边，宽 = 短边 × (宽/高)   → 16:9 + 1440 = 2560×1440
    两边都对 8 取整（VAE 要求）。
    """
    s = max(64, as_int(short_edge, DEFAULT_SHORT_EDGE))
    s = int(round(s / 8.0)) * 8

    rw, rh = parse_ratio(
        portrait_ratio if portrait else landscape_ratio,
        (2.0, 3.0) if portrait else (16.0, 9.0),
    )
    factor = (rh / rw) if portrait else (rw / rh)
    factor = max(RATIO_MIN, min(RATIO_MAX, factor))   # 挡住 1:99 这种极端填法
    long_edge = int(round(s * factor / 8.0)) * 8
    return (s, long_edge) if portrait else (long_edge, s)


# ---------------------------------------------------------------- 读取与切分

def read_text(path):
    """读文本文件，自动识别编码。返回 (文本, 实际用的编码)。"""
    with open(path, "rb") as fp:
        raw = fp.read()
    for enc in ENCODINGS:
        try:
            return raw.decode(enc), enc
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", "replace"), "utf-8(有损)"


def split_entries(text, sep_mode="空行", custom_sep="",
                  skip_comments=True, merge_lines=True):
    """
    把一整份文本切成若干条提示词。

    sep_mode：
        空行   —— 一个或多个空行都算一次分隔（最稳，提示词里不会出现这种结构）
        ---    —— 单独一行三个及以上短横线（Markdown 分隔线习惯）
        自定义 —— 用 custom_sep 原样切
    """
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    if text.startswith("\ufeff"):
        text = text[1:]

    if skip_comments:
        kept = []
        for line in text.split("\n"):
            # 整行注释：替换成空行，而不是直接删掉 —— 这样它天然充当分隔，
            # 不会把注释行上下两条提示词粘成一条
            if line.lstrip().startswith(COMMENT_PREFIX):
                kept.append("")
                continue
            kept.append(line)
        text = "\n".join(kept)

    mode = str(sep_mode or "空行")
    if mode == "---":
        parts = re.split(r"(?m)^[ \t]*-{3,}[ \t]*$", text)
    elif mode == "自定义":
        sep = str(custom_sep or "")
        parts = text.split(sep) if sep else [text]
    else:
        parts = re.split(r"\n[ \t]*\n", text)

    entries = []
    for part in parts:
        s = part.strip()
        if not s:
            continue
        if merge_lines:
            # 一个文件 = 一句提示词：把条目内部的换行压成空格
            s = " ".join(line.strip() for line in s.split("\n") if line.strip())
        else:
            s = "\n".join(line.rstrip() for line in s.split("\n")).strip()
        if s:
            entries.append(s)
    return entries


def collect_entries(path, sep_mode, custom_sep, skip_comments, merge_lines):
    """读文件 + 切分，返回 (条目列表, 编码)。"""
    text, enc = read_text(path)
    return split_entries(text, sep_mode, custom_sep, skip_comments, merge_lines), enc


# ---------------------------------------------------------------- 节点

class PromptBatchLoopLoader:
    """📝 批量提示词顺序导入：一轮一条，跑完自动停"""

    CATEGORY = CATEGORY_LOADER
    FUNCTION = "run"
    RETURN_TYPES = ("STRING", "STRING", "INT", "INT", "INT", "STRING")
    RETURN_NAMES = ("提示词", "文件名", "序号", "宽", "高", "分辨率")
    OUTPUT_NODE = True
    DESCRIPTION = (
        "一个文本文件里放多条正面提示词（默认空行分隔），每轮工作流取一条，"
        "整轮跑完自动推进下一条，跑完自动停。和「📂 图像批量顺序导入」配对使用即可按顺序配图配词。"
        "提示词里写 [2:3] 或 [16:9] 就能自动出对应朝向的宽高（短边固定）："
        "竖屏 1440×2160、横屏 2560×1440，标记不会进提示词。"
    )

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "提示词文件": ("STRING", {
                    "default": DEFAULT_FILE,
                    "multiline": False,
                    "tooltip": "要读取的文本文件（.txt / .md 都行）。文件里每一条提示词之间用空行隔开。"
                               "点下面的「选择文件上传」按钮或直接把文件拖到节点上最省事；"
                               "也可以手填路径，正斜杠 / 和反斜杠 \\ 都能用，带引号也行。",
                }),
                "分隔符": (SEP_MODES, {
                    "default": "空行",
                    "tooltip": "空行：一条提示词和另一条之间空一行（推荐，提示词本身不可能是空行）。"
                               "---：单独一行三个短横线分隔。自定义：用下面那栏的字符串切。",
                }),
                "自定义分隔符": ("STRING", {
                    "default": "|||",
                    "multiline": False,
                    "tooltip": "仅「分隔符 = 自定义」时生效。会按这个字符串原样切分，注意别用逗号 / 分号 / 竖线（它们是提示词语法的一部分）。",
                }),
                "跳过注释行": ("BOOLEAN", {
                    "default": True,
                    "tooltip": "打开后，整行以 # 开头的行会被忽略，方便在文件里写备注。行内的 # 不受影响。",
                }),
                "合并条目内换行": ("BOOLEAN", {
                    "default": True,
                    "tooltip": "打开后，一条提示词内部的换行会被压成空格（保证「一条 = 一句」）。关掉则保留换行原样输出。",
                }),
                "起始索引": ("INT", {
                    "default": 0, "min": 0, "max": 999999, "step": 1,
                    "tooltip": "从第几条开始（0 = 第一条）。跑到一半中断了，下次从这里接着跑。",
                }),
                "加载数量": ("INT", {
                    "default": 0, "min": 0, "max": 999999, "step": 1,
                    "tooltip": "这一批最多处理多少条。0 = 全部。",
                }),
            },
            "optional": {
                "循环位置": ("INT", {
                    "default": 0, "min": 0, "max": 999999, "step": 1,
                    "tooltip": "内部参数：每轮由前端自动 +1，不要手动填。想指定从第几条开始请用上面的「起始索引」。",
                }),
                # ↓ 下面四个特意放在最后：老工作流存的是按顺序的位置值，插在前面会把参数错位
                "短边": ("INT", {
                    "default": DEFAULT_SHORT_EDGE, "min": 256, "max": 8192, "step": 8,
                    "tooltip": "固定短边像素（竖图管宽度、横图管高度），自动按 8 取整。"
                               "具体长边由下面两个比例参数决定，例如短边 1440 + 竖 2:3 = 1440×2160。",
                }),
                "未标朝向": (ORIENT_FALLBACK, {
                    "default": DEFAULT_ORIENT,
                    "tooltip": "提示词里没写 [2:3] / [16:9] 这类标记时，按这个朝向算。"
                               "这里只管「竖还是横」，具体比例看下面两个参数。"
                               "「竖屏 9:16」是旧写法，行为和「竖屏 2:3」一样。",
                }),
                "竖图比例": ("STRING", {
                    "default": DEFAULT_PORTRAIT_RATIO,
                    "multiline": False,
                    "tooltip": "竖屏的 宽:高，默认 2:3（短边 1440 → 1440×2160）。"
                               "想要 9:16 就填 9:16（→ 1440×2560），3:4 就填 3:4（→ 1440×1920）。"
                               "冒号 / 斜杠 / x 都认，填错自动退回 2:3，不会中断批量。",
                }),
                "横图比例": ("STRING", {
                    "default": DEFAULT_LANDSCAPE_RATIO,
                    "multiline": False,
                    "tooltip": "横屏的 宽:高，默认 16:9（短边 1440 → 2560×1440）。"
                               "想要 3:2 就填 3:2（→ 2160×1440），2:1 就填 2:1（→ 2880×1440）。"
                               "冒号 / 斜杠 / x 都认，填错自动退回 16:9，不会中断批量。",
                }),
            },
        }

    # ---------------------------------------------------------------- 执行

    def run(self, 提示词文件, 分隔符, 自定义分隔符, 跳过注释行, 合并条目内换行,
            起始索引, 加载数量, 循环位置=0, 短边=DEFAULT_SHORT_EDGE, 未标朝向=DEFAULT_ORIENT,
            竖图比例=DEFAULT_PORTRAIT_RATIO, 横图比例=DEFAULT_LANDSCAPE_RATIO):

        raw = str(提示词文件 or "").strip()
        if not raw:
            raise ValueError("还没有填「提示词文件」")
        path = resolve_file_path(raw)
        if not path:
            first = (raw.replace("\r", "").split("\n") or [raw])[0]
            raise ValueError(f"提示词文件不存在：{first}")

        entries, enc = collect_entries(path, 分隔符, 自定义分隔符, 跳过注释行, 合并条目内换行)
        if not entries:
            raise ValueError(
                f"这个文件里没有解析出任何提示词：{path}\n"
                f"→ 检查「分隔符」设置对不对；如果文件只有注释行或全空，也会是 0 条。"
            )

        start = max(0, int(起始索引))
        entries = entries[start:]
        limit = int(加载数量)
        if limit > 0:
            entries = entries[:limit]

        total = len(entries)
        if total == 0:
            raise ValueError(f"起始索引 {start} 已经超过文件里的条目数，这一批没有任何提示词。")

        # 越界防御：宁可停，也不要绕回第一条 —— 否则和另一个批量节点长度不一致时会无限出图
        idx = int(循环位置 or 0)
        forced_stop = False
        if idx < 0 or idx >= total:
            print(f"[GULU工具箱] 提示词循环位置 {idx} 超出范围 0~{total - 1}，按最后一条处理并结束")
            idx = max(0, total - 1)
            forced_stop = True

        prompt = entries[idx]
        name = os.path.basename(path)
        more = (not forced_stop) and (idx + 1 < total)

        # 横竖屏：先看提示词里的标记，没有就按「未标朝向」
        prompt, orient = split_orientation(prompt)
        if orient is None:
            fallback = str(未标朝向 or "").strip() or DEFAULT_ORIENT
            orient = fallback.startswith("竖")
        width, height = calc_size(orient, 短边, 竖图比例, 横图比例)
        res = f"{width}x{height}"
        orient_cn = "竖屏" if orient else "横屏"
        # 日志打印「实际生效」的比例：填错被退回默认时，这里会显示默认值，一眼能看出来
        rw, rh = parse_ratio(竖图比例 if orient else 横图比例,
                             (2.0, 3.0) if orient else (16.0, 9.0))
        raw_factor = (rh / rw) if orient else (rw / rh)
        clamped = max(RATIO_MIN, min(RATIO_MAX, raw_factor))
        ratio_cn = f"{rw:g}:{rh:g}"
        if abs(clamped - raw_factor) > 1e-6:
            ratio_cn += f"（已钳到 {clamped:g} 倍）"

        # 面板预览：压成一行、截断
        preview = " ".join(prompt.split())
        if len(preview) > 90:
            preview = preview[:90] + "…"

        print(f"[GULU工具箱] 提示词导入 {idx + 1}/{total}：{name}（{enc}） {len(prompt)} 字 · "
              f"{orient_cn} {ratio_cn} {res} "
              f"{'→ 自动继续下一条' if more else '→ 本批最后一条，结束'}")
        print(f"[GULU工具箱] 当前提示词：{preview}")

        return {
            "ui": {"gulu_show": [{
                "mode": "loop",
                "kind": "prompt",
                "name": name,
                "path": path,
                "index": idx,
                "total": total,
                "next": idx + 1,
                "more": more,
                "preview": preview,
                "text": prompt,          # 完整内容，给节点面板滚动显示
                "chars": len(prompt),
                "encoding": enc,
                "orient": orient_cn,
                "ratio": ratio_cn,
                "width": width,
                "height": height,
                "res": res,
            }]},
            "result": (prompt, name, idx, width, height, res),
        }
