# -*- coding: utf-8 -*-
"""
随机提示词引擎
------------------------------------------------------------------
纯标准库（json / random / re / threading），不碰 torch，可以脱离 ComfyUI 离线单测。

分工
    · **内容在 data/style_rules.json**：每档取哪些分类、用什么质量词、禁掉哪些词，
      全都在那张表里。改 json 不用重启（按 mtime 热读），代码不预设偏好。
    · **机制在这里**：seed 决定一切、去重、排序、人数基调、NSFW 开关、未成年过滤。

核心约定
    · **同 seed + 同参数 = 同结果**。前端「🎲 再摇一次」只是换一个 seed 预览，
      真正出图时后端用同一个 seed 重算，词序一个不差 —— 所见即所得。
"""

import json
import os
import random
import re
import threading

# ---------------------------------------------------------------- 路径

_HERE = os.path.dirname(os.path.abspath(__file__))
_DATA = os.path.join(os.path.dirname(_HERE), "data")
BANK_FILE = os.path.join(_DATA, "randprompt_tags.json")
RULES_FILE = os.path.join(_DATA, "style_rules.json")

# ---------------------------------------------------------------- 名字

STYLE_REAL = "真人写真"
STYLE_COS = "cosplay"
STYLE_ANIME = "动漫"
STYLE_NAMES = (STYLE_REAL, STYLE_COS, STYLE_ANIME)

MODE_PORTRAIT = "角色特写"
MODE_FULL = "全身立绘"
MODE_SCENE = "场景插画"
MODE_NAMES = (MODE_PORTRAIT, MODE_FULL, MODE_SCENE)

PERSON_CHOICES = ("1girl", "1boy", "2girls", "couple", "不限")
SEED_MAX = 0xFFFFFFFFFFFFFFFF

# ---------------------------------------------------------------- 机制用的常量（内容不在这里）

# 关掉 NSFW 时剔掉的成人标签
RAND_DENY = re.compile(r"\b(nsfw|explicit|questionable|sensitive|nude|topless|bottomless|rating)\b",
                       re.IGNORECASE)

# 「人数基调」相关：由参数统一决定，别处再冒出来就会打架
COUNT_WORDS = {
    "1girl", "1boy", "2girls", "2boys", "3girls", "3boys",
    "multiple girls", "multiple boys", "multiple_girls", "multiple_boys",
    "solo", "solo focus", "male focus", "female focus",
    "couple", "group", "crowd",
}
MALE_RE = re.compile(r"\b(boy|boys|man|men|male|multiple|crowd)\b", re.IGNORECASE)

# ★ 硬约束（不是内容偏好）：未成年指向词任何参数都摇不出来；开 NSFW 时连 teen 一起排。
#   这条写死在机制里，不进 style_rules.json。
MINOR_RE = re.compile(
    r"\b(child|children|loli|lolita|shota|toddler|kid|kids|"
    r"kindergarten|elementary|preschool|underage)\b", re.IGNORECASE)
TEEN_RE = re.compile(r"\b(teen|teenager|teenage)\b", re.IGNORECASE)

# 输出顺序：语义从「质量 → 流派 → 人称 → 身体 → 服饰 → 姿势 → 环境 → 光影 → 镜头 → 构图」
# pool_* 是「池子词库」的分类，紧跟在对应的手工分类后面
ORDER_IDS = [
    "style", "photogenre", "artist", "base",
    "pool_subject",
    "body", "pool_body", "skin",
    "hair", "pool_hair",
    "face", "pool_face", "expression",
    "clothing", "pool_clothing", "cosplay", "pool_color",
    "accessory",
    "pose", "pool_pose",
    "props", "environment", "pool_scene", "weather",
    "lighting", "pool_lighting", "camera", "pool_camera", "composition",
    "extra", "text",
    "pool_misc", "pool_nsfw",
]
_RANK = {cid: i for i, cid in enumerate(ORDER_IDS)}
_RANK_FIXED = -1
_RANK_OTHER = len(ORDER_IDS) + 10

KEEP_CHANCE = 0.78        # 场景内每个分类被选中的概率（人物基础必取）
NSFW_CHANCE = 0.85        # 开 NSFW 时掺成人标签的概率
NSFW_SECOND_CHANCE = 0.35 # 再掺第二个的概率

# ---------------------------------------------------------------- 池子词库
#
# data 里除了手工整理的 35 类，还有 12 个 pool_* 分类：
# 从「反推提示词池」的 4260 条正文里切出来的短语（出现 ≥2 次的 20208 条）。
# 它们是自然语言短语（"straight bangs across her forehead"），和手工标签风格不同，
# 所以单独放、按档位控制取几个，不掺进上面的分类表。

POOL_OFF = "关闭"
POOL_HIGH = "高频"
POOL_ALL = "全部"
POOL_MODES = (POOL_OFF, POOL_HIGH, POOL_ALL)

POOL_MIN_FREQ = {POOL_HIGH: 10, POOL_ALL: 2}   # 该档只取频次 ≥ 这个数的词
POOL_PICK = {POOL_HIGH: 3, POOL_ALL: 5}        # 额外抽几个词（不是每个分类都抽）
POOL_MAX_WORDS = {POOL_HIGH: 5, POOL_ALL: 7}   # 词数上限：5 词以上多半是切残的半句

# ---------------------------------------------------------------- 兜底配置
#
# style_rules.json 被删 / 改坏时用这一份，保证节点还能跑。
# 正常情况永远读 json —— 想改内容改 json，不要改这里。

DEFAULT_QUALITY = {
    STYLE_REAL: (("photorealistic", "写实照片"), ("detailed skin", "细腻皮肤")),
    STYLE_COS: (("photorealistic", "写实照片"), ("cosplay photo", "cos 照片")),
    STYLE_ANIME: (("masterpiece", "杰作"), ("best quality", "最佳质量")),
}

SCENES_ANIME = {
    MODE_PORTRAIT: ["base", "body", "hair", "face", "expression",
                    "clothing", "accessory", "lighting", "camera", "composition"],
    MODE_FULL: ["base", "body", "hair", "face", "expression", "pose",
                "clothing", "accessory", "lighting", "camera", "composition"],
    MODE_SCENE: ["base", "body", "hair", "face", "expression", "pose", "clothing",
                 "environment", "weather", "lighting", "props"],
}

_FALLBACK_DENY_REAL = re.compile(r"""
    \b(
    horns?|halo|wings?|tails?|antennae|feathers|claws?|fangs?|antlers?|mermaid|
    (?:fox|cat|rabbit|bunny|elf|bear|wolf|dog|mouse|horse|animal|beast|monster|
       dragon|demon|devil|angel|fairy|oni)\s+(?:ears?|tails?|horns?|wings?)|
    third\s+eye|pupils?|whisker\s+marks|doll\s+joints|mechanical\s+parts|robot|
    ahoge|hair\s+intakes|hair\s+flaps|drill\s+hair|twin\s+drills|tsurime|tareme|jitome|
    kemonomimi|catgirl|fox\s+girl|monster\s+girl|demon\s+girl|mecha\s+girl|cyborg|vampire|elf|chibi|
    cel\s+shading|lineart|flat\s+color|screentone|4koma|official\s+art|game\s+cg|
    promotional\s+art|concept\s+art|visual\s+novel|doujinshi|webtoon|ukiyo-e|pixel\s+art|
    anime|manga|comic\s+panel|character\s+sheet|reference\s+sheet|multiple\s+views|
    isometric\s+view|magic\s+circle|magical\s+girl|
    score_\d+|year_\d{4}|absurdres|highres|very\s+aesthetic|newest|
    masterpiece|best\s+quality|safe|sensitive|nsfw|explicit|rating
    )\b
""", re.IGNORECASE | re.VERBOSE)


def _fallback_style(style):
    """json 读不到时的兜底（和 style_rules.json 里的定义保持一致）。"""
    if style == STYLE_ANIME:
        return {"quality": DEFAULT_QUALITY[STYLE_ANIME],
                "cats": dict(SCENES_ANIME), "deny": []}

    head = ["base", "body", "skin", "hair", "face", "expression"]
    mid = ["clothing"] + (["cosplay"] if style == STYLE_COS else []) + ["accessory"]
    tail = ["lighting", "camera", "composition", "photogenre"]
    return {
        "quality": DEFAULT_QUALITY.get(style, DEFAULT_QUALITY[STYLE_ANIME]),
        "cats": {
            MODE_PORTRAIT: head + mid + tail,
            MODE_FULL: head + mid + ["pose"] + tail,
            MODE_SCENE: head + mid + ["pose", "environment", "weather", "props"] + tail,
        },
        "deny": [_FALLBACK_DENY_REAL] if style == STYLE_REAL else [],
    }


# ---------------------------------------------------------------- 标签库


class Bank:
    """标签库。按 mtime 判断是否过期 —— 改了 json 不用重启 ComfyUI。"""

    def __init__(self):
        self._lock = threading.Lock()
        self._mtime = None
        self._cats = {}

    def _load(self):
        try:
            mtime = os.path.getmtime(BANK_FILE)
        except OSError:
            mtime = None
        if mtime is not None and mtime == self._mtime and self._cats:
            return
        with open(BANK_FILE, "r", encoding="utf-8") as fp:
            data = json.load(fp)
        cats = {}
        for cat in data.get("cats", []):
            cid = str(cat.get("id") or "").strip()
            if not cid:
                continue
            tags = []
            for t in cat.get("tags", []):
                en = str(t.get("en") or "").strip()
                if not en:
                    continue
                # freq 只有池子词库（pool_*）才有，用来筛「高频 / 全部」
                try:
                    freq = int(t.get("freq") or 0)
                except (TypeError, ValueError):
                    freq = 0
                tags.append({"en": en, "zh": str(t.get("zh") or "").strip(), "freq": freq})
            if not tags:
                continue
            cats[cid] = {"id": cid, "name": cat.get("name") or cid,
                         "icon": cat.get("icon") or "", "tags": tags}
        self._cats, self._mtime = cats, mtime

    @property
    def cats(self):
        with self._lock:
            self._load()
            return dict(self._cats)

    @property
    def version(self):
        with self._lock:
            self._load()
            return (self._mtime, len(self._cats))

    def stats(self):
        with self._lock:
            self._load()
            cats = list(self._cats.values())
        return {
            "file": BANK_FILE,
            "rules_file": RULES_FILE,
            "cats": [{"id": c["id"], "name": c["name"], "icon": c["icon"],
                      "count": len(c["tags"])} for c in cats],
            "total": sum(len(c["tags"]) for c in cats),
            "unique": len({t["en"].lower() for c in cats for t in c["tags"]}),
            "modes": list(MODE_NAMES),
            "styles": list(STYLE_NAMES),
        }


BANK = Bank()


# ---------------------------------------------------------------- 内容配置


class Rules:
    """
    读 data/style_rules.json。
    每档支持三段：
        quality  [[英文, 中文], ...]          —— 含质量词时加什么
        cats     {场景: [分类 id, ...]}        —— 取词范围
        deny     [{pattern: 正则} 或 {words: [词]}] —— 该档禁掉的词
    """

    def __init__(self):
        self._lock = threading.Lock()
        self._mtime = None
        self._data = {}

    @staticmethod
    def _compile(items):
        regs = []
        for it in items or []:
            if not isinstance(it, dict):
                continue
            pat = it.get("pattern")
            if pat:
                try:
                    regs.append(re.compile(pat, re.IGNORECASE))
                except re.error as e:
                    print(f"[GULU工具箱] style_rules 里的正则写错了（已跳过）：{pat} → {e}")
            for w in it.get("words") or []:
                w = str(w).strip()
                if w:
                    regs.append(re.compile(r"\b" + re.escape(w) + r"\b", re.IGNORECASE))
        return regs

    def _load(self):
        try:
            mtime = os.path.getmtime(RULES_FILE)
        except OSError:
            mtime = None
        if mtime is not None and mtime == self._mtime and self._data:
            return
        styles = {}
        if mtime is not None:
            try:
                with open(RULES_FILE, "r", encoding="utf-8") as fp:
                    raw = json.load(fp)
                for name, cfg in (raw.get("styles") or {}).items():
                    if not isinstance(cfg, dict):
                        continue
                    quality = tuple(tuple(x) for x in (cfg.get("quality") or [])
                                    if isinstance(x, (list, tuple)) and len(x) >= 2)
                    cats = {str(m): [str(c) for c in (v or [])]
                            for m, v in (cfg.get("cats") or {}).items()}
                    styles[name] = {"quality": quality, "cats": cats,
                                    "deny": self._compile(cfg.get("deny"))}
            except Exception as e:
                print(f"[GULU工具箱] style_rules.json 读取失败，改用内置兜底：{e}")
        self._data, self._mtime = styles, mtime

    @property
    def version(self):
        with self._lock:
            self._load()
            return (self._mtime, len(self._data))

    def get(self, style):
        with self._lock:
            self._load()
            return self._data.get(style) or {}


RULES = Rules()


def style_cfg(style):
    """取某一档配置；json 缺这一档时用兜底。"""
    cfg = RULES.get(style)
    if cfg and cfg.get("cats"):
        return cfg
    return _fallback_style(style)


def cats_for(style, mode):
    """按 风格 × 取景 取分类表（顺序 = seed 消耗顺序）。"""
    cfg = style_cfg(style)
    cats = (cfg.get("cats") or {}).get(mode)
    if cats:
        return cats
    if style == STYLE_ANIME:
        return SCENES_ANIME.get(mode, SCENES_ANIME[MODE_FULL])
    return (cfg.get("cats") or {}).get(MODE_FULL, list(SCENES_ANIME[MODE_FULL]))


# ---------------------------------------------------------------- 工具


def is_nsfw_cat(cid):
    """成人分类。注意 pool_nsfw 不以 nsfw 开头，必须单独认，否则关 NSFW 时会被「拉满」漏出来。"""
    cid = str(cid)
    return cid.startswith("nsfw") or cid == "pool_nsfw"


def split_words(text):
    """把用户填的「固定词 / 排除词」切成词条。逗号、分号、顿号、换行都当分隔。"""
    out = []
    for piece in re.split(r"[,，;；、\n\r]+", str(text or "")):
        s = piece.strip()
        if s:
            out.append(s)
    return out


def est_tokens(text):
    """粗略估 token：英文里 4 个字符 ≈ 1 个 token（和原页面同一口径）。"""
    return (len(text) + 3) // 4


def _norm_seed(seed):
    try:
        s = int(seed)
    except (TypeError, ValueError):
        s = 0
    if s < 0:
        s = -s
    return s % (SEED_MAX + 1)


# 过滤后的分类池缓存：key = (库版本, 配置版本, 风格, NSFW, 分类)
_POOL_CACHE = {}


def _pool(cid, cats, style, nsfw, deny, bank_ver, rules_ver):
    key = (bank_ver, rules_ver, style, nsfw, cid)
    hit = _POOL_CACHE.get(key)
    if hit is not None:
        return hit

    c = cats.get(cid)
    if not c:
        _POOL_CACHE[key] = []
        return []

    tags = c["tags"]
    if not nsfw:
        tags = [t for t in tags if not RAND_DENY.search(t["en"])]
    # 未成年指向词：永远排掉；开 NSFW 时连 teen 一起排
    tags = [t for t in tags if not MINOR_RE.search(t["en"])]
    if nsfw:
        tags = [t for t in tags if not TEEN_RE.search(t["en"])]
    if deny:
        tags = [t for t in tags if not any(r.search(t["en"]) for r in deny)]

    if len(_POOL_CACHE) > 4000:      # 改过几次配置后的兜底清理
        _POOL_CACHE.clear()
    _POOL_CACHE[key] = tags
    return tags


# ---------------------------------------------------------------- 主流程


def roll(seed=0, style=STYLE_REAL, mode=MODE_FULL, person="1girl", quality=True,
         nsfw=False, max_rand=False, extra_n=8, fixed="", exclude="",
         pool_mode=POOL_OFF):
    """
    摇一套提示词。

    seed      固定种子（同种子 + 同参数 = 同结果）
    style     真人写真 / cosplay / 动漫（取词范围与质量词见 style_rules.json）
    mode      角色特写 / 全身立绘 / 场景插画
    person    人数基调：1girl / 1boy / 2girls / couple / 不限
    quality   含质量词
    nsfw      含 NSFW
    max_rand  随机性拉满（额外从全部分类里补 extra_n 个）
    extra_n   拉满时补几个（2~20）
    fixed     手填的固定词，原样放最前
    exclude   排除词，命中的标签不会被摇到（子串匹配）
    pool_mode 池子词库：关闭 / 高频(≥10) / 全部(≥2)；开启时额外抽 3~5 个短语
    """
    seed = _norm_seed(seed)
    rng = random.Random(seed)
    cats = BANK.cats

    style = style if style in STYLE_NAMES else STYLE_REAL
    mode = mode if mode in MODE_NAMES else MODE_FULL
    person = person if person in PERSON_CHOICES else "1girl"
    pool_mode = pool_mode if pool_mode in POOL_MODES else POOL_OFF

    cfg = style_cfg(style)
    scene_ids = cats_for(style, mode)
    deny = cfg.get("deny") or []
    quality_tags = cfg.get("quality") or DEFAULT_QUALITY.get(style, DEFAULT_QUALITY[STYLE_ANIME])

    fixed_words = split_words(fixed)
    excl = [w.lower() for w in split_words(exclude)]

    out = []
    seen = set()

    def blocked(en):
        low = en.lower()
        if low in seen:
            return True
        for w in excl:
            if w in low:
                return True
        return False

    def push(en, zh, cat_id, rank=None, allow_count=False):
        en = str(en or "").strip()
        if not en or blocked(en):
            return False
        # 人数基调定了以后，别处再冒出 solo / duo / group / 2girls 就会打架
        if not allow_count and person != "不限" and en.lower() in COUNT_WORDS:
            return False
        seen.add(en.lower())
        out.append({
            "en": en, "zh": str(zh or "").strip(), "cat": cat_id,
            "rank": _RANK.get(cat_id, _RANK_OTHER) if rank is None else rank,
        })
        return True

    # 版本号在这里取一次就够：每次取词都去 stat 文件会白烧一倍时间
    bank_ver, rules_ver = BANK.version, RULES.version

    def pool(cid):
        return _pool(cid, cats, style, nsfw, deny, bank_ver, rules_ver)

    def pick(cid):
        p = pool(cid)
        return rng.choice(p) if p else None

    # 1) 手填固定词（用户写什么就是什么，不参与人数过滤）
    for w in fixed_words:
        push(w, "", "fixed", _RANK_FIXED, allow_count=True)

    # 2) 质量词（按档取，见 style_rules.json）
    if quality:
        for en, zh in quality_tags:
            push(en, zh, "style")

    # 3) 画师：只有「动漫」档参与（配置里把 artist 放进 cats 也一样，这里保证不限风格都能带）
    if style == STYLE_ANIME:
        t = pick("artist")
        if t:
            push(t["en"], t["zh"], "artist")

    # 4) 人数基调
    if person != "不限":
        push(person, "", "base", allow_count=True)

    # 5) 人物基础：再补一个非人数词（种族 / 职业 / 肤色 / 特征）
    base_pool = [t for t in pool("base")
                 if not MALE_RE.search(t["en"])
                 and (person == "不限" or t["en"].lower() not in COUNT_WORDS)]
    if base_pool:
        t = rng.choice(base_pool)
        push(t["en"], t["zh"], "base")

    # 6) 其余分类：各 78% 概率
    for cid in scene_ids:
        if cid == "base":
            continue
        if rng.random() < KEEP_CHANCE:
            t = pick(cid)
            if t:
                push(t["en"], t["zh"], cid)

    # 7) 池子词库：从 pool_* 里挑几个短语（不是每个分类都抽，避免词串炸长）
    if pool_mode != POOL_OFF:
        min_freq = POOL_MIN_FREQ.get(pool_mode, 10)
        max_words = POOL_MAX_WORDS.get(pool_mode, 5)
        want = POOL_PICK.get(pool_mode, 3)
        ids = [cid for cid in cats if cid.startswith("pool_")]
        if not nsfw:
            ids = [cid for cid in ids if cid != "pool_nsfw"]
        order = list(ids)
        rng.shuffle(order)          # 用 rng，同 seed 同顺序
        got = 0
        for cid in order:
            if got >= want:
                break
            p = [t for t in pool(cid)
                 if t.get("freq", 0) >= min_freq
                 and len(t["en"].split()) <= max_words]
            if not p:
                continue
            t = rng.choice(p)
            if push(t["en"], t["zh"], cid):
                got += 1

    # 8) NSFW：额外掺 1~2 个成人分类
    if nsfw and rng.random() < NSFW_CHANCE:
        # 池子关着时不许从 pool_nsfw 掺 —— 否则「关闭」就不是真的关闭
        nsfw_ids = [cid for cid in cats if is_nsfw_cat(cid)
                    and (pool_mode != POOL_OFF or not cid.startswith("pool_"))]

        if nsfw_ids:
            cid = rng.choice(nsfw_ids)
            t = pick(cid)
            if t:
                push(t["en"], t["zh"], cid)
            if rng.random() < NSFW_SECOND_CHANCE:
                cid2 = rng.choice(nsfw_ids)
                t2 = pick(cid2)
                if t2:
                    push(t2["en"], t2["zh"], cid2)

    # 9) 随机性拉满
    if max_rand:
        n = max(2, min(20, int(extra_n or 8)))
        # 画师只在动漫档参与；池子词库关着时也不许从 pool_* 补词（否则「关闭」形同虚设）
        skip = {"negative"} if style == STYLE_ANIME else {"negative", "artist"}
        if pool_mode == POOL_OFF:
            skip |= {cid for cid in cats if cid.startswith("pool_")}
        ok_ids = [cid for cid in cats
                  if cid not in skip and (nsfw or not is_nsfw_cat(cid))]
        used_cats = {t["cat"] for t in out}
        for _ in range(n):
            cand = [cid for cid in ok_ids if cid not in used_cats] or ok_ids
            if not cand:
                break
            cid = rng.choice(cand)
            t = pick(cid)
            if t:
                push(t["en"], t["zh"], cid)     # 记真实分类，排序才对得上
                used_cats.add(cid)

    # 10) 按语义顺序排
    out.sort(key=lambda x: x["rank"])

    text = ", ".join(t["en"] for t in out)
    return {
        "seed": seed,
        "style": style,
        "mode": mode,
        "person": person,
        "pool_mode": pool_mode,
        "tags": [{"en": t["en"], "zh": t["zh"], "cat": t["cat"]} for t in out],
        "text": text,
        "count": len(out),
        "tokens": est_tokens(text),
    }
