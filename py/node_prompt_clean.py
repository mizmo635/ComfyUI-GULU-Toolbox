# -*- coding: utf-8 -*-
"""
节点主体：🧹 提示词清洗（反推）

把视觉模型反推出的 caption 洗成可直接喂编码器的单段提示词。
只做机械替换，不改写语义、不增删画面内容。

处理项：
    ① 引号连同内容删除（图内文字一律不出现）
    ② 多段 / 换行 → 单段
    ③ 白 / 黑腿部衣物 → 固定写法 white stockings / black stockings，砍掉覆盖范围描述
    ④ 程度副词（slightly 等）、sheer / transparent 类违禁词、hedge 词删除
    ⑤ 缺失清单子句（no X / nothing / is not visible …）删除
    ⑥ 悬空残句删除、标点缝合、句首大写收尾

配套提示词：系统提示词-非裸露擦边反推版-HY5-无字版.txt
单独脚本版：G:\\AIgo\\scripts\\_clean_prompt.py（逻辑与本节点一致）
"""

import re

from .core import CATEGORY_TEXT

ADVERBS = [
    "slightly", "mildly", "faintly", "subtly", "somewhat", "rather",
    "fairly", "quite", "mostly", "partially", "nearly", "almost",
    "roughly", "approximately", "gently",
]

HEDGES = [
    "appear", "appears", "appeared", "seem", "seems", "seemed",
    "likely", "possibly", "maybe", "perhaps",
]

STRIP_WORDS = ["sheer", "transparent", "see-through", "fishnet", "denier", "glossy"]

SWAP = [
    (r"\bswoosh(?:es|-like)?\b", "curved stripe"),
    (r"\blogos?\b", "emblem"),
    (r"\bbranded\b", "marked"),
    (r"\bappears? to be\b", "is"),
    (r"\bseems? to be\b", "is"),
    (r"\byoung adult woman\b", "adult woman"),
    (r"\byoung woman\b", "adult woman"),
    (r"\bgirl\b", "woman"),
    (r"\b(?:Chinese|Japanese|Korean|Latin|Cyrillic|Arabic)\s+(?:characters?|letters?|script|text)\b",
     "rows of small printed marks"),
    (r"\b\w*\s*script\s*text\b", "printed marks"),
    (r"\s*\bscript\b\s*", " "),
]

ABSENCE = re.compile(
    r"\b(no|nothing|none|without|absent|missing)\b|\b(is|are)\s+not\s+(visible|present)\b"
    r"|\bnot\s+(visible|present)\b|\bother than\b|\bexcept\b", re.I)

STOCK = re.compile(r"\b(white|black)\b[\w\- ]{0,28}?\b(stockings?|thigh-highs?|socks?)\b", re.I)
COVER = re.compile(r"\b(white|black) stockings\b[^,.;]*", re.I)

_PREPS = {"above", "below", "behind", "under", "underneath", "next", "across",
          "near", "around", "beside", "along", "inside", "outside", "over", "beyond"}

DANGLE = re.compile(r"\b(with|and|but|though|by|of|to|has|had|holding|in|on|at|as|from|near)$", re.I)


def _fix_sentence(s):
    """词级替换：违禁词 / 副词 / hedge / 品牌暗示 / 腿部衣物固定写法。"""
    s = re.sub(r"\s+", " ", s).strip(" ,;")
    for w in STRIP_WORDS:
        s = re.sub(r"\b" + re.escape(w) + r"\s*", "", s, flags=re.I)
    for w in ADVERBS:
        s = re.sub(r"\b" + re.escape(w) + r"\s+", "", s, flags=re.I)
    for w in HEDGES:
        s = re.sub(r"\b" + re.escape(w) + r"\b\s*", "", s, flags=re.I)
    for pat, rep in SWAP:
        s = re.sub(pat, rep, s, flags=re.I)
    s = STOCK.sub(lambda m: m.group(1).lower() + " stockings", s)
    s = re.sub(r"\b(white|black) stockings stockings\b", r"\1 stockings", s, flags=re.I)
    s = re.sub(r"\b\d{1,2}:\d{2}\b", "a small readout", s)
    s = re.sub(r"\b\d{4}[/-]\d{1,2}[/-]\d{1,2}\b", "", s)
    return s


def _trim_dangle(s):
    """反复剪掉句尾悬挂的介词 / 连词 / 残词。"""
    for _ in range(3):
        t = DANGLE.sub("", s).strip(" ,;")
        t = re.sub(r"\s+([,.;])", r"\1", t)
        if t == s:
            break
        s = t
    return s


def clean_prompt(t):
    """主入口：caption → 单段提示词。空输入返回空串。"""
    if not t:
        return ""

    # ① 引号连同内容删除
    t = re.sub(r"\"[^\"]*\"|“[^”]*”|(?<![A-Za-z])'[^']{2,}'(?![A-Za-z])", "", t)
    t = t.replace('"', "").replace("“", "").replace("”", "")
    t = re.sub(r"\s+", " ", t).strip()

    out = []
    for sent in re.split(r"(?<=[.!?])\s+", t):
        sent = sent.strip()
        if not sent:
            continue

        # ⑤ 缺失清单子句按逗号 / 分号切开后整条丢弃
        clauses = re.split(r"(?<=,)\s+|;\s+", sent)
        kept = [c for c in clauses if not ABSENCE.search(c)]
        if len(kept) != len(clauses):
            sent = " ".join(kept)
            sent = re.sub(r"^[\s,;.]+", "", sent)
            if len(re.findall(r"[A-Za-z]+", sent)) < 4:
                continue

        sent = _fix_sentence(sent)
        sent = COVER.sub(lambda m: m.group(1).lower() + " stockings", sent)
        sent = _trim_dangle(sent)
        if not sent.endswith((".", "!", "?")):
            sent += "."

        # ⑥ 残句：太短直接丢；以介词开头的碎句也丢；但「白/黑 stockings.」保留
        words = re.findall(r"[A-Za-z']+", sent)
        if len(words) < 3:
            if re.fullmatch(r"(white|black) stockings\.", sent, re.I):
                out.append(sent[0].upper() + sent[1:])
            continue
        if len(words) < 5 and words[0].lower() in _PREPS:
            continue
        out.append(sent)

    res = " ".join(out)
    res = re.sub(r"\s+([,.;])", r"\1", res)
    res = re.sub(r"([,;])\s*([.;])", r"\2", res)
    res = re.sub(r",\s*,", ",", res)
    res = re.sub(r"\.\s*\.", ".", res)
    res = re.sub(r"\s{2,}", " ", res).strip(" ,;.")

    parts = re.split(r"(?<=[.!?])\s+", res)
    parts = [p[0].upper() + p[1:] if p and p[0].islower() else p for p in parts]
    res = " ".join(parts)
    return res + "." if res and res[-1] not in ".!?" else res


class PromptCleanCN:
    """🧹 提示词清洗（反推）—— STRING → STRING"""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "text": ("STRING", {"forceInput": True}),
                "enabled": ("BOOLEAN", {"default": True,
                                        "label_on": "清洗",
                                        "label_off": "原样输出",
                                        "tooltip": "关掉则原样透传，方便对比清洗前后"}),
            }
        }

    RETURN_TYPES = ("STRING",)
    RETURN_NAMES = ("text",)
    FUNCTION = "run"
    CATEGORY = CATEGORY_TEXT
    OUTPUT_NODE = False

    def run(self, text, enabled=True):
        out = clean_prompt(text) if enabled else (text or "")
        print("[GULU提示词清洗] %d -> %d 字符" % (len(text or ""), len(out)))
        return (out,)
