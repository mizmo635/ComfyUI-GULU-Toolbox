/**
 * ComfyUI 图像后处理工具箱 · 前端
 * ------------------------------------------------------------------
 * 只做一件事：参数显隐联动。
 * 切换「保存格式 / 水印来源 / 水印位置 / 保存位置」时，
 * 只保留当前用得到的参数，面板保持清爽。
 */

const ITP_APP =
  (typeof window !== "undefined" && window.comfyAPI && window.comfyAPI.app)
    ? (window.comfyAPI.app.app || window.comfyAPI.app)
    : null;

const ITP_MIN_W = 320;

/**
 * 按需拿 ComfyUI 的 app 实例。
 * 不能在脚本加载时缓存 —— 新版前端的 comfyAPI.app 层级会变，
 * 早取会拿到没有 api / queuePrompt 的命名空间对象。
 */
function itpApp() {
  let c = window.comfyAPI && window.comfyAPI.app;
  for (let i = 0; i < 6 && c; i++) {
    if (typeof c.queuePrompt === "function" && c.graph && c.api) return c;
    c = c.app || null;
  }
  return null;
}

/* 每个节点各自一份配置：
 *   rules —— 显隐联动规则 { 控制控件: { 被控控件: 显示条件 } }
 *   hide  —— 永远不显示的控件（内部参数）
 *   panel —— 节点下方的小面板："size" = 显示计算后的宽高
 */
const ITP_NODES = {
  ImagePostExportCN: {
    rules: {},          // 下面填
    hide: [],
  },
  ImageBatchLoopLoader: {
    rules: {},
    hide: [],
    loop: true,         // 前端驱动顺序推进
    panel: "loader",    // 图 + 下方信息条
  },
  ImageEdgeResizeCN: {
    rules: {},
    hide: [],
    panel: "size",      // 显示计算后的宽高
    // 老工作流按位置存 widgets_values，没有「目标宽度 / 目标高度」→ 前端塞空串，
    // ComfyUI 执行前校验 INT 时会 int('') 直接炸（根本进不到后端 run）。
    // 这里补成 0 = 走原来的按边压缩，和后端默认值一致。
    defaults: { "目标宽度": 0, "目标高度": 0 },
  },
  ImageRatioSizeCN: {
    rules: {},
    hide: [],
    panel: "size",      // 和按边压缩共用尺寸面板
  },
  LoRACycleCN: {
    rules: {},
    hide: ["循环位置"],  // 内部推进参数，界面上不显示
    loop: true,          // 前端驱动轮转
    panel: "lora",       // 显示 第 x/y 个 + 当前 LoRA
  },
  PromptBatchLoopLoader: {
    rules: {},           // 下面填
    hide: ["循环位置"],
    loop: true,          // 和图片批量同一套推进机制
    panel: "prompt",     // 显示 第 x/y 条 + 文件名 + 提示词预览
    pick: { widget: "提示词文件", label: "📂 选择文件上传", accept: ".txt,.md,.text,text/plain" },
    // 老工作流存的是按位置的 widgets_values，没有这两项 → 前端会塞空串，
    // 后端 int('') 会炸，所以这里补成默认值（与后端 DEFAULT_SHORT_EDGE 保持一致）
    defaults: {
      "短边": 1440, "未标朝向": "竖屏 2:3",
      "竖图比例": "2:3", "横图比例": "16:9",
    },
  },
  GuluPromptExtractCN: {
    rules: {},
    hide: [],
    pick: { widget: "图片路径", label: "📂 选择图片上传", accept: "image/*" },
  },
  PromptPrefixCN: {
    rules: {},
    hide: ["词段清单"],   // 数据容器，前端面板接管编辑
    panel: "prefix",      // 词段编辑器 + 拼接结果预览
  },
  MultiLoraLoaderCN: {
    rules: {},
    hide: ["LoRA清单"],   // 数据容器，前端面板接管编辑
    panel: "mlora",       // 可拖拽排序的多 LoRA 清单
  },
  GuluEditLoadCN: {
    rules: {},
    // 「框选」是纯数据容器（"x,y,w,h"），靠右键模态写，手填文本框只会占一大块地方
    hide: ["框选"],
    panel: "edit",        // 原图预览 + 右键框选
    // 复用插件通用的「选择文件上传」+ 拖放：选/拖图片 → 复制进 input → 自动填「图片路径」
    pick: { widget: "图片路径", label: "📂 选择图片上传", accept: "image/*" },
  },
  GuluEditCompositeCN: {
    rules: {},
    hide: [],
    panel: "editcomp",    // 合成结果预览
  },
};


const ITP_SIZE_PANEL_H = 64;

/* ==================================================================
 * 显隐规则：{ 控制控件: { 被控控件: 显示条件 } }
 * 条件可以是 字符串 / 数组 / 函数
 * ================================================================== */
const ITP_EXPORT_RULES = {
  保存格式: {
    JPG质量: ["JPG"],
    PNG压缩等级: ["PNG"],
    PNG写入工作流: ["PNG"],
  },

  水印来源: {
    水印文件: ["水印文件"],
    水印位置: ["水印文件", "接入图像端口"],
    水印宽度: ["水印文件", "接入图像端口"],
    不透明度: ["水印文件", "接入图像端口"],
    旋转角度: ["水印文件", "接入图像端口"],
    水印边距X: ["水印文件", "接入图像端口"],
    水印边距Y: ["水印文件", "接入图像端口"],
    水印间距: ["水印文件", "接入图像端口"],
  },

  水印位置: {
    // 平铺时不用边距，九宫格时不用间距
    水印边距X: (v) => v !== "平铺",
    水印边距Y: (v) => v !== "平铺",
    水印间距: ["平铺"],
  },

  保存位置: {
    子文件夹: (v) => typeof v === "string" && v.indexOf("自定义") < 0,
    自定义路径: (v) => typeof v === "string" && v.indexOf("自定义") >= 0,
  },
};

ITP_NODES.ImagePostExportCN.rules = ITP_EXPORT_RULES;

/* 提示词批量导入：只有选「自定义」时才显示自定义分隔符那一栏 */
const ITP_PROMPT_RULES = {
  分隔符: {
    自定义分隔符: ["自定义"],
  },
};

ITP_NODES.PromptBatchLoopLoader.rules = ITP_PROMPT_RULES;

/* ==================================================================
 * 工具
 * ================================================================== */

function itpMatch(cond, value) {
  if (typeof cond === "function") {
    try { return !!cond(value); } catch (e) { return true; }
  }
  if (Array.isArray(cond)) return cond.indexOf(value) >= 0;
  return cond === value;
}

function itpShow(widget, show) {
  if (!widget) return;
  widget.hidden = !show;
  // 文本 / 数字类控件是 DOM 元素，要一起隐藏，否则会留一块空白
  const els = [widget.element, widget.inputEl, widget.labelEl];
  for (const el of els) {
    if (el && el.style) el.style.display = show ? "" : "none";
  }
}

/**
 * 只补宽度，**彻底不碰高度**。
 *
 * ★★★ 血泪判据：绝不能用 `node.computeSize()[1]` 去 max 高度。
 *   ComfyUI 的 DOM widget 高度会反向参与节点布局，面板高度若按 node.size
 *   反推，两边就互相喂 —— computeSize 只要比实际多算几像素（slot / padding），
 *   每调用一次就长一截，表现为「怎么拉都变长」。
 *
 *   现在高度只有三个来源，全部与 computeSize 无关：
 *     ① 用户拖节点右下角；
 *     ② 列表节点由行数决定的固定高度（itpAddListResize 里 setSize）；
 *     ③ 图片预览走 canvas 绘制，根本不参与布局。
 */
function itpFit(node, minW) {
  try {
    const curW = node.size ? node.size[0] : 0;
    const curH = node.size ? node.size[1] : 0;
    const w = Math.max(minW || ITP_MIN_W, curW);
    if (Math.abs(w - curW) > 0.5) node.setSize([w, curH]);
  } catch (e) { /* 忽略 */ }
}


function itpDirty(node) {
  try {
    if (node.setDirtyCanvas) node.setDirtyCanvas(true, true);
    else if (node.graph && node.graph.setDirtyCanvas) node.graph.setDirtyCanvas(true, true);
  } catch (e) { /* 忽略 */ }
}

/** 按当前参数值刷新一次显隐 */
function itpRefresh(node, rules) {
  const find = (name) => node.widgets && node.widgets.find((w) => w.name === name);
  for (const ctrlName of Object.keys(rules || {})) {
    const ctrl = find(ctrlName);
    if (!ctrl) continue;
    const map = rules[ctrlName];
    for (const targetName of Object.keys(map)) {
      itpShow(find(targetName), itpMatch(map[targetName], ctrl.value));
    }
  }
}

/* ==================================================================
 * 尺寸面板（按边压缩节点专用）
 * 只显示计算后的宽高文字，不出图。
 * 颜色全部用 inherit / opacity，跟着主题走，深浅色都不糊。
 * ================================================================== */

function itpDiv(css, text) {
  const el = document.createElement("div");
  el.style.cssText = css;
  if (text != null) el.textContent = text;
  return el;
}

/* ==================================================================
 * 列表拉伸条：高度 = 「可见行数 × 行高」的固定值（唯一稳定解）
 * ------------------------------------------------------------------
 * ★★★ 为什么不能按 node.size 反推面板高度（踩了三次）：
 *   ComfyUI 拖右下角结束时执行 `size[1] = max(node.computeSize()[1], size[1])`，
 *   而 computeSize 若又读 node.size，两者互为输入 → 正反馈。只要 computeSize
 *   比节点总高多算几像素（slot / padding / 行距），每帧就被 max 顶一点，
 *   表现为**不拖也变长、怎么拖都变长**。任何「自适应」公式最终都会漂。
 *   唯一稳定解：computeSize 返回**不读 node.size 的常量**。
 *
 * 做法：列表下方一条 `···`，按住上下拖 = 改可见行数，
 * 同步改 rowsBox 的 max-height + widget.computeSize + 节点尺寸。
 * 行数写进 localStorage，重开工作流还在。
 *
 * 想看到更多行 → 拖 `···` 往下（不是拖节点右下角）。
 * ================================================================== */

const ITP_VIEW_STORE = "gulu.panel.viewrows.v1";

function itpLoadViewRows(key, def) {
  try {
    const o = JSON.parse(localStorage.getItem(ITP_VIEW_STORE) || "{}");
    const v = Number(o[key]);
    if (isFinite(v) && v >= 2) return Math.round(v);
  } catch (e) { /* 隐身模式 / 禁 localStorage，忽略 */ }
  return def;
}

function itpSaveViewRows(key, n) {
  try {
    const o = JSON.parse(localStorage.getItem(ITP_VIEW_STORE) || "{}");
    o[key] = Math.round(n);
    localStorage.setItem(ITP_VIEW_STORE, JSON.stringify(o));
  } catch (e) { /* 忽略 */ }
}

/**
 * ctx = {
 *   node, widget, rowsBox, host, before?(可选), key,
 *   rowH, defRows, minRows, maxRows, minW?, minH?,
 *   totalH(viewRows) -> 面板总像素高（**必须只由 viewRows 决定**）
 * }
 */
function itpAddListResize(ctx) {
  const node = ctx.node;
  const widget = ctx.widget;
  const rowsBox = ctx.rowsBox;
  const rowH = Math.max(8, ctx.rowH || 26);
  const defRows = Math.max(1, ctx.defRows || 6);
  const minRows = Math.max(1, ctx.minRows || 2);
  const maxRows = Math.max(minRows, ctx.maxRows || 40);
  const minW = Math.max(120, ctx.minW || ITP_MIN_W);
  const totalH = (v) => {
    const f = ctx.totalH;
    return Math.max(60, (typeof f === "function") ? f(v) : (v * rowH + 80));
  };

  let view = itpLoadViewRows(ctx.key, defRows);
  const clampN = (n) => Math.max(minRows, Math.min(maxRows, Math.round(n)));

  function apply(save) {
    view = clampN(view);
    if (rowsBox) {
      rowsBox.style.maxHeight = (view * rowH) + "px";
      rowsBox.style.flex = "0 1 auto";
      rowsBox.style.minHeight = "0";
      rowsBox.style.overflowY = "auto";
      rowsBox.style.overflowX = "hidden";
    }
    // 固定值：只由 view 决定，绝不读 node.size（读它就是正反馈）
    widget.computeSize = function (width) {
      return [Math.max(minW, width || minW), totalH(view)];
    };
    if (save) itpSaveViewRows(ctx.key, view);
    try {
      const target = totalH(view);
      const w = Math.max(minW, (node.size && node.size[0]) || 0);
      if (!node.size || Math.abs(node.size[1] - target) > 0.5 ||
          Math.abs(node.size[0] - w) > 0.5) {
        node.setSize([w, Math.max(60, target)]);
      }
    } catch (e) { /* 忽略 */ }
    itpDirty(node);
  }

  // 头部/底部/预览行不被压扁，只有 rowsBox 能伸缩
  if (ctx.host && ctx.host.children) {
    for (const el of Array.from(ctx.host.children)) {
      if (el === rowsBox) continue;
      el.style.flex = "0 0 auto";
      el.style.minHeight = "0";
    }
  }

  apply(false);

  const bar = itpDiv(
    "flex:none;height:12px;display:flex;align-items:center;justify-content:center;" +
    "cursor:ns-resize;user-select:none;touch-action:none;color:inherit;" +
    "font-size:11px;line-height:1;letter-spacing:3px;opacity:.45;",
    "···"
  );
  bar.title = "按住上下拖动 = 改可见行数（会记住）。列表面板的高度由行数决定，拖节点右下角无效。";

  bar.addEventListener("pointerdown", (ev) => {
    ev.preventDefault();
    ev.stopPropagation();          // 别让 ComfyUI 把这当成拖动整个节点
    const startY = ev.clientY;
    const startView = view;
    // 画布可能被缩放：屏幕像素差要除 scale 才是节点坐标里的像素
    const ds = itpApp() && itpApp().canvas && itpApp().canvas.ds;
    const scale = (ds && ds.scale) ? ds.scale : 1;
    bar.style.opacity = "1";
    bar.style.background = "rgba(124,156,255,.18)";
    bar.style.borderRadius = "4px";

    function move(e) {
      e.preventDefault();
      const next = clampN(startView + Math.round((e.clientY - startY) / (rowH * scale)));
      if (next !== view) { view = next; apply(false); }
    }
    function up() {
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", up);
      bar.style.opacity = "";
      bar.style.background = "";
      bar.style.borderRadius = "";
      itpSaveViewRows(ctx.key, view);
      itpDirty(node);
    }
    document.addEventListener("pointermove", move, { passive: false });
    document.addEventListener("pointerup", up);
  });

  if (ctx.before && ctx.host && ctx.host.insertBefore) ctx.host.insertBefore(bar, ctx.before);
  else if (ctx.host) ctx.host.appendChild(bar);

  return { get view() { return view; }, setView: (n) => { view = clampN(n); apply(true); } };
}

function itpBuildSizePanel(node) {
  const wrap = itpDiv(
    "display:flex;flex-direction:column;justify-content:center;gap:2px;" +
    "padding:4px 8px 8px;box-sizing:border-box;color:inherit;" +
    "font-family:system-ui,'Segoe UI','Microsoft YaHei',sans-serif;"
  );
  const big = itpDiv(
    "font-size:19px;font-weight:600;line-height:1.25;text-align:center;" +
    "letter-spacing:.6px;color:inherit;white-space:nowrap;overflow:hidden;" +
    "text-overflow:ellipsis;",
    "— × —"
  );
  const sub = itpDiv(
    "font-size:11px;line-height:1.4;text-align:center;opacity:.6;color:inherit;" +
    "white-space:nowrap;overflow:hidden;text-overflow:ellipsis;",
    "执行后显示计算出的宽高"
  );
  wrap.appendChild(big);
  wrap.appendChild(sub);

  const widget = node.addDOMWidget("计算结果", "gulu_size", wrap, {
    serialize: false,
    hideOnZoom: false,
  });
  widget.computeSize = function (width) {
    return [Math.max(120, width || 240), ITP_SIZE_PANEL_H];
  };

  node.__guluSizeUI = { big, sub };
}

function itpUpdateSizePanel(node, message) {
  const ui = node.__guluSizeUI;
  if (!ui) return;
  const list = message && message.gulu_resize;
  const item = Array.isArray(list) ? list[0] : null;
  if (!item) return;

  ui.big.textContent = `${item.width} × ${item.height}`;

  const parts = [];
  // 后端给了 note 就优先显示（分辨率计算节点 / 外部指定尺寸模式），否则维持老文案
  if (item.note) {
    parts.push(item.note);
  } else if (item.scaled) {
    parts.push(`原图 ${item.src_width}×${item.src_height} 已缩放`);
  } else {
    parts.push(`未缩放（原图 ${item.src_width}×${item.src_height}）`);
  }
  parts.push(item.align > 1 ? `对齐 ${item.align}` : "不对齐");
  if (item.count > 1) parts.push(`${item.count} 张`);
  ui.sub.textContent = parts.join(" · ");

  itpDirty(node);
}

/* ==================================================================
 * 加载器面板（批量顺序导入专用）
 * 图在上，分辨率 / 文件名 / 第 x/y 张 在图的正下方。
 * ================================================================== */

const ITP_LOADER_PREVIEW_H = 200;
const ITP_LOADER_INFO_H = 46;

function itpBuildLoaderPanel(node) {
  const wrap = itpDiv(
    "display:flex;flex-direction:column;gap:0;padding:0 6px 6px;" +
    "box-sizing:border-box;color:inherit;" +
    "font-family:system-ui,'Segoe UI','Microsoft YaHei',sans-serif;"
  );
  const frame = itpDiv(
    `position:relative;width:100%;height:${ITP_LOADER_PREVIEW_H}px;flex:none;border-radius:8px;` +
    "background:rgba(0,0,0,.22);border:1px solid rgba(128,128,128,.28);" +
    "overflow:hidden;display:flex;align-items:center;justify-content:center;cursor:zoom-in;"
  );
  const img = document.createElement("img");
  img.style.cssText = "width:100%;height:100%;object-fit:contain;display:block;";
  img.style.display = "none";
  img.draggable = false;
  const hint = itpDiv(
    "position:absolute;font-size:12px;color:inherit;opacity:.4;pointer-events:none;",
    "运行后显示当前图片"
  );
  frame.appendChild(img);
  frame.appendChild(hint);

  const info = itpDiv(
    `height:${ITP_LOADER_INFO_H}px;padding:6px 2px 0;box-sizing:border-box;` +
    "display:flex;flex-direction:column;gap:1px;overflow:hidden;"
  );
  const l1 = itpDiv(
    "font-size:15px;font-weight:600;line-height:1.25;color:inherit;" +
    "white-space:nowrap;overflow:hidden;text-overflow:ellipsis;",
    "— × —"
  );
  const l2 = itpDiv(
    "font-size:11px;line-height:1.35;opacity:.62;color:inherit;" +
    "white-space:nowrap;overflow:hidden;text-overflow:ellipsis;",
    "等待运行"
  );
  info.appendChild(l1);
  info.appendChild(l2);

  wrap.appendChild(frame);
  wrap.appendChild(info);

  const widget = node.addDOMWidget("预览与信息", "gulu_loader_panel", wrap, {
    serialize: false,
    hideOnZoom: false,
  });
  widget.computeSize = function (width) {
    return [Math.max(140, width || 240), ITP_LOADER_PREVIEW_H + ITP_LOADER_INFO_H + 8];
  };

  frame.addEventListener("click", () => {
    if (node.__guluUrl) window.open(node.__guluUrl, "_blank");
  });

  node.__guluLoaderUI = { img, hint, l1, l2 };
}

function itpUpdateLoaderPanel(node, message) {
  const ui = node.__guluLoaderUI;
  if (!ui) return;
  const list = message && message.gulu_show;
  const item = Array.isArray(list) ? list[0] : null;
  if (!item) return;

  if (item.filename) {
    const base = "/view?filename=" + encodeURIComponent(item.filename) +
                 "&type=temp&subfolder=";
    ui.img.src = base + "&_=" + Date.now();     // 加时间戳，避免浏览器拿缓存旧图
    ui.img.style.display = "block";
    ui.hint.style.display = "none";
    node.__guluUrl = base;
  }

  ui.l1.textContent = `${item.width} × ${item.height}`;
  const parts = [item.name];
  if (item.mode === "batch") {
    parts.push(`共 ${item.total} 张`);
  } else {
    parts.push(`第 ${item.index + 1}/${item.total} 张`);
  }
  ui.l2.textContent = parts.join("  ·  ");
  itpDirty(node);
}

/* ==================================================================
 * LoRA 编辑器（LoRA 轮转节点专用）
 * 下拉添加 / 开关 / 左右调强度 / 删除，数据写回隐藏的「LoRA清单」widget
 *
 * ★ 2026-12-18 按官方 DOM Widget 规范重做（同「多 LoRA 加载器」）：
 *   · 不覆盖 widget.computeSize、不挂 onResize、不自己 setSize 抢布局；
 *   · DOM 控件天生 growable：高度 = 节点剩余空间，下限由 options.getMinHeight() 给；
 *   · 面板内部 flex：rowsBox flex:1 → 节点拖高就多显示几行，拖到下限就在列表内滚动；
 *   · 插件只在「新建节点默认高度 / 内容最小高度变化」时调用官方 arrange() + setSize 把
 *     节点钳到不低于最小值，用户拉高过的不动。
 * ================================================================== */

const ITP_LORA_ROW_H = 22;            // 行真实高度
const ITP_LORA_ROW_PITCH = 25;        // 行节奏（22 + gap 3）
const ITP_LORA_MAX_ROWS = 7;          // 新建节点默认显示的行数上限（之后由用户拖角决定）
const ITP_LORA_MIN_ROWS = 3;          // 面板最小高度：至少显示 3 行（不够 3 行则全显示）

/* 面板尺寸常量（无头 Chromium 真 DOM 实测，320 宽）：
 *   固定 chrome = padding(2+8) + head(23) + gap(4) = 37
 *   行内容      = 25n - 3（每行 22 + 间隙 3）；空清单提示 = 26
 *   批量区      = 128 + gap 4 = 132（高度锁死 128，见 bulkBox 样式） */
const ITP_LORA_CHROME_H = 37;
const ITP_LORA_EMPTY_H = 26;
const ITP_LORA_BULK_H = 132;

function itpLoraContentH(count) {
  return count ? (ITP_LORA_ROW_PITCH * count - 3) : ITP_LORA_EMPTY_H;
}

/**
 * 面板高度（= DOMWidget 的 growable minHeight 来源）
 *   count   LoRA 条数；bulkOpen 批量区是否展开；maxRows 最多显示几行（不传 = 全部）
 * ★ 官方 DOMWidgetImpl.computeLayoutSize() 的 getMinHeight 返回值（最小高度，不是 computeSize 硬顶）；
 *   节点比它高出来的部分由官方布局自动分给面板（growable），面板内 rowsBox flex:1 自然多显示几行。
 */
function itpLoraPanelHeight(count, bulkOpen, maxRows) {
  const content = itpLoraContentH(count);
  const cap = (maxRows && count) ? (ITP_LORA_ROW_PITCH * maxRows - 3) : content;
  return ITP_LORA_CHROME_H + Math.min(content, cap) + (bulkOpen ? ITP_LORA_BULK_H : 0);
}

let ITP_LORA_FILES = null;

function itpLoraFiles() {
  if (ITP_LORA_FILES) return Promise.resolve(ITP_LORA_FILES);
  return fetch("/object_info/LoraLoader")
    .then((r) => r.json())
    .then((j) => {
      const def = j.LoraLoader || {};
      const list = (def.input && def.input.required && def.input.required.lora_name)
        ? def.input.required.lora_name[0] : [];
      ITP_LORA_FILES = Array.isArray(list) ? list : [];
      return ITP_LORA_FILES;
    })
    .catch(() => { ITP_LORA_FILES = []; return []; });
}

function itpBtn(label, css) {
  const b = document.createElement("button");
  b.textContent = label;
  b.style.cssText =
    "flex:none;height:20px;min-width:20px;padding:0 4px;border-radius:5px;" +
    "border:1px solid rgba(128,128,128,.35);background:rgba(255,255,255,.06);" +
    "color:inherit;font-size:11px;line-height:1;cursor:pointer;" + (css || "");
  b.addEventListener("mouseenter", () => { b.style.background = "rgba(255,255,255,.14)"; });
  b.addEventListener("mouseleave", () => { b.style.background = "rgba(255,255,255,.06)"; });
  return b;
}

/**
 * 当前轮到的 LoRA 下标（读隐藏控件「循环位置」）。
 * ★ 这个值必须来自 widget 而不是 memory：PNG 拖回工作流时，框架会把它当时的值写回
 *   widget，面板里的勾只有这样才会落在「出那张图时用的 LoRA」那一行。
 */
function itpLoraActiveIndex(node, count) {
  const w = node.widgets && node.widgets.find((x) => x.name === "循环位置");
  let v = (w && typeof w.value === "number") ? Math.round(w.value) : 0;
  if (!isFinite(v) || v < 0) v = 0;
  if (count && v >= count) v = 0;          // 越界归零，与后端 run() 保持一致
  return v;
}

function itpBuildLoraEditor(node) {
  const listW = node.widgets && node.widgets.find((w) => w.name === "LoRA清单");
  if (listW) itpShow(listW, false);      // 原始输入框只当数据容器，不显示

  let items = [];
  try {
    const parsed = JSON.parse((listW && listW.value) || "[]");
    if (Array.isArray(parsed)) {
      items = parsed.filter((x) => x && x.lora).map((x) => ({
        lora: String(x.lora),
        on: true,               // 加进清单就参与轮转；on 只为兼容旧格式保留
        strength: typeof x.strength === "number" ? x.strength : 1.0,
      }));
    }
  } catch (e) { items = []; }

  /* 官方 DOMWidget 规范（frontend 1.61 DOMWidgetImpl）：
   *   不覆盖 widget.computeSize；DOM 控件天生 growable，下限由 options.getMinHeight() 给；
   *   wrap 铺满控件容器：height:100% + flex column + min-height:0 + overflow:hidden。 */
  const wrap = itpDiv(
    "display:flex;flex-direction:column;gap:4px;padding:2px 6px 8px;" +
    "box-sizing:border-box;height:100%;min-height:0;overflow:hidden;color:inherit;" +
    "font-family:system-ui,'Segoe UI','Microsoft YaHei',sans-serif;"
  );

  const head = itpDiv("display:flex;gap:4px;align-items:center;flex:none;");
  const sel = document.createElement("select");
  sel.style.cssText =
    "flex:1;min-width:0;height:23px;border-radius:6px;padding:0 4px;" +
    "border:1px solid rgba(128,128,128,.35);background:rgba(0,0,0,.28);" +
    "color:inherit;font-size:11px;outline:none;cursor:pointer;";
  const addBtn = itpBtn("+ 添加", "height:23px;padding:0 8px;font-size:11px;");
  const bulkBtn = itpBtn("批量", "height:23px;padding:0 7px;font-size:11px;");
  head.appendChild(sel);
  head.appendChild(addBtn);
  head.appendChild(bulkBtn);

  /* ---------------- 批量添加区（定高 128，不随搜索结果数量抖动） ---------------- */
  let bulkOpen = false;
  const bulkSel = new Set();
  let bulkQuery = "";
  let allFiles = [];

  const bulkBox = itpDiv(
    "display:none;flex-direction:column;gap:4px;padding:5px;border-radius:6px;flex:none;" +
    "height:" + (ITP_LORA_BULK_H - 4) + "px;box-sizing:border-box;" +   // 128 + gap 4 → 恒定 132
    "background:rgba(0,0,0,.18);border:1px solid rgba(128,128,128,.22);"
  );
  const qInput = document.createElement("input");
  qInput.type = "text";
  qInput.placeholder = "搜索：输入路径关键词过滤（如 Krea2_自建人物）";
  qInput.style.cssText =
    "width:100%;box-sizing:border-box;height:23px;border-radius:5px;padding:0 6px;flex:none;" +
    "border:1px solid rgba(128,128,128,.35);background:rgba(0,0,0,.28);" +
    "color:inherit;font-size:11px;outline:none;";
  const bList = itpDiv(
    "display:flex;flex-direction:column;gap:1px;overflow-y:auto;overflow-x:hidden;" +
    "flex:1 1 auto;min-height:0;padding:2px;border-radius:5px;background:rgba(0,0,0,.16);"
  );
  const bFoot = itpDiv("display:flex;gap:4px;align-items:center;flex:none;");
  const addSelBtn = itpBtn("添加选中", "height:22px;padding:0 6px;font-size:11px;");
  const allMatchBtn = itpBtn("全选匹配", "height:22px;padding:0 6px;font-size:11px;");
  const bHint = itpDiv("flex:1;min-width:0;font-size:10px;opacity:.5;text-align:right;", "");
  bFoot.appendChild(addSelBtn);
  bFoot.appendChild(allMatchBtn);
  bFoot.appendChild(bHint);
  bulkBox.appendChild(qInput);
  bulkBox.appendChild(bList);
  bulkBox.appendChild(bFoot);

  /* ---------------- 行列表 ----------------
   * flex:1 1 auto → 节点分到多少高度，列表就占满剩余空间：
   * 拖高 = 自然多显示几行；不够就内部滚动。不再用 maxHeight 写死。 */
  const rowsBox = itpDiv(
    "display:flex;flex-direction:column;gap:3px;overflow-y:auto;overflow-x:hidden;" +
    "flex:1 1 auto;min-height:0;"
  );

  wrap.appendChild(head);
  wrap.appendChild(bulkBox);
  wrap.appendChild(rowsBox);

  /* 官方 growable DOM widget：
   *   不覆盖 computeSize；只给 getMinHeight（最少显示 MIN_ROWS 行的真实高度）；
   *   不设 getMaxHeight → 节点拖多高，多出来的高度全归面板（rowsBox flex:1 吃掉），
   *   页脚/头部永远贴边，不会出现「底部一块空白」。 */
  const widget = node.addDOMWidget("LoRA面板", "gulu_lora_editor", wrap, {
    serialize: false,
    hideOnZoom: false,
    getMinHeight: () => itpLoraPanelHeight(items.length, bulkOpen, ITP_LORA_MIN_ROWS),
  });

  /* ---------------- 节点高度（官方布局主导，插件只做两件事） ----------------
   * ① 新建节点给一个舒服的初始高度（最多显示 ITP_LORA_MAX_ROWS 行，之后全靠官方拖角）；
   * ② 内容最小高度变了（增删行 / 开关批量区）时把节点钳到不低于官方最小值，
   *    原本贴着最小值的跟着内容伸缩；用户自己拖高过的不动。
   * ★ 绝不覆盖 computeSize、不挂 onResize、不用 localStorage 记行数。 */
  let lastNeed = 0;
  /** 官方 arrange()：重算并发布各 widget 的 sizing 给 Vue 布局（growable 的 minHeight 变了必须发一次） */
  function publishSizing() {
    try { if (typeof node.arrange === "function") node.arrange(); } catch (e) { /* 忽略 */ }
  }
  function nodeNeedH() {
    try { return (typeof node.computeSize === "function") ? (node.computeSize()[1] || 0) : 0; }
    catch (e) { return 0; }
  }
  function setNodeH(h) {
    try {
      const w = Math.max(300, (node.size && node.size[0]) || 0);
      if (!node.size || Math.abs(node.size[1] - h) > 0.5) node.setSize([w, h]);
    } catch (e) { /* 忽略 */ }
  }
  /** 内容变的收尾（lastNeed = 变之前的最小高度） */
  function syncMinHeight() {
    publishSizing();
    const need = nodeNeedH();
    if (!need || !node.size) { lastNeed = need; return; }
    const cur = node.size[1];
    if (cur < need - 0.5) setNodeH(need);                       // 不能矮于官方最小值
    else if (lastNeed && cur <= lastNeed + 1 && Math.abs(cur - need) > 0.5) {
      setNodeH(need);                                           // 原来贴着最小值 → 跟着伸缩
    }
    lastNeed = need;
  }
  /** 新建节点的初始高度：显示 min(条数, MAX_ROWS) 行；工作流载入的 size 会自然覆盖它 */
  function applyInitialHeight() {
    publishSizing();
    const base = nodeNeedH();
    if (!base) return;
    const want = itpLoraPanelHeight(items.length, false, ITP_LORA_MAX_ROWS);
    const minP = itpLoraPanelHeight(items.length, false, ITP_LORA_MIN_ROWS);
    setNodeH(Math.round(base + Math.max(0, want - minP)));
  }

  /* 只有用户改了清单才写 widget；render 只负责画（否则首次渲染会盖掉读回来的值） */
  let lastSeen = listW ? String(listW.value || "") : "";
  const atBuild = lastSeen;      // 建节点那一瞬的原文（判断这之后有没有被「读工作流」写过）
  let lastActive = -1;           // 上次画出来的「当前 LoRA」下标（循环位置变了要重画勾）

  function persist(fit) {
    if (listW) {
      const raw = JSON.stringify(items);
      listW.value = raw;
      lastSeen = raw;
    }
    itpDirty(node);
    if (fit !== false) itpFit(node);
  }

  /** 用户改了清单：刷新界面 + 落盘 + 跟着内容调最小高度 */
  function applyChange() {
    render();
    persist();
    syncMinHeight();
  }

  /** 批量区：按搜索词渲染复选列表 */
  function renderBulk() {
    const q = bulkQuery.trim().toLowerCase();
    const matched = q ? allFiles.filter((f) => f.toLowerCase().indexOf(q) >= 0) : allFiles;
    const shown = matched.slice(0, 150);

    bList.innerHTML = "";
    if (!shown.length) {
      bList.appendChild(itpDiv(
        "font-size:11px;opacity:.45;text-align:center;padding:8px 0;", "没有匹配的 LoRA"
      ));
    }
    for (const f of shown) {
      const row = itpDiv("display:flex;align-items:center;gap:4px;height:19px;padding:0 2px;");
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = bulkSel.has(f);
      cb.style.cssText = "flex:none;margin:0;cursor:pointer;accent-color:#7c9cff;";
      cb.addEventListener("change", () => {
        if (cb.checked) bulkSel.add(f); else bulkSel.delete(f);
        updateBulkFoot(matched.length);
      });
      const nm = itpDiv(
        "flex:1;min-width:0;font-size:10px;white-space:nowrap;overflow:hidden;" +
        "text-overflow:ellipsis;opacity:.85;", f.split(/[\\/]/).pop()
      );
      nm.title = f;
      row.appendChild(cb);
      row.appendChild(nm);
      bList.appendChild(row);
    }
    updateBulkFoot(matched.length, shown.length);
  }

  function updateBulkFoot(matchedCount, shownCount) {
    const n = bulkSel.size;
    addSelBtn.textContent = n ? `添加选中 ${n} 个` : "添加选中";
    addSelBtn.style.opacity = n ? "1" : ".45";
    const parts = [];
    if (typeof matchedCount === "number") parts.push(`匹配 ${matchedCount}`);
    if (typeof shownCount === "number" && matchedCount > shownCount) {
      parts.push(`只显示前 ${shownCount}，缩小搜索范围`);
    }
    bHint.textContent = parts.join(" · ");
  }

  function toggleBulk(open) {
    const cur = (node.size && node.size[1]) || 0;
    bulkOpen = open;
    bulkBox.style.display = bulkOpen ? "flex" : "none";
    bulkBtn.style.background = bulkOpen ? "rgba(124,156,255,.28)" : "rgba(255,255,255,.06)";
    if (bulkOpen) renderBulk();
    itpDirty(node);
    // 官方最小高度随批量区 ±132：先 arrange 发布新 sizing，再把节点同步 ±132（保持列表可见行数）
    publishSizing();
    const need = nodeNeedH();
    if (need && node.size) {
      const want = bulkOpen ? Math.max(need, cur + ITP_LORA_BULK_H)
                            : Math.max(need, cur - ITP_LORA_BULK_H);
      setNodeH(Math.round(want));
    }
    lastNeed = need;
  }

  bulkBtn.addEventListener("click", () => toggleBulk(!bulkOpen));
  qInput.addEventListener("input", () => { bulkQuery = qInput.value; renderBulk(); });
  allMatchBtn.addEventListener("click", () => {
    const q = bulkQuery.trim().toLowerCase();
    const matched = q ? allFiles.filter((f) => f.toLowerCase().indexOf(q) >= 0) : allFiles;
    for (const f of matched) bulkSel.add(f);
    renderBulk();
  });
  addSelBtn.addEventListener("click", () => {
    if (!bulkSel.size) return;
    const dw = node.widgets.find((x) => x.name === "默认强度");
    const st = (dw && typeof dw.value === "number") ? dw.value : 1.0;
    let added = 0;
    bulkSel.forEach((f) => {
      if (!items.some((x) => x.lora === f)) {
        items.push({ lora: f, on: true, strength: st });
        added++;
      }
    });
    bulkSel.clear();
    bulkQuery = "";
    qInput.value = "";
    toggleBulk(false);
    applyChange();
    console.log(`[GULU工具箱] 批量添加了 ${added} 个 LoRA`);
  });

  function render() {
    const keepScroll = rowsBox.scrollTop || 0;   // 重建行前记住滚动位置，避免被弹回顶上
    const activeIdx = itpLoraActiveIndex(node, items.length);
    lastActive = activeIdx;
    rowsBox.innerHTML = "";
    if (!items.length) {
      rowsBox.scrollTop = 0;
      rowsBox.appendChild(itpDiv(
        "font-size:11px;opacity:.45;text-align:center;padding:6px 0;",
        "还没有 LoRA，用上面的下拉添加"
      ));
      return;
    }

    items.forEach((it, i) => {
      const isCur = (i === activeIdx);
      /* 勾 = 「当前轮到的 LoRA」指示，不是开关：加进清单的都会轮转，勾每轮自动移到下一行 */
      const row = itpDiv(
        "display:flex;align-items:center;gap:4px;height:" + ITP_LORA_ROW_H + "px;flex:none;" +
        "padding:0 3px;border-radius:5px;box-sizing:border-box;" +
        "background:" + (isCur ? "rgba(124,156,255,.16)" : "transparent") + ";" +
        "border:1px solid " + (isCur ? "rgba(124,156,255,.42)" : "transparent") + ";"
      );

      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = isCur;
      cb.title = isCur ? "当前激活：本轮用的就是它" : "轮到这一项时会自动打勾";
      cb.style.cssText = "flex:none;margin:0;accent-color:#7c9cff;pointer-events:none;";

      const base = it.lora.split(/[\\/]/).pop();
      const nm = itpDiv(
        "flex:1;min-width:0;font-size:11px;white-space:nowrap;overflow:hidden;" +
        "text-overflow:ellipsis;" + (isCur ? "font-weight:600;" : ""),
        base
      );
      nm.title = it.lora;
      if (isCur) nm.title = it.lora + "\n← 当前激活（本轮用它出图）";

      const dec = itpBtn("◀", "width:18px;min-width:18px;padding:0;");
      const val = itpDiv(
        "flex:none;width:36px;text-align:center;font-size:11px;opacity:.85;",
        it.strength.toFixed(2)
      );
      const inc = itpBtn("▶", "width:18px;min-width:18px;padding:0;");
      dec.addEventListener("click", () => {
        it.strength = Math.round((it.strength - 0.05) * 100) / 100;
        applyChange();
      });
      inc.addEventListener("click", () => {
        it.strength = Math.round((it.strength + 0.05) * 100) / 100;
        applyChange();
      });

      const del = itpBtn("×", "width:18px;min-width:18px;padding:0;opacity:.7;");
      del.addEventListener("click", () => { items.splice(i, 1); applyChange(); });

      row.appendChild(cb);
      row.appendChild(nm);
      row.appendChild(dec);
      row.appendChild(val);
      row.appendChild(inc);
      row.appendChild(del);
      rowsBox.appendChild(row);
    });
    rowsBox.scrollTop = keepScroll;      // 画完还原滚动位置
    // 不写 widget：数据改动只由用户操作触发
  }

  itpLoraFiles().then((files) => {
    allFiles = files.slice();
    sel.innerHTML = "";
    const ph = document.createElement("option");
    ph.value = "";
    ph.textContent = "选择要添加的 LoRA（" + files.length + " 个）";
    sel.appendChild(ph);
    for (const f of files) {
      const o = document.createElement("option");
      o.value = f;
      o.textContent = f;
      sel.appendChild(o);
    }
    render();
  });

  addBtn.addEventListener("click", () => {
    const v = sel.value;
    if (!v) return;
    if (!items.some((x) => x.lora === v)) {
      const dw = node.widgets.find((x) => x.name === "默认强度");
      const st = (dw && typeof dw.value === "number") ? dw.value : 1.0;
      items.push({ lora: v, on: true, strength: st });
    }
    sel.value = "";
    applyChange();
    rowsBox.scrollTop = rowsBox.scrollHeight;   // 新加的行如果超出当前可见高度，滚过去让它露出来
  });

  /** 值被外部改了（读工作流、撤销…）→ 重新读回来画一遍；循环位置变了只重画勾 */
  function syncFromWidget(force) {
    if (!listW) return;
    const raw = String(listW.value || "");
    const pos = itpLoraActiveIndex(node, items.length);
    if (!force && raw === lastSeen && pos === lastActive) return;
    lastSeen = raw;
    try {
      const parsed = JSON.parse(raw || "[]");
      if (Array.isArray(parsed)) {
        let hadOff = false;
        items = parsed.filter((x) => x && x.lora).map((x) => {
          if (x.on === false) hadOff = true;
          return {
            lora: String(x.lora),
            on: true,           // 加进清单就参与轮转；on 只为兼容旧格式保留
            strength: typeof x.strength === "number" ? x.strength : 1.0,
          };
        });
        // 旧工作流里关掉的行：顺手把 on 改成 true 写回，旧后端重启前也能照常轮转
        if (hadOff && listW) {
          const fixed = JSON.stringify(items);
          listW.value = fixed;
          lastSeen = fixed;
        }
      }
    } catch (e) { /* 保持原样 */ }
    render();
    itpFit(node);
    syncMinHeight();
  }

  node.__guluLoraEditor = {
    reload: function () { syncFromWidget(true); },
    refreshActive: function () { render(); itpDirty(node); },   // 循环位置变了：只把勾挪过去
    items, render,
  };

  const watcher = setInterval(() => syncFromWidget(false), 700);
  const prevRemoved = node.onRemoved;
  node.onRemoved = function () {
    clearInterval(watcher);
    return prevRemoved ? prevRemoved.apply(this, arguments) : undefined;
  };

  setTimeout(() => {
    // 这期间 widget 可能被「读工作流」写进了真值 → 以真值为准
    if (listW && String(listW.value || "") !== atBuild) {
      syncFromWidget(true);          // 工作流里的 size 由官方布局恢复，这里只补不低于最小高度
    } else {
      render();
      lastActive = itpLoraActiveIndex(node, items.length);
      applyInitialHeight();          // 新建节点：默认显示 min(条数, MAX_ROWS) 行
      lastNeed = nodeNeedH();
    }
    itpFit(node);
    itpDirty(node);
  }, 0);
}

/* ==================================================================
 * LoRA 轮转面板（显示第几个 / 当前 LoRA / 强度）
 * ================================================================== */

const ITP_LORA_PANEL_H = 62;

function itpBuildLoraPanel(node) {
  const wrap = itpDiv(
    "display:flex;flex-direction:column;justify-content:center;gap:2px;" +
    "padding:6px 8px 8px;box-sizing:border-box;height:100%;min-height:0;overflow:hidden;color:inherit;" +
    "font-family:system-ui,'Segoe UI','Microsoft YaHei',sans-serif;"
  );
  const l1 = itpDiv(
    "font-size:16px;font-weight:600;line-height:1.2;text-align:center;" +
    "letter-spacing:.5px;color:inherit;", "— / —"
  );
  const l2 = itpDiv(
    "font-size:11px;line-height:1.4;text-align:center;opacity:.72;color:inherit;" +
    "white-space:nowrap;overflow:hidden;text-overflow:ellipsis;width:100%;", "等待运行"
  );
  wrap.appendChild(l1);
  wrap.appendChild(l2);

  /* 官方 growable 写法：不覆盖 computeSize，用 getMinHeight/getMaxHeight 定高——
   * 最小 = 最大 = ITP_LORA_PANEL_H → 这块永远固定 62px，节点拖高多出来的空间全给上面的编辑面板。 */
  node.addDOMWidget("轮转进度", "gulu_lora_panel", wrap, {
    serialize: false,
    hideOnZoom: false,
    getMinHeight: () => ITP_LORA_PANEL_H,
    getMaxHeight: () => ITP_LORA_PANEL_H,
  });

  node.__guluLoraUI = { l1, l2 };
}

function itpUpdateLoraPanel(node, message) {
  const ui = node.__guluLoraUI;
  if (!ui) return;
  const list = message && message.gulu_show;
  const item = Array.isArray(list) ? list[0] : null;
  if (!item) return;

  ui.l1.textContent = `${item.index + 1} / ${item.total}`;
  const name = item.name || item.lora || "";
  const st = (typeof item.strength === "number") ? item.strength.toFixed(2) : "—";
  ui.l2.textContent = `${name}  ·  强度 ${st}`;
  ui.l2.title = item.lora || name;
  itpDirty(node);
}

/* ---------- 提示词批量导入：文字面板（没有图，只显示进度和预览） ---------- */

const ITP_PROMPT_PANEL_H = 144;

function itpBuildPromptPanel(node) {
  const wrap = itpDiv(
    "display:flex;flex-direction:column;gap:3px;" +
    "padding:6px 8px 8px;box-sizing:border-box;color:inherit;" +
    "font-family:system-ui,'Segoe UI','Microsoft YaHei',sans-serif;"
  );
  const l1 = itpDiv(
    "flex:none;font-size:15px;font-weight:600;line-height:1.2;color:inherit;" +
    "white-space:nowrap;overflow:hidden;text-overflow:ellipsis;", "— / —"
  );
  const l2 = itpDiv(
    "flex:none;font-size:11px;line-height:1.35;opacity:.7;color:inherit;" +
    "white-space:nowrap;overflow:hidden;text-overflow:ellipsis;", "等待运行"
  );
  // 完整提示词：可上下滚动，也能直接选中复制出来用
  const box = itpDiv(
    "flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;" +
    "font-size:11px;line-height:1.45;opacity:.85;color:inherit;" +
    "white-space:pre-wrap;word-break:break-word;" +
    "user-select:text;-webkit-user-select:text;cursor:text;", ""
  );
  wrap.appendChild(l1);
  wrap.appendChild(l2);
  wrap.appendChild(box);

  const widget = node.addDOMWidget("提示词信息", "gulu_prompt_panel", wrap, {
    serialize: false,
    hideOnZoom: false,
  });
  widget.computeSize = function (width) {
    return [Math.max(160, width || 260), ITP_PROMPT_PANEL_H];
  };

  node.__guluPromptUI = { l1, l2, box };
}

function itpUpdatePromptPanel(node, message) {
  const ui = node.__guluPromptUI;
  if (!ui) return;
  const list = message && message.gulu_show;
  const item = Array.isArray(list) ? list[0] : null;
  if (!item) return;

  ui.l1.textContent = `${item.index + 1} / ${item.total}`;
  const size = item.res ? `  ·  ${item.orient || ""} ${item.res}` : "";
  ui.l2.textContent = `${item.name || ""}${size}  ·  ${item.chars || 0} 字`;
  ui.l2.title = item.path || item.name || "";
  ui.box.textContent = item.text || item.preview || "";
  itpDirty(node);
}

/* ==================================================================
 * 局部重绘 · 入口面板（🎯 GuluEditLoadCN）
 * ------------------------------------------------------------------
 * 原图预览 + 右键打开框选模态。框选结果写回隐藏的「框选」widget
 * （"x,y,w,h"，源图像素），后端下次运行就按它裁切。
 *
 * 坐标换算铁律：canvas 是缩小显示原图的，所有鼠标坐标先除 scale
 * 再取整，绝不能把显示坐标直接当源图坐标。
 * ================================================================== */

const ITP_EDIT_ROW_H = 30;
// 预览区高度 = 节点剩余空间，由 canvas 绘制自己算（不占布局、不设 computeSize）

/* ------------------------------------------------------------------
 * 局部重绘入口：预览画在 canvas 上（学官方 LoadImage）
 * ------------------------------------------------------------------
 * ★★★ 为什么不用 DOM widget 画预览：
 *   ComfyUI 的 DOM widget 高度会反过来参与节点布局（占位高度来自元素
 *   自身尺寸），而元素高度又是按 node.size 算出来的 —— 节点和 DOM 互相
 *   喂，任何一点正偏差都会让节点越长越高，表现为「怎么拉都变长」。
 *   canvas 绘制的区域不参与布局，想多大就多大，天然跟随节点尺寸。
 * ------------------------------------------------------------------ */

const ITP_EDIT_INFO_H = 58;     // 预览区下方三条信息占的高度

function itpRoundRect(ctx, x, y, w, h, r) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function itpClipText(ctx, text, maxW) {
  if (!text) return "";
  if (ctx.measureText(text).width <= maxW) return text;
  let n = text.length;
  while (n > 1 && ctx.measureText(text.slice(0, n) + "…").width > maxW) n--;
  return text.slice(0, n) + "…";
}

/** 节点内容区底部（= 最后一个 widget 的下沿）：只用于绘制，误差不影响布局 */
function itpNodeContentTop(node) {
  const W = node.size ? node.size[0] : 300;
  let bottom = 30;   // 标题栏
  for (const w of (node.widgets || [])) {
    let h = 24;
    try {
      const s = w.computeSize ? w.computeSize(W, node) : null;
      if (s && isFinite(s[1])) h = s[1];
    } catch (e) { /* 忽略 */ }
    // 有 last_y 就用真实位置（已含 slot 占位），没有就接着往下累加
    const y = (typeof w.last_y === "number" && w.last_y > 0) ? w.last_y : bottom;
    bottom = Math.max(bottom, y + Math.max(h, 0) + 4);
  }
  return bottom;
}

/** 预览矩形：widgets 下面到节点底部，扣掉 reserveBottom 给文字用 */
function itpPreviewArea(node, reserveBottom) {
  const W = node.size ? node.size[0] : 300;
  const H = node.size ? node.size[1] : 400;
  const top = Math.min(itpNodeContentTop(node) + 4, Math.max(40, H - 80));
  const bottom = 6 + (reserveBottom || 0);
  return {
    x: 6,
    y: top,
    w: Math.max(60, W - 12),
    h: Math.max(30, H - top - bottom),
  };
}

function itpSetNodeImage(node, prop, url) {
  // token 防「连改两次，旧的 onload 晚到把新图盖掉」
  const tokKey = prop + "Tok";
  const tok = (node[tokKey] || 0) + 1;
  node[tokKey] = tok;
  if (!url) {
    node[prop] = null;
    node[prop + "Err"] = false;
    itpDirty(node);
    return;
  }
  const im = new Image();
  im.onload = () => {
    if (node[tokKey] !== tok) return;
    node[prop] = im;
    node[prop + "Err"] = false;
    itpDirty(node);
  };
  im.onerror = () => {
    if (node[tokKey] !== tok) return;
    node[prop] = null;
    node[prop + "Err"] = true;      // 取不到图（temp 被清 / 文件名失效）要能看见
    itpDirty(node);
  };
  im.src = url;
}

function itpSetEditImage(node, url) { itpSetNodeImage(node, "__guluEditImg", url); }
function itpSetCompImage(node, url) { itpSetNodeImage(node, "__guluCompImg", url); }

/**
 * `onDrawForeground` 的原点绝大多数版本就是**节点左上角**（直接按 0..size 画）。
 * 只有部分版本会先平移到节点中心。这里做**保守检测**：
 *   只有算出来的偏移明确等于 size/2（误差 <6px）才认定是中心原点并平移回来；
 *   其余一切情况（含算不准、DPR 换算不一致）一律按左上角，绝不再乱推。
 *
 * ★ 上一版的教训：getTransform() 是**设备像素**，convertOffsetToCanvas 是
 *   **CSS 像素**，没除 DPR 时差值被放大成半张节点宽，图直接被甩到节点外面。
 */
function itpCenterOrigin(node, ctx) {
  try {
    const c = itpApp() && itpApp().canvas;
    const ds = c && c.ds;
    const cv = c && c.canvas;
    if (!ds || !cv || !node.size) return false;
    const m = ctx.getTransform ? ctx.getTransform() : null;
    if (!m || !m.a) return false;
    const dpr = (cv.width && cv.clientWidth) ? cv.width / cv.clientWidth : 1;
    const p = ds.convertOffsetToCanvas
      ? ds.convertOffsetToCanvas(node.pos)
      : [(node.pos[0] + ds.offset[0]) * ds.scale, (node.pos[1] + ds.offset[1]) * ds.scale];
    const dx = (m.e - p[0] * dpr) / m.a;          // 换算回节点坐标单位
    const half = node.size[0] / 2;
    return half > 20 && Math.abs(dx - half) < 10;  // 明确等于半宽才认
  } catch (e) {
    return false;
  }
}

/** 读「框选」widget 的值 -> {x,y,w,h}（原图像素）；没画或格式不对返回 null */
function itpEditBox(node) {
  const w = node.widgets && node.widgets.find((x) => x.name === "框选");
  const txt = w ? String(w.value || "").trim() : "";
  if (!txt) return null;
  const p = txt.split(/[,\s;]+/).map(Number);
  if (p.length !== 4 || !p.every((n) => isFinite(n))) return null;
  if (p[2] <= 0 || p[3] <= 0) return null;
  return { x: p[0], y: p[1], w: p[2], h: p[3] };
}

function itpDrawEditPreview(node, ctx) {
  const t = node.__guluEditText || {};
  const a = itpPreviewArea(node, ITP_EDIT_INFO_H);
  const bx = itpEditBox(node);

  ctx.save();
  if (itpCenterOrigin(node, ctx)) ctx.translate(-node.size[0] / 2, -node.size[1] / 2);
  // 底板
  ctx.beginPath();
  itpRoundRect(ctx, a.x, a.y, a.w, a.h, 8);
  ctx.fillStyle = "rgba(0,0,0,.22)";
  ctx.fill();
  ctx.strokeStyle = node.__guluDragHover ? "rgba(124,156,255,.85)" : "rgba(128,128,128,.30)";
  ctx.lineWidth = 1;
  ctx.stroke();

  const im = node.__guluEditImg;
  const src = node.__guluEditSrc;
  if (im && im.complete && im.naturalWidth > 0) {
    // ★ 预览是后端缩过的临时图，框坐标是**原图**像素 —— 必须按原图尺寸布局，
    //   否则缩略图与原图尺寸不同时，框会整体缩放到错误的相对位置。
    const SW = (src && src.src_w) || im.naturalWidth;
    const SH = (src && src.src_h) || im.naturalHeight;
    const sc = Math.min(a.w / SW, a.h / SH);
    const dw = SW * sc;
    const dh = SH * sc;
    const ox = a.x + (a.w - dw) / 2;
    const oy = a.y + (a.h - dh) / 2;

    ctx.save();
    ctx.beginPath();
    itpRoundRect(ctx, a.x, a.y, a.w, a.h, 8);
    ctx.clip();
    ctx.drawImage(im, ox, oy, dw, dh);

    // ---- 已框选区域：暗化外部 + 蓝色边框 + 四角标记 ----
    if (bx) {
      // 夹到图区域内，避免旧值越界时画出反向矩形
      const x0 = ox + bx.x * sc;
      const y0 = oy + bx.y * sc;
      const rx = Math.max(a.x, x0);
      const ry = Math.max(a.y, y0);
      const rw = Math.min(a.x + a.w, x0 + bx.w * sc) - rx;
      const rh = Math.min(a.y + a.h, y0 + bx.h * sc) - ry;

      if (rw > 1 && rh > 1) {
        ctx.fillStyle = "rgba(0,0,0,.45)";
        ctx.fillRect(a.x, a.y, a.w, ry - a.y);                                // 上
        ctx.fillRect(a.x, ry + rh, a.w, a.y + a.h - (ry + rh));               // 下
        ctx.fillRect(a.x, ry, rx - a.x, rh);                                  // 左
        ctx.fillRect(rx + rw, ry, a.x + a.w - (rx + rw), rh);                 // 右

        ctx.strokeStyle = "rgba(124,156,255,.95)";
        ctx.lineWidth = 1.5;
        ctx.strokeRect(rx, ry, rw, rh);

        // 四角小方块（和模态里的手柄呼应）
        const k = 4;
        ctx.fillStyle = "#7c9cff";
        for (const [px, py] of [[rx, ry], [rx + rw, ry], [rx, ry + rh], [rx + rw, ry + rh]]) {
          ctx.fillRect(px - k / 2, py - k / 2, k, k);
        }
      }
    }
    ctx.restore();
  } else {
    ctx.fillStyle = "rgba(255,255,255,.32)";
    ctx.font = "12px system-ui,'Microsoft YaHei',sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("把图片拖到这里", a.x + a.w / 2, a.y + a.h / 2 - 9);
    ctx.fillText("右键这里打开框选", a.x + a.w / 2, a.y + a.h / 2 + 11);
  }

  // 三条信息
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.font = "11px system-ui,'Microsoft YaHei',sans-serif";
  const ix = a.x + 2;
  const iy = a.y + a.h + 14;
  ctx.fillStyle = "rgba(255,255,255,.72)";
  ctx.fillText(itpClipText(ctx, t.l1 || "原图 — × —", a.w - 4), ix, iy);
  ctx.fillStyle = "rgba(124,156,255,.95)";
  const l2 = bx ? `当前框 ${bx.x} , ${bx.y} · ${bx.w} × ${bx.h}` : (t.l2 || "");
  ctx.fillText(itpClipText(ctx, l2, a.w - 4), ix, iy + 17);
  ctx.fillStyle = "rgba(255,255,255,.45)";
  ctx.fillText(itpClipText(ctx, t.l3 || "", a.w - 4), ix, iy + 34);
  ctx.restore();
}

function itpBuildEditPanel(node) {
  if (node.__guluEditUI) return;
  node.__guluEditUI = { canvas: true };
  node.__guluEditImg = null;
  node.__guluEditText = { l1: "原图 — × —", l2: "", l3: "" };

  // 画预览（追加在原绘制之后，不覆盖别人）
  const prevDraw = node.onDrawForeground;
  node.onDrawForeground = function (ctx) {
    if (prevDraw) prevDraw.apply(this, arguments);
    if (this.flags && this.flags.collapsed) return;
    itpDrawEditPreview(this, ctx);
  };

  // 右键：canvas 上没有 DOM 可挂，用文档级捕获；
  // 用 canvas.graph_mouse（图坐标）判断落点是否在预览矩形内，命中才接管。
  const onCtx = (ev) => {
    const c = itpApp() && itpApp().canvas;
    if (!c || !node.graph || c.graph !== node.graph) return;
    const gm = c.graph_mouse;
    if (!gm) return;
    const lx = gm[0] - node.pos[0];
    const ly = gm[1] - node.pos[1];
    const a = itpPreviewArea(node, ITP_EDIT_INFO_H);
    if (lx < a.x || lx > a.x + a.w || ly < a.y || ly > a.y + a.h) return;
    ev.preventDefault();
    ev.stopPropagation();
    itpOpenBoxEditor(node);
  };
  document.addEventListener("contextmenu", onCtx, true);

  // 拖放高亮：实际收文件靠 itpWireDrop 挂的 node.onDragDrop，
  // 但它在注册流程里是**后面**才执行的（会直接赋值覆盖），所以这里延后一拍再包。
  setTimeout(() => {
    const realOver = node.onDragOver;
    const realDrop = node.onDragDrop;
    node.onDragOver = function (e) {
      const dt = e && e.dataTransfer;
      const ok = dt && dt.types && Array.prototype.indexOf.call(dt.types, "Files") >= 0;
      if (ok) {
        if (!node.__guluDragHover) { node.__guluDragHover = true; itpDirty(node); }
        return true;
      }
      return realOver ? realOver.apply(this, arguments) : false;
    };
    node.onDragDrop = function (e) {
      if (node.__guluDragHover) { node.__guluDragHover = false; itpDirty(node); }
      return realDrop ? realDrop.apply(this, arguments) : false;
    };
  }, 0);

  const prevRemoved = node.onRemoved;
  node.onRemoved = function () {
    document.removeEventListener("contextmenu", onCtx, true);
    if (prevRemoved) return prevRemoved.apply(this, arguments);
  };

  // 初始高度：只在「比内容还矮」时撑一次。目标值只跟 widgets 高度有关、
  // 不读 node.size，所以收敛，不会像之前那样越长越高。
  setTimeout(() => {
    if (!node.size) return;
    const need = itpNodeContentTop(node) + 300 + ITP_EDIT_INFO_H;
    if (node.size[1] < need) node.setSize([node.size[0], need]);
    itpDirty(node);
  }, 0);
}

function itpUpdateEditPanel(node, message) {
  if (!node.__guluEditUI) itpBuildEditPanel(node);   // 兜底自愈
  if (!node.__guluEditUI) return;
  const list = message && message.gulu_edit;
  const item = Array.isArray(list) ? list[0] : null;
  if (!item) return;

  node.__guluEditSrc = item;   // 缓存源图信息，框选模态要用

  if (item.orig) {
    itpSetEditImage(node, "/view?filename=" + encodeURIComponent(item.orig) +
                          "&type=temp&subfolder=&_=" + Date.now());
  }

  const t = node.__guluEditText || (node.__guluEditText = { l1: "", l2: "", l3: "" });
  t.l1 = `原图 ${item.src_w} × ${item.src_h}`;
  t.l2 = `当前框 ${item.x} , ${item.y} · ${item.w} × ${item.h}`;
  t.l3 = `对齐 ${item.align} · 右键图片重新框选`;

  itpDirty(node);
}

/* ==================================================================
 * 框选模态（PS 式选区，默认 1:1 锁）
 * ------------------------------------------------------------------
 * 拖拽画新框 / 拖框内移动 / 拖四角改大小；方向键 ±1px，Shift ±10px。
 * 鼠标坐标 = 显示坐标 ÷ scale，永远以源图像素写入「框选」widget。
 * ================================================================== */

function itpOpenBoxEditor(node) {
  const src = node.__guluEditSrc;
  if (!src || !src.orig) {
    alert("先填好图片路径（或把图片拖到这个节点上），让原图显示出来，再右键框选。");
    return;
  }
  const SW = Number(src.src_w) || 0;
  const SH = Number(src.src_h) || 0;
  if (SW <= 0 || SH <= 0) return;

  const old = document.getElementById("gulu-box-editor");
  if (old) old.remove();

  const mask = itpDiv(
    "position:fixed;inset:0;z-index:99998;background:rgba(0,0,0,.62);" +
    "display:flex;align-items:center;justify-content:center;"
  );
  mask.id = "gulu-box-editor";

  const card = itpDiv(
    "display:flex;flex-direction:column;gap:8px;padding:12px 14px 10px;" +
    "border-radius:12px;background:rgba(30,30,36,.98);color:#e9e9f0;" +
    "border:1px solid rgba(150,150,175,.45);box-shadow:0 16px 48px rgba(0,0,0,.65);" +
    "font-family:system-ui,'Segoe UI','Microsoft YaHei',sans-serif;box-sizing:border-box;"
  );

  const head = itpDiv("display:flex;align-items:center;gap:8px;");
  const title = itpDiv("font-size:13px;font-weight:600;", "框选编辑区域");
  const sub = itpDiv("flex:1;font-size:11px;opacity:.55;text-align:right;",
    `${SW} × ${SH} · 拖动画面画框 · 方向键 ±1 / Shift ±10`);
  head.appendChild(title);
  head.appendChild(sub);

  // 画布容器：按比例塞进视口
  const maxW = Math.min(window.innerWidth - 120, 1100);
  const maxH = Math.min(window.innerHeight - 220, 760);
  let scale = Math.min(maxW / SW, maxH / SH, 1);
  const cw = Math.max(80, Math.round(SW * scale));
  scale = cw / SW;
  // ch 必须用**最终的** scale 算：否则显示比例与坐标换算的 scale 不一致，
  // 纵坐标会随位置线性偏移（越往下越偏）。
  const ch = Math.max(80, Math.round(SH * scale));

  const stage = itpDiv(
    `position:relative;width:${cw}px;height:${ch}px;border-radius:6px;overflow:hidden;` +
    "background:rgba(0,0,0,.4);cursor:crosshair;touch-action:none;user-select:none;"
  );
  const imgEl = document.createElement("img");
  imgEl.src = "/view?filename=" + encodeURIComponent(src.orig) +
              "&type=temp&subfolder=&_=" + Date.now();
  imgEl.style.cssText = `width:${cw}px;height:${ch}px;display:block;pointer-events:none;`;
  imgEl.draggable = false;
  stage.appendChild(imgEl);

  // 选框（用绝对定位 div，省得每次重绘整张 canvas）
  const sel = document.createElement("div");
  sel.style.cssText =
    "position:absolute;border:1.5px solid #7c9cff;box-sizing:border-box;" +
    "box-shadow:0 0 0 9999px rgba(0,0,0,.45);pointer-events:none;";
  stage.appendChild(sel);

  // 四角手柄：纯视觉标记（不接事件）。
  // 事件统一由 stage 收口，用「离鼠标最近的角」判定，避免多入口打架。
  const handles = {};
  ["nw", "ne", "sw", "se"].forEach((k) => {
    const h = itpDiv(
      "position:absolute;width:11px;height:11px;margin:-6px;background:#7c9cff;" +
      "border:1.5px solid #fff;border-radius:2px;pointer-events:none;"
    );
    handles[k] = h;
    stage.appendChild(h);
  });

  const foot = itpDiv("display:flex;flex-direction:column;gap:6px;");
  const readout = itpDiv(
    "font-size:12px;line-height:16px;height:16px;overflow:hidden;" +
    "font-family:Consolas,'Courier New',monospace;opacity:.9;white-space:nowrap;",
    "x 0 · y 0 · 512 × 512"
  );

  const optRow = itpDiv("display:flex;align-items:center;gap:10px;flex-wrap:wrap;");

  // 比例锁：默认 1:1
  const ratioSel = document.createElement("select");
  ratioSel.style.cssText =
    "height:24px;border-radius:6px;padding:0 6px;border:1px solid rgba(128,128,128,.35);" +
    "background:rgba(0,0,0,.3);color:#e9e9f0;font-size:11px;outline:none;cursor:pointer;";
  [["1:1", 1], ["自由", 0], ["4:3", 4 / 3], ["3:4", 3 / 4], ["16:9", 16 / 9], ["9:16", 9 / 16]]
    .forEach(([label, r]) => {
      const o = document.createElement("option");
      o.value = String(r);
      o.textContent = label;
      ratioSel.appendChild(o);
    });
  ratioSel.value = itpLSGet(ITP_EDIT_RATIO_KEY, "1");
  if (!Array.from(ratioSel.options).some((o) => o.value === ratioSel.value)) {
    ratioSel.value = "1";       // 存了个已不存在的值 → 回默认
  }

  const lockLabel = itpDiv("font-size:11px;opacity:.65;", "比例");

  const hint2 = itpDiv(
    "font-size:10px;opacity:.45;flex:1;min-width:0;text-align:right;",
    "拖边单独调宽/高 · 拖角等比（按住 Alt 自由）· 框内拖动移动"
  );

  optRow.appendChild(lockLabel);
  optRow.appendChild(ratioSel);
  optRow.appendChild(hint2);

  const btnRow = itpDiv("display:flex;gap:8px;justify-content:flex-end;align-items:center;");

  function mkBtn(label, primary) {
    const b = document.createElement("button");
    b.textContent = label;
    b.style.cssText =
      "height:28px;padding:0 14px;border-radius:7px;font-size:12px;cursor:pointer;" +
      "border:1px solid rgba(128,128,128,.4);" +
      (primary
        ? "background:#5a76d6;color:#fff;border-color:#5a76d6;font-weight:600;"
        : "background:rgba(255,255,255,.08);color:#e9e9f0;");
    return b;
  }
  const btnFit = mkBtn("最大方形", false);
  const btnClear = mkBtn("清除", false);
  const btnCancel = mkBtn("取消", false);
  const btnOk = mkBtn("应用框选", true);
  btnRow.appendChild(btnFit);
  btnRow.appendChild(btnClear);
  btnRow.appendChild(btnCancel);
  btnRow.appendChild(btnOk);

  foot.appendChild(readout);
  foot.appendChild(optRow);
  foot.appendChild(btnRow);

  card.appendChild(head);
  card.appendChild(stage);
  card.appendChild(foot);
  mask.appendChild(card);
  document.body.appendChild(mask);

  // ---------------- 状态：一律源图像素 ----------------
  let box = null;   // {x, y, w, h} 源图像素，整数
  let drag = null;  // {mode:'new'|'move'|'resize', ...}
  let lastMode = "";  // 拖拽模式回显（诊断用：一眼看出判定对不对）

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const ratio = () => {
    const v = Number(ratioSel.value);
    return v > 0 ? v : 0;   // 0 = 自由
  };

  /**
   * noRatio = true 时跳过比例锁（拖单边时必须跳过：
   * 只改一个维度却要满足 1:1 是不可能的，强行锁只会让框跳）。
   */
  function setBox(nb, noRatio) {
    if (!nb) { box = null; draw(); return; }
    let x = Math.round(nb.x), y = Math.round(nb.y);
    let w = Math.max(8, Math.round(nb.w)), h = Math.max(8, Math.round(nb.h));

    const r = noRatio ? 0 : ratio();
    if (r > 0) {
      // 锁定比例：以较大的边为准，另一条按比例推
      if (w / h > r) h = Math.round(w / r); else w = Math.round(h * r);
    }
    w = Math.min(w, SW); h = Math.min(h, SH);
    if (r > 0) { // 钳制后再修一次比例
      if (w / h > r) w = Math.round(h * r); else h = Math.round(w / r);
    }
    x = clamp(x, 0, SW - w);
    y = clamp(y, 0, SH - h);
    box = { x, y, w, h };
    draw();
  }

  function draw() {
    if (!box) {
      sel.style.display = "none";
      Object.values(handles).forEach((h) => { h.style.display = "none"; });
      readout.textContent = "还没画框 —— 在图上按住左键拖出选区";
      return;
    }
    sel.style.display = "block";
    const sx = box.x * scale, sy = box.y * scale;
    const sw = box.w * scale, sh = box.h * scale;
    sel.style.left = sx + "px";
    sel.style.top = sy + "px";
    sel.style.width = sw + "px";
    sel.style.height = sh + "px";

    const put = (k, px, py) => {
      const h = handles[k];
      h.style.display = "block";
      h.style.left = px + "px";
      h.style.top = py + "px";
    };
    put("nw", sx, sy);
    put("ne", sx + sw, sy);
    put("sw", sx, sy + sh);
    put("se", sx + sw, sy + sh);

    readout.textContent =
      (lastMode ? lastMode + " · " : "") +
      `x ${box.x} · y ${box.y} · ${box.w} × ${box.h}` +
      (ratio() ? ` · ${ratioSel.selectedOptions[0].textContent}` : " · 自由");
  }

  // 屏幕坐标 -> 源图坐标
  //
  // ★★★ rect 必须在 pointerdown 时锁死（dragRect）。
  //   否则拖动过程中读数文字变化 → 卡片高度变化 → stage 上下移动 →
  //   每次 move 重新取 rect 就得到不同的原点，表现就是「起点越拖越偏」。
  let dragRect = null;

  function toSrc(ev) {
    const r = dragRect || stage.getBoundingClientRect();
    return {
      x: clamp((ev.clientX - r.left) / scale, 0, SW),
      y: clamp((ev.clientY - r.top) / scale, 0, SH),
    };
  }

  // 命中判定（PS 式）：贴哪条边就调哪条边，四角 = 两条边同时命中。
  // 阈值随框大小收缩，小框中间仍然能「移动整框」。
  function hitEdge(ev) {
    if (!box) return null;
    const r = dragRect || stage.getBoundingClientRect();
    const mx = ev.clientX - r.left, my = ev.clientY - r.top;
    const sx = box.x * scale, sy = box.y * scale;
    const sw = box.w * scale, sh = box.h * scale;
    const T = Math.max(6, Math.min(14, sw / 3, sh / 3));
    let h = "";
    if (Math.abs(my - sy) <= T) h += "n";
    else if (Math.abs(my - (sy + sh)) <= T) h += "s";
    if (Math.abs(mx - sx) <= T) h += "w";
    else if (Math.abs(mx - (sx + sw)) <= T) h += "e";
    return h || null;   // "" -> null
  }

  function cursorFor(h) {
    if (!h) return "crosshair";
    if (h === "n" || h === "s") return "ns-resize";
    if (h === "w" || h === "e") return "ew-resize";
    return (h === "nw" || h === "se") ? "nwse-resize" : "nesw-resize";
  }

  /** 以按下点为锚，向鼠标方向生长（锁比例时按较大边扩展） */
  function boxFromDrag(start, cur, r) {
    let w = Math.abs(cur.x - start.x);
    let h = Math.abs(cur.y - start.y);
    if (r > 0) {
      if (w / (h || 1e-6) > r) h = w / r;
      else w = h * r;
    }
    w = Math.max(8, w);
    h = Math.max(8, h);
    // 关键：起点永远是按下点，框只往鼠标那一侧延伸
    return {
      x: cur.x >= start.x ? start.x : start.x - w,
      y: cur.y >= start.y ? start.y : start.y - h,
      w, h,
    };
  }

  stage.addEventListener("pointerdown", (ev) => {
    if (ev.button !== 0) return;
    ev.preventDefault();
    stage.setPointerCapture(ev.pointerId);

    dragRect = stage.getBoundingClientRect();   // 整次拖拽都用这一份

    // 先判边/角：贴边 → 调大小（对角或对边固定）
    const hd = hitEdge(ev);
    if (hd) {
      lastMode = "调大小 " + hd;
      drag = { mode: "resize", handle: hd, start: toSrc(ev), origin: { ...box } };
      draw();
      return;
    }

    const p = toSrc(ev);
    if (box && p.x >= box.x && p.x <= box.x + box.w &&
               p.y >= box.y && p.y <= box.y + box.h) {
      lastMode = "移动整框";
      drag = { mode: "move", start: p, origin: { ...box } };
    } else {
      lastMode = "新建";
      // 按下先不画框：等真的拖动再出现，观感上起点就是按下的那一点
      drag = { mode: "new", start: p };
    }
    draw();
  });

  stage.addEventListener("pointermove", (ev) => {
    if (!drag) {
      // 悬停时按边/角换光标，给点反馈
      stage.style.cursor = cursorFor(hitEdge(ev));
      return;
    }
    ev.preventDefault();
    const p = toSrc(ev);

    if (drag.mode === "new") {
      const dx = p.x - drag.start.x;
      const dy = p.y - drag.start.y;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;   // 还没动，别画
      setBox(boxFromDrag(drag.start, p, ratio()));
    } else if (drag.mode === "move") {
      const dx = p.x - drag.start.x, dy = p.y - drag.start.y;
      setBox({
        x: drag.origin.x + dx, y: drag.origin.y + dy,
        w: drag.origin.w, h: drag.origin.h,
      });
    } else if (drag.mode === "resize") {
      const o = drag.origin;
      const hd = drag.handle;
      const hasX = hd.includes("w") || hd.includes("e");
      const hasY = hd.includes("n") || hd.includes("s");

      // 固定点 = 被拖边/角的**对面**：拖 se 钉左上，拖 e 钉左边，拖 s 钉上边……
      const ax = hd.includes("w") ? (o.x + o.w) : o.x;
      const ay = hd.includes("n") ? (o.y + o.h) : o.y;

      // 绝对值 + 方向：鼠标越过固定点时在该轴翻转，而不是被最小尺寸卡住。
      const dirX = p.x >= ax ? 1 : -1;
      const dirY = p.y >= ay ? 1 : -1;
      let w = hasX ? Math.abs(p.x - ax) : o.w;
      let h = hasY ? Math.abs(p.y - ay) : o.h;

      // 拖角才受比例锁；拖单边只改一个维度，强行锁比例会让框跳。
      // 拖角时按住 Alt = 临时自由，不必去下拉里切「自由」。
      const free = !!ev.altKey;
      const r = (hasX && hasY && !free) ? ratio() : 0;
      if (r > 0) {
        if (w / h > r) h = w / r; else w = h * r;
      }
      w = Math.max(8, w);
      h = Math.max(8, h);

      const x = hasX ? (dirX > 0 ? ax : ax - w) : o.x;
      const y = hasY ? (dirY > 0 ? ay : ay - h) : o.y;
      setBox({ x, y, w, h }, !(hasX && hasY) || free);
    }
  });

  stage.addEventListener("pointercancel", () => {
    drag = null;
    dragRect = null;
    draw();
  });

  stage.addEventListener("pointerup", (ev) => {
    if (!drag) { dragRect = null; return; }
    try { stage.releasePointerCapture(ev.pointerId); } catch (e) {}
    // 新建框太小 = 误点，清掉
    if (drag.mode === "new" && box && (box.w < 16 && box.h < 16)) box = null;
    drag = null;
    dragRect = null;
    draw();     // lastMode 保留到下次按下，松手后还能看到刚才的判定
  });

  // 方向键微调
  function onKey(ev) {
    if (!box) return;
    const step = ev.shiftKey ? 10 : 1;
    let { x, y } = box;
    if (ev.key === "ArrowLeft") x -= step;
    else if (ev.key === "ArrowRight") x += step;
    else if (ev.key === "ArrowUp") y -= step;
    else if (ev.key === "ArrowDown") y += step;
    else if (ev.key === "Escape") { close(); return; }
    else if (ev.key === "Enter") { apply(); return; }
    else return;
    ev.preventDefault();
    ev.stopPropagation();
    setBox({ ...box, x, y });
  }
  document.addEventListener("keydown", onKey, true);

  function close() {
    document.removeEventListener("keydown", onKey, true);
    mask.remove();
  }

  function apply() {
    const widget = node.widgets && node.widgets.find((w) => w.name === "框选");
    if (!widget) { close(); return; }
    if (!box) {
      alert("还没有画框。请在图上按住左键拖出一个区域，或点「最大方形」。");
      return;
    }
    widget.value = `${box.x},${box.y},${box.w},${box.h}`;
    if (typeof widget.callback === "function") widget.callback(widget.value, node);
    console.log("[GULU局部重绘] 框选写入：" + widget.value);
    close();
    itpFit(node);
    itpDirty(node);
    if (typeof node.setDirtyCanvas === "function") node.setDirtyCanvas(true, true);
  }

  btnFit.addEventListener("click", () => {
    const side = Math.min(SW, SH);
    setBox({ x: Math.round((SW - side) / 2), y: Math.round((SH - side) / 2), w: side, h: side });
  });
  btnClear.addEventListener("click", () => { box = null; draw(); });
  btnCancel.addEventListener("click", close);
  btnOk.addEventListener("click", apply);
  ratioSel.addEventListener("change", () => {
    itpLSSet(ITP_EDIT_RATIO_KEY, ratioSel.value);   // 记住这个比例，下次开框选还是它
    if (box) setBox(box);
  });
  mask.addEventListener("pointerdown", (ev) => {
    if (ev.target === mask) close();
  });

  // 初始状态：一律空手，等用户自己在图上拖出框。
  // 只有「上次已经应用过框」（widget 里有值）才回填，方便在旧框上微调；
  // 绝不主动居中预填 —— 那会让人以为框是自己画的。
  const w0 = node.widgets && node.widgets.find((w) => w.name === "框选");
  const txt = String((w0 && w0.value) || "").trim();
  if (txt) {
    const parts = txt.split(/[,\s;]+/).map(Number);
    if (parts.length === 4 && parts.every((n) => isFinite(n) && n > 0)) {
      setBox({ x: parts[0], y: parts[1], w: parts[2], h: parts[3] });
    }
  }
  if (!box) draw();   // 空态：提示「在图上按住左键拖出选框」
}

/* ==================================================================
 * 局部重绘 · 入口预览拉取（路径变了就拉，不必等运行）
 * ------------------------------------------------------------------
 * 运行前也要能框选，所以直接问后端按路径读图。
 * 后端返回 temp 预览文件名 + 源图尺寸，前端用 /view 显示。
 * ================================================================== */

let ITP_EDIT_PREVIEW_TOKEN = 0;

function itpLoadEditPreview(node, quiet) {
  const w = node.widgets && node.widgets.find((x) => x.name === "图片路径");
  const path = w ? String(w.value || "").trim() : "";
  if (!node.__guluEditUI) return;
  const text = node.__guluEditText || (node.__guluEditText = { l1: "", l2: "", l3: "" });

  // 接了 image 端口时以端口为准，路径可以不填 -> 不拉预览（等运行回传）
  if (!path) {
    if (!quiet) {
      itpSetEditImage(node, null);
      text.l1 = "原图 — × —";
      text.l2 = "";
      text.l3 = "";
      node.__guluEditSrc = null;
      itpDirty(node);
    }
    return;
  }

  const token = ++ITP_EDIT_PREVIEW_TOKEN;
  fetch("/gulu/edit_image?path=" + encodeURIComponent(path))
    .then((r) => r.json())
    .then((j) => {
      if (token !== ITP_EDIT_PREVIEW_TOKEN) return;   // 路径连改，只认最后一次
      if (!j || !j.ok) {
        throw new Error((j && j.error) || "读图失败");
      }
      node.__guluEditSrc = {
        orig: j.filename,
        src_w: j.src_w,
        src_h: j.src_h,
        x: 0, y: 0, w: 0, h: 0,
        align: 64,
        src: j.path,
      };
      itpSetEditImage(node, "/view?filename=" + encodeURIComponent(j.filename) +
                            "&type=temp&subfolder=&_=" + Date.now());
      text.l1 = `原图 ${j.src_w} × ${j.src_h}`;
      text.l2 = "";
      text.l3 = "右键图片打开框选（无需先运行）";
      itpDirty(node);
    })
    .catch((e) => {
      if (token !== ITP_EDIT_PREVIEW_TOKEN) return;
      itpSetEditImage(node, null);
      text.l1 = "原图 — × —";
      text.l2 = "";
      text.l3 = "读图失败：" + (e && e.message ? e.message : e);
      itpDirty(node);
      if (!quiet) console.warn("[GULU局部重绘] 预览失败：", e);
    });
}

/** 给「图片路径」挂回调：值一变就重拉预览 */
function itpWireEditPreview(node) {
  const w = node.widgets && node.widgets.find((x) => x.name === "图片路径");
  if (!w || w.__guluEditHooked) return;
  w.__guluEditHooked = true;
  const prev = w.callback;
  w.callback = function () {
    const out = prev ? prev.apply(this, arguments) : undefined;
    itpLoadEditPreview(node, true);
    return out;
  };
  // 建节点时若已有路径，立刻拉一次
  setTimeout(() => itpLoadEditPreview(node, true), 0);
}

/* ==================================================================
 * 局部重绘 · 出口面板（🧩 GuluEditCompositeCN）
 * 只显示合成结果 + 尺寸；蒙版擦除界面是 P3 的活。
 * ================================================================== */

const ITP_COMP_PREVIEW_H = 190;

const ITP_COMP_INFO_H = 22;

function itpDrawCompPreview(node, ctx) {
  const a = itpPreviewArea(node, ITP_COMP_INFO_H);

  ctx.save();
  if (itpCenterOrigin(node, ctx)) ctx.translate(-node.size[0] / 2, -node.size[1] / 2);
  ctx.beginPath();
  itpRoundRect(ctx, a.x, a.y, a.w, a.h, 8);
  ctx.fillStyle = "rgba(0,0,0,.22)";
  ctx.fill();
  ctx.strokeStyle = "rgba(128,128,128,.30)";
  ctx.lineWidth = 1;
  ctx.stroke();

  const im = node.__guluCompImg;
  if (im && im.complete && im.naturalWidth > 0) {
    const sc = Math.min(a.w / im.naturalWidth, a.h / im.naturalHeight);
    const dw = im.naturalWidth * sc;
    const dh = im.naturalHeight * sc;
    ctx.save();
    ctx.beginPath();
    itpRoundRect(ctx, a.x, a.y, a.w, a.h, 8);
    ctx.clip();
    ctx.drawImage(im, a.x + (a.w - dw) / 2, a.y + (a.h - dh) / 2, dw, dh);
    ctx.restore();
  } else {
    ctx.fillStyle = "rgba(255,255,255,.32)";
    ctx.font = "12px system-ui,'Microsoft YaHei',sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const tip = node.__guluCompImgErr
      ? "预览图已失效 —— 重跑一次"
      : "运行后显示合成结果";
    ctx.fillText(tip, a.x + a.w / 2, a.y + a.h / 2);
  }

  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.font = "11px system-ui,'Microsoft YaHei',sans-serif";
  ctx.fillStyle = "rgba(255,255,255,.62)";
  ctx.fillText(itpClipText(ctx, node.__guluCompText || "合成 — × —", a.w - 4),
               a.x + 2, a.y + a.h + 15);

  // 后端正在等蒙版：盖一层提示，否则会以为节点卡住了
  if (node.__guluMaskJob) {
    ctx.fillStyle = "rgba(0,0,0,.55)";
    ctx.beginPath();
    itpRoundRect(ctx, a.x, a.y, a.w, a.h, 8);
    ctx.fill();
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = "13px system-ui,'Microsoft YaHei',sans-serif";
    ctx.fillStyle = "rgba(124,156,255,.98)";
    ctx.fillText("⏸ 等待手动擦除", a.x + a.w / 2, a.y + a.h / 2 - 9);
    ctx.font = "11px system-ui,'Microsoft YaHei',sans-serif";
    ctx.fillStyle = "rgba(255,255,255,.72)";
    ctx.fillText("右键节点打开画笔，画完点确认", a.x + a.w / 2, a.y + a.h / 2 + 11);
  }

  ctx.restore();
}

function itpBuildEditCompPanel(node) {
  if (node.__guluCompUI) return;
  node.__guluCompUI = { canvas: true };
  node.__guluCompImg = null;
  node.__guluCompText = "合成 — × —";

  const prevDraw = node.onDrawForeground;
  node.onDrawForeground = function (ctx) {
    if (prevDraw) prevDraw.apply(this, arguments);
    if (this.flags && this.flags.collapsed) return;
    itpDrawCompPreview(this, ctx);
  };

  // 右键节点任意处 → 打开手动擦除（等待中才有效，否则给提示）
  const onCtx = (ev) => {
    const c = itpApp() && itpApp().canvas;
    if (!c || !node.graph || c.graph !== node.graph) return;
    const gm = c.graph_mouse;
    if (!gm) return;
    const lx = gm[0] - node.pos[0];
    const ly = gm[1] - node.pos[1];
    if (lx < 0 || ly < 0 || lx > node.size[0] || ly > node.size[1]) return;
    ev.preventDefault();
    ev.stopPropagation();
    itpCompContext(node);
  };
  document.addEventListener("contextmenu", onCtx, true);
  const prevRemoved = node.onRemoved;
  node.onRemoved = function () {
    document.removeEventListener("contextmenu", onCtx, true);
    itpMaskClose();          // 节点没了就别留着悬空弹窗
    if (prevRemoved) return prevRemoved.apply(this, arguments);
  };

  setTimeout(() => {
    if (!node.size) return;
    const need = itpNodeContentTop(node) + 260 + ITP_COMP_INFO_H;
    if (node.size[1] < need) node.setSize([node.size[0], need]);
    // 刷新浏览器 / 重开工作流时，ComfyUI 不会重发 executed —— 用上次的文件名恢复
    itpCompRestore(node);
    itpDirty(node);
  }, 0);
}

/* ---------- 出口：记住最近一次合成预览（缓存命中时 onExecuted 不会触发） ---------- */
const ITP_COMP_STORE = "gulu.editcomp.last.";

function itpCompKey(node) {
  return ITP_COMP_STORE + (node && node.id != null ? node.id : "0");
}

function itpCompRemember(node, item) {
  try {
    if (item && item.filename) {
      localStorage.setItem(itpCompKey(node), JSON.stringify({
        filename: item.filename,
        subfolder: item.subfolder || "",
        type: item.type || "input",
        width: item.width, height: item.height,
      }));
    }
  } catch (e) { /* 忽略 */ }
}

/** 合成预览的 /view 地址（归档在 input/gulu_edit_comp/，跨重启可见） */
function itpCompUrl(rec) {
  return "/view?filename=" + encodeURIComponent(rec.filename) +
         "&subfolder=" + encodeURIComponent(rec.subfolder || "") +
         "&type=" + encodeURIComponent(rec.type || "temp");
}

function itpCompApply(node, rec, label) {
  itpSetCompImage(node, itpCompUrl(rec));
  const wh = (rec.width && rec.height) ? `${rec.width} × ${rec.height}` : "";
  node.__guluCompText = (label + " " + wh).trim();
  itpDirty(node);
}

/** 恢复上次合成图：先查本地记忆，没有再问服务端「最近一次」 */
function itpCompRestore(node) {
  if (!node.__guluCompUI) return false;
  if (node.__guluCompImg || node.__guluCompFetching) return !!node.__guluCompImg;

  let rec = null;
  try {
    const raw = localStorage.getItem(itpCompKey(node));
    if (raw) rec = JSON.parse(raw);
  } catch (e) { rec = null; }
  if (rec && rec.filename) {
    itpCompApply(node, rec, "上次合成");
    return true;
  }

  // 本地没有（刚升级前端 / 换浏览器 / 清过缓存）→ 用服务端记录兜底，省得为了看一眼再跑一遍
  node.__guluCompFetching = true;
  fetch("/gulu/edit_last_comp")
    .then((r) => (r.ok ? r.json() : null))
    .then((j) => {
      node.__guluCompFetching = false;
      if (!j || !j.ok || !j.filename) return;
      if (node.__guluCompImg) return;          // 期间已执行出新图，别覆盖
      itpCompRemember(node, j);
      itpCompApply(node, j, "上次合成");
    })
    .catch(() => { node.__guluCompFetching = false; });
  return true;
}

function itpUpdateEditCompPanel(node, message) {
  if (!node.__guluCompUI) itpBuildEditCompPanel(node);   // 兜底自愈：面板没装上就地补装
  if (!node.__guluCompUI) return;
  node.__guluMaskJob = null;          // 合成完成 → 等待状态清除
  const list = message && message.gulu_show;
  const item = Array.isArray(list) ? list[0] : null;
  if (!item || !item.filename) return;

  itpCompRemember(node, item);
  itpSetCompImage(node, itpCompUrl(item) + "&_=" + Date.now());
  node.__guluCompText = `合成 ${item.width} × ${item.height} · 选中后 ←→↑↓ 微调`;
  itpDirty(node);
}

/* ==================================================================
 * 局部重绘 · 手动擦除（P3）
 * ------------------------------------------------------------------
 * 合成模式选「手动擦除」时，出口节点执行到一半会在后端阻塞，
 * 并把 job 推给前端（gulu-edit-mask）。这里弹画笔界面：
 *   蓝色 = 用 Qwen 结果覆盖    透明 = 保留原图
 * 确认后把蒙版 PNG 回传，后端被唤醒继续合成。
 * 数据口径：蒙版 canvas 用 **alpha** 表示选择（1=替换、0=保留），
 * 这样叠加显示只需 source-in 染蓝，导出时把 alpha 写成灰度即可。
 * ================================================================== */

const ITP_MASK_UI = { el: null, node: null, onKey: null };

// 纯工具偏好（笔刷大小 / 画笔还是橡皮 / 框选比例）—— 只影响手感，不影响出图
const ITP_MASK_BRUSH_KEY = "gulu.mask.brush";
const ITP_MASK_MODE_KEY = "gulu.mask.mode";
const ITP_EDIT_RATIO_KEY = "gulu.edit.ratio";

function itpLSGet(key, def) {
  try {
    const v = localStorage.getItem(key);
    return v == null ? def : v;
  } catch (e) { return def; }
}

function itpLSSet(key, val) {
  try { localStorage.setItem(key, String(val)); } catch (e) { /* 忽略 */ }
}

function itpMaskClose() {
  if (ITP_MASK_UI.onKey) {
    document.removeEventListener("keydown", ITP_MASK_UI.onKey, true);
    ITP_MASK_UI.onKey = null;
  }
  if (ITP_MASK_UI.el && ITP_MASK_UI.el.parentNode) {
    ITP_MASK_UI.el.parentNode.removeChild(ITP_MASK_UI.el);
  }
  ITP_MASK_UI.el = null;
  ITP_MASK_UI.node = null;
}

/** 不透明黑白图 → alpha 蒙版（白=不透明=替换） */
function itpMaskFromImage(img, w, h) {
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const g = c.getContext("2d");
  g.drawImage(img, 0, 0, w, h);
  const d = g.getImageData(0, 0, w, h);
  const p = d.data;
  for (let i = 0; i < p.length; i += 4) {
    const on = p[i] > 127 ? 255 : 0;
    p[i] = 255; p[i + 1] = 255; p[i + 2] = 255; p[i + 3] = on;
  }
  g.putImageData(d, 0, 0);
  return c;
}

/** alpha 蒙版 → 灰度 PNG 的 base64（后端按 L 读） */
function itpMaskToGrayB64(canvas) {
  const g = canvas.getContext("2d");
  const src = g.getImageData(0, 0, canvas.width, canvas.height).data;
  const tmp = document.createElement("canvas");
  tmp.width = canvas.width; tmp.height = canvas.height;
  const tg = tmp.getContext("2d");
  const out = tg.createImageData(canvas.width, canvas.height);
  for (let i = 0; i < src.length; i += 4) {
    const v = src[i + 3];
    out.data[i] = v; out.data[i + 1] = v; out.data[i + 2] = v; out.data[i + 3] = 255;
  }
  tg.putImageData(out, 0, 0);
  return tmp.toDataURL("image/png").split(",")[1];
}

function itpMaskBtn(label, title) {
  const b = document.createElement("button");
  b.textContent = label;
  if (title) b.title = title;
  b.style.cssText =
    "padding:5px 10px;border-radius:6px;border:1px solid rgba(128,128,128,.45);" +
    "background:rgba(128,128,128,.16);color:inherit;font-size:12px;cursor:pointer;" +
    "font-family:inherit;white-space:nowrap;";
  return b;
}

/**
 * 打开擦除界面。
 * info = {job, w, h, candidate, base_mask, subfolder, type}
 */
function itpOpenMaskEditor(node, info) {
  if (!info || !info.job) return false;
  itpMaskClose();

  const W = Math.max(1, Math.round(Number(info.w) || 512));
  const H = Math.max(1, Math.round(Number(info.h) || 512));
  const maxSide = Math.min(window.innerHeight * 0.60, 760);
  const sc = Math.min(maxSide / W, maxSide / H, 1);
  const dw = Math.max(120, Math.round(W * sc));
  const dh = Math.max(120, Math.round(H * sc));

  // ---- 遮罩 ----
  const veil = itpDiv(
    "position:fixed;inset:0;z-index:100000;background:rgba(0,0,0,.62);" +
    "display:flex;align-items:center;justify-content:center;padding:16px;" +
    "font-family:system-ui,'Segoe UI','Microsoft YaHei',sans-serif;color:#e8e8e8;"
  );
  veil.addEventListener("pointerdown", (ev) => { ev.stopPropagation(); });

  const card = itpDiv(
    "background:#22262c;border:1px solid rgba(255,255,255,.14);border-radius:12px;" +
    "box-shadow:0 18px 60px rgba(0,0,0,.55);padding:12px 14px 14px;" +
    "display:flex;flex-direction:column;gap:10px;max-width:min(96vw,900px);"
  );

  // ---- 标题行 ----
  const head = itpDiv("display:flex;align-items:center;gap:10px;flex-wrap:wrap;");
  const title = itpDiv("font-size:14px;font-weight:600;",
    `✂ 手动擦除 · 节点 #${info.node || "?"} · ${W} × ${H}`);
  const hint = itpDiv(
    "font-size:11px;opacity:.62;",
    "蓝色 = 用修好的图覆盖　·　透明 = 保留原图　·　画完点「确认并合成」");
  head.appendChild(title);
  head.appendChild(hint);

  // ---- 工具栏 ----
  const bar = itpDiv("display:flex;align-items:center;gap:8px;flex-wrap:wrap;");
  const btnBrush = itpMaskBtn("🖌 画笔", "画上 = 覆盖");
  const btnErase = itpMaskBtn("🧽 橡皮", "擦掉 = 保留原图");
  const sizeWrap = itpDiv("display:flex;align-items:center;gap:6px;font-size:11px;opacity:.8;");
  const sizeLabel = itpDiv("", "笔刷 40");
  const sizeRange = document.createElement("input");
  sizeRange.type = "range";
  sizeRange.min = "4"; sizeRange.max = "400"; sizeRange.step = "1";
  // 笔刷大小跨会话记忆（纯工具偏好，不影响出图结果）
  const savedBrush = Number(itpLSGet(ITP_MASK_BRUSH_KEY, 0));
  sizeRange.value = String(
    savedBrush > 0
      ? Math.max(4, Math.min(400, Math.round(savedBrush)))
      : Math.max(8, Math.min(400, Math.round(W / 24)))
  );
  sizeRange.style.cssText = "width:120px;accent-color:#7c9cff;";
  sizeWrap.appendChild(sizeLabel);
  sizeWrap.appendChild(sizeRange);

  const btnAll = itpMaskBtn("全选", "整块都用修好的图");
  const btnNone = itpMaskBtn("清空", "整块都保留原图");
  const btnReset = itpMaskBtn("重置为差异蒙版", "回到自动算出来的差异范围");
  const btnInvert = itpMaskBtn("反相", "选中/未选中互换");

  bar.appendChild(btnBrush);
  bar.appendChild(btnErase);
  bar.appendChild(sizeWrap);
  bar.appendChild(btnAll);
  bar.appendChild(btnNone);
  bar.appendChild(btnReset);
  bar.appendChild(btnInvert);

  // ---- 画布区 ----
  const stage = itpDiv(
    `position:relative;width:${dw}px;height:${dh}px;flex:none;border-radius:8px;` +
    "overflow:hidden;background:#0d0f12;border:1px solid rgba(255,255,255,.12);" +
    "cursor:crosshair;touch-action:none;align-self:center;"
  );
  const cvCss = `position:absolute;inset:0;width:100%;height:100%;display:block;`;

  const bg = document.createElement("canvas");
  bg.width = W; bg.height = H; bg.style.cssText = cvCss;

  const mv = document.createElement("canvas");
  mv.width = W; mv.height = H;
  mv.style.cssText = cvCss + "opacity:.55;pointer-events:none;";

  const mc = document.createElement("canvas");
  mc.width = W; mc.height = H;
  mc.style.cssText = cvCss + "pointer-events:none;";   // 数据层不可见，交互落在 stage 上

  stage.appendChild(bg);
  stage.appendChild(mv);
  stage.appendChild(mc);

  const wait = itpDiv(
    "position:absolute;inset:0;display:flex;align-items:center;justify-content:center;" +
    "font-size:12px;opacity:.6;pointer-events:none;", "载入中…"
  );
  stage.appendChild(wait);

  // ---- 底部按钮 ----
  const foot = itpDiv("display:flex;align-items:center;gap:8px;justify-content:flex-end;");
  const state = itpDiv("font-size:11px;opacity:.55;margin-right:auto;", "");
  const btnCancel = itpMaskBtn("取消本次合成", "让后端放弃这次合成（不会出图）");
  const btnOk = itpMaskBtn("确认并合成", "把蒙版交回后端继续贴回");
  btnOk.style.background = "rgba(124,156,255,.28)";
  btnOk.style.borderColor = "rgba(124,156,255,.75)";
  btnOk.style.fontWeight = "600";
  foot.appendChild(state);
  foot.appendChild(btnCancel);
  foot.appendChild(btnOk);

  card.appendChild(head);
  card.appendChild(bar);
  card.appendChild(stage);
  card.appendChild(foot);
  veil.appendChild(card);
  document.body.appendChild(veil);
  ITP_MASK_UI.el = veil;
  ITP_MASK_UI.node = node;

  // ================= 画布逻辑 =================
  const gMc = mc.getContext("2d");
  const gMv = mv.getContext("2d");

  let mode = "brush";
  let brush = Number(sizeRange.value);
  let drawing = false;
  let last = null;

  function paint(cx, cy) {
    gMc.save();
    gMc.globalCompositeOperation = mode === "brush" ? "source-over" : "destination-out";
    gMc.fillStyle = "#fff";
    gMc.beginPath();
    gMc.arc(cx, cy, brush / 2, 0, Math.PI * 2);
    gMc.fill();
    gMc.restore();

    if (last) {
      // 两次采样之间补一条粗线，快速移动也不断笔
      gMc.save();
      gMc.globalCompositeOperation = mode === "brush" ? "source-over" : "destination-out";
      gMc.strokeStyle = "#fff";
      gMc.lineWidth = brush;
      gMc.lineCap = "round";
      gMc.beginPath();
      gMc.moveTo(last.x, last.y);
      gMc.lineTo(cx, cy);
      gMc.stroke();
      gMc.restore();
    }
    last = { x: cx, y: cy };
  }

  /** 把数据层染色后显示（白=蓝，透明=透明） */
  function flushView() {
    gMv.save();
    gMv.setTransform(1, 0, 0, 1, 0, 0);
    gMv.clearRect(0, 0, mv.width, mv.height);
    gMv.globalCompositeOperation = "source-over";
    gMv.drawImage(mc, 0, 0);
    gMv.globalCompositeOperation = "source-in";
    gMv.fillStyle = "#7c9cff";
    gMv.fillRect(0, 0, mv.width, mv.height);
    gMv.restore();
  }

  function toSrc(ev) {
    const r = stage.getBoundingClientRect();
    return {
      x: (ev.clientX - r.left) * (W / Math.max(1, r.width)),
      y: (ev.clientY - r.top) * (H / Math.max(1, r.height)),
    };
  }

  stage.addEventListener("pointerdown", (ev) => {
    if (ev.button !== 0) return;
    ev.preventDefault();
    ev.stopPropagation();
    stage.setPointerCapture(ev.pointerId);
    drawing = true;
    last = null;
    const p = toSrc(ev);
    paint(p.x, p.y);
    flushView();
  });

  stage.addEventListener("pointermove", (ev) => {
    if (!drawing) return;
    ev.preventDefault();
    const p = toSrc(ev);
    paint(p.x, p.y);
    flushView();
  });

  const stopDraw = (ev) => {
    if (!drawing) return;
    drawing = false;
    last = null;
    try { stage.releasePointerCapture(ev.pointerId); } catch (e) { /* 忽略 */ }
    updateState();
  };
  stage.addEventListener("pointerup", stopDraw);
  stage.addEventListener("pointercancel", stopDraw);

  function updateState() {
    let on = 0;
    try {
      const d = gMc.getImageData(0, 0, W, H).data;
      // 抽样统计就够（每 13 个像素），避免大图每次拖动都全量扫
      for (let i = 3; i < d.length; i += 52) if (d[i] > 127) on++;
    } catch (e) { /* 忽略 */ }
    state.textContent = mode === "brush" ? "画笔" : "橡皮";
  }

  // ================= 默认蒙版 / 底图 =================
  function loadImage(src) {
    return new Promise((res, rej) => {
      const im = new Image();
      im.onload = () => res(im);
      im.onerror = () => rej(new Error("图片加载失败"));
      im.src = src;
    });
  }

  const viewUrl = (name) =>
    "/view?filename=" + encodeURIComponent(name) +
    "&subfolder=" + encodeURIComponent(info.subfolder || "") +
    "&type=" + encodeURIComponent(info.type || "input");

  let baseAlpha = null;      // 默认差异蒙版（alpha 版），用于「重置」
  let ready = false;

  (async () => {
    try {
      const bgImg = await loadImage(viewUrl(info.candidate));
      const gBg = bg.getContext("2d");
      gBg.clearRect(0, 0, W, H);
      gBg.drawImage(bgImg, 0, 0, W, H);
    } catch (e) {
      wait.textContent = "候选图加载失败：" + (e && e.message ? e.message : e);
    }
    try {
      const mImg = await loadImage(viewUrl(info.base_mask));
      baseAlpha = itpMaskFromImage(mImg, W, H);
      gMc.clearRect(0, 0, W, H);
      gMc.drawImage(baseAlpha, 0, 0);
      flushView();
    } catch (e) { /* 默认蒙版没有就留空 = 全保留 */ }
    wait.style.display = "none";
    ready = true;
    updateState();
  })();

  // ================= 工具按钮 =================
  function setMode(m) {
    mode = m;
    btnBrush.style.background = m === "brush" ? "rgba(124,156,255,.35)" : "rgba(128,128,128,.16)";
    btnErase.style.background = m === "erase" ? "rgba(124,156,255,.35)" : "rgba(128,128,128,.16)";
    itpLSSet(ITP_MASK_MODE_KEY, m);
    updateState();
  }
  btnBrush.addEventListener("click", () => setMode("brush"));
  btnErase.addEventListener("click", () => setMode("erase"));
  setMode(itpLSGet(ITP_MASK_MODE_KEY, "brush") === "erase" ? "erase" : "brush");

  sizeRange.addEventListener("input", () => {
    brush = Number(sizeRange.value);
    sizeLabel.textContent = "笔刷 " + brush;
    itpLSSet(ITP_MASK_BRUSH_KEY, brush);
  });
  sizeLabel.textContent = "笔刷 " + brush;

  btnAll.addEventListener("click", () => {
    gMc.save();
    gMc.globalCompositeOperation = "source-over";
    gMc.fillStyle = "#fff";
    gMc.fillRect(0, 0, W, H);
    gMc.restore();
    flushView(); updateState();
  });
  btnNone.addEventListener("click", () => {
    gMc.clearRect(0, 0, W, H);
    flushView(); updateState();
  });
  btnReset.addEventListener("click", () => {
    gMc.clearRect(0, 0, W, H);
    if (baseAlpha) gMc.drawImage(baseAlpha, 0, 0);
    flushView(); updateState();
  });
  btnInvert.addEventListener("click", () => {
    const d = gMc.getImageData(0, 0, W, H);
    const p = d.data;
    for (let i = 0; i < p.length; i += 4) {
      p[i] = 255; p[i + 1] = 255; p[i + 2] = 255;
      p[i + 3] = p[i + 3] > 127 ? 0 : 255;
    }
    gMc.putImageData(d, 0, 0);
    flushView(); updateState();
  });

  // ================= 提交 / 取消 =================
  function post(body) {
    return fetch("/gulu/edit_mask_save", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => r.json());
  }

  btnCancel.addEventListener("click", async () => {
    btnCancel.disabled = true;
    try { await post({ job: info.job, action: "cancel" }); } catch (e) { /* 忽略 */ }
    if (node) {
      node.__guluMaskJob = null;
      node.__guluCompText = "已取消本次合成";
      itpDirty(node);
    }
    itpMaskClose();
  });

  btnOk.addEventListener("click", async () => {
    if (!ready) return;
    btnOk.disabled = true;
    const old = btnOk.textContent;
    btnOk.textContent = "提交中…";
    try {
      const b64 = itpMaskToGrayB64(mc);
      const j = await post({ job: info.job, action: "apply", mask: b64 });
      if (!j || !j.ok) throw new Error((j && j.error) || "提交失败");
      if (node) {
        node.__guluMaskJob = null;
        node.__guluCompText = "已提交蒙版，正在合成…";
        itpDirty(node);
      }
      itpMaskClose();
    } catch (e) {
      btnOk.disabled = false;
      btnOk.textContent = old;
      state.textContent = "提交失败：" + (e && e.message ? e.message : e);
    }
  });

  // Esc 关闭（不取消任务，稍后右键还能重新打开）
  const onKey = (ev) => {
    if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      itpMaskClose();
    }
  };
  ITP_MASK_UI.onKey = onKey;
  document.addEventListener("keydown", onKey, true);

  veil.addEventListener("pointerdown", (ev) => {
    if (ev.target === veil) itpMaskClose();
  });

  return true;
}

/** 出口节点右键：手动擦除模式 / 有等待中的 job 时打开擦除界面 */
function itpCompContext(node) {
  const job = node.__guluMaskJob;
  if (job) {
    itpOpenMaskEditor(node, job);
    return true;
  }
  // 没有事件缓存（刷新过）→ 问服务端这个节点还有没有在等
  fetch("/gulu/edit_mask_job?node=" + encodeURIComponent(String(node.id)))
    .then((r) => (r.ok ? r.json() : null))
    .then((j) => {
      if (j && j.ok && j.job) {
        node.__guluMaskJob = j;
        itpOpenMaskEditor(node, j);
      } else {
        node.__guluMaskJob = null;      // 服务端已没有这个任务（超时/取消过）→ 清掉等待标记
        itpDirty(node);
        alert("当前没有等待中的擦除任务。\n把「合成模式」切到「手动擦除」，运行到这个节点会自动暂停等你画蒙版。");
      }
    })
    .catch(() => alert("查不到擦除任务（服务端未响应）"));
  return true;
}

/* ---------- 方向键微调 offset（只重跑合成，Qwen 段吃缓存） ---------- */

let ITP_NUDGE_TIMER = null;

function itpQueuePrompt() {
  const app = itpApp();
  try {
    if (app && typeof app.queuePrompt === "function") {
      app.queuePrompt(0, 1);
      return true;
    }
  } catch (e) { /* 试下一个入口 */ }
  try {
    if (ITP_APP.api && typeof ITP_APP.api.queuePrompt === "function") {
      ITP_APP.api.queuePrompt(0);
      return true;
    }
  } catch (e) { /* 忽略 */ }
  return false;
}

/**
 * 改 offset_x / offset_y 并防抖重跑。
 * 只要 Qwen 段的输入没变，ComfyUI 会命中缓存，实际只重算这个合成节点（纯 PIL，百毫秒级）。
 */
function itpNudgeOffset(node, name, delta) {
  const w = node.widgets && node.widgets.find((x) => x.name === name);
  if (!w) return false;
  const old = Number(w.value || 0);
  const val = Math.max(-4096, Math.min(4096, old + delta));   // 与后端 INT 上下限一致
  if (val === old) return false;

  w.value = val;
  // 只传值：ComfyUI 的 widget.callback(value, canvas, node, pos, event) 第二参是 canvas，
  // 传错对象可能被当成画布用出问题
  if (typeof w.callback === "function") {
    try { w.callback(val); } catch (e) { /* 忽略 */ }
  }

  const ix = node.widgets.find((x) => x.name === "offset_x");
  const iy = node.widgets.find((x) => x.name === "offset_y");
  const now = `offset (${Number(ix && ix.value || 0)}, ${Number(iy && iy.value || 0)})`;
  node.__guluCompText = now + " · 重算中…";
  itpDirty(node);

  clearTimeout(ITP_NUDGE_TIMER);
  ITP_NUDGE_TIMER = setTimeout(() => {
    if (!itpQueuePrompt()) {
      node.__guluCompText = now + " · 请手动点运行";
      itpDirty(node);
    }
  }, 420);
  return true;
}

/* ==================================================================
 * 前置提示词编辑器（前置提示词拼接节点专用）
 * ------------------------------------------------------------------
 * 一段 = 开关 + 备注 + 内容。备注只给自己看，不进输出。
 * 数据存进隐藏的「词段清单」widget（JSON），随工作流一起保存。
 * 上方编辑、下方结果预览 —— 打开的词段按顺序拼，输入提示词接在后面。
 * ================================================================== */

const ITP_PREFIX_ROW_PITCH = 80;  // 每段节奏（段高 75 + 间隙 5）
const ITP_PREFIX_VISIBLE = 5;     // 新建节点默认显示的段数上限（之后由用户拖角决定）
const ITP_PREFIX_MIN_ROWS = 2;    // 面板最小高度：至少显示 2 段（不够 2 段则全显示）
const ITP_PREFIX_STORE = "gulu.prefix.last.v1";

/* 面板尺寸常量（无头 Chromium 真 DOM 实测，340 宽）：
 *   固定 chrome = padding(2+8) + head(21) + foot(22) + pvHead(16) + pv(58) + 4×gap(4) = 143
 *   段内容      = 80n - 5（每段 75 + 间隙 5）；空提示 = 30 */
const ITP_PREFIX_CHROME_H = 143;
const ITP_PREFIX_EMPTY_H = 30;

/** 纯解析：不铺空槽，读到什么就是什么 */
function itpPrefixParse(text) {
  let items = [];
  try {
    const parsed = JSON.parse(text || "[]");
    if (Array.isArray(parsed)) {
      items = parsed.map((x) => ({
        note: String((x && x.note) || ""),
        text: String((x && x.text) || ""),
        on: !x || x.on !== false,
      }));
    }
  } catch (e) { items = []; }
  return items;
}

/** 有实际内容（备注或正文任意一段不为空） */
function itpPrefixHasContent(list) {
  return (list || []).some(
    (x) => String(x.text || "").trim() || String(x.note || "").trim()
  );
}

function itpPrefixLoad(node, listW) {
  const items = itpPrefixParse(listW && listW.value);
  // 空项目：先铺 5 个空槽位，再靠「+ 添加词段」继续加
  if (!items.length) {
    for (let i = 0; i < 5; i++) items.push({ note: "", text: "", on: true });
  }
  return items;
}

function itpPrefixContentH(count) {
  return count ? (ITP_PREFIX_ROW_PITCH * count - 5) : ITP_PREFIX_EMPTY_H;
}

/**
 * 面板高度（= DOMWidget 的 growable minHeight 来源）
 *   count 词段数；maxRows 最多显示几段（不传 = 全部）
 * ★ 官方 DOMWidgetImpl.computeLayoutSize() 的 getMinHeight 返回值（最小高度，不是 computeSize 硬顶）；
 *   节点比它高出来的部分由官方布局自动分给面板（growable），面板内 rowsBox flex:1 自然多显示几段。
 */
function itpPrefixPanelHeight(count, maxRows) {
  const content = itpPrefixContentH(count);
  const cap = (maxRows && count) ? (ITP_PREFIX_ROW_PITCH * maxRows - 5) : content;
  return ITP_PREFIX_CHROME_H + Math.min(content, cap);
}

function itpBuildPrefixEditor(node) {
  const listW = node.widgets && node.widgets.find((w) => w.name === "词段清单");
  if (listW) itpShow(listW, false);

  const atBuild = listW ? String(listW.value || "") : "";   // 建节点那一瞬的原文
  let items = itpPrefixLoad(node, listW);

  // 词段是空的 → 试试记忆里的「上次词段」（新节点直接带上，省得重打一遍）
  let restored = false;
  let hint = "";
  if (!itpPrefixHasContent(items)) {
    try {
      const raw = localStorage.getItem(ITP_PREFIX_STORE);
      const mem = itpPrefixParse(raw);
      if (itpPrefixHasContent(mem)) {
        items = mem;
        restored = true;
        hint = "上次词段";
      }
    } catch (e) { /* 忽略 */ }
  }

  /* 官方 DOMWidget 规范（frontend 1.61 DOMWidgetImpl）：
   *   不覆盖 widget.computeSize；DOM 控件天生 growable，下限由 options.getMinHeight() 给；
   *   wrap 铺满控件容器：height:100% + flex column + min-height:0 + overflow:hidden。 */
  const wrap = itpDiv(
    "display:flex;flex-direction:column;gap:4px;padding:2px 6px 8px;" +
    "box-sizing:border-box;height:100%;min-height:0;overflow:hidden;color:inherit;" +
    "font-family:system-ui,'Segoe UI','Microsoft YaHei',sans-serif;"
  );

  const head = itpDiv("display:flex;gap:4px;align-items:center;flex:none;");
  const title = itpDiv(
    "flex:1;min-width:0;font-size:11px;opacity:.72;", "词段（上=备注 / 下=内容）"
  );
  const allOn = itpBtn("全开", "height:21px;padding:0 7px;font-size:10px;");
  const allOff = itpBtn("全关", "height:21px;padding:0 7px;font-size:10px;");
  head.appendChild(title);
  head.appendChild(allOn);
  head.appendChild(allOff);

  /* ---------------- 行列表 ----------------
   * flex:1 1 auto → 节点分到多少高度，列表就占满剩余空间：
   * 拖高 = 自然多显示几段；不够就内部滚动。不再用 maxHeight 写死。 */
  const rowsBox = itpDiv(
    "display:flex;flex-direction:column;gap:5px;overflow-y:auto;overflow-x:hidden;" +
    "flex:1 1 auto;min-height:0;padding-right:2px;"
  );

  const foot = itpDiv("display:flex;gap:4px;align-items:center;flex:none;");
  const addBtn = itpBtn("+ 添加词段", "height:22px;padding:0 8px;font-size:11px;");
  const counter = itpDiv("flex:1;min-width:0;text-align:right;font-size:10px;opacity:.55;", "");
  foot.appendChild(addBtn);
  foot.appendChild(counter);

  const pvHead = itpDiv("font-size:10px;opacity:.55;padding-top:3px;flex:none;", "拼接预览（启用的词段）：");
  /* 预览框定高 58（内容 48 + 上下 padding 8 + 边框 2）：高度不随文字行数抖，面板公式才稳 */
  const pv = itpDiv(
    "font-size:11px;line-height:1.4;opacity:.9;color:inherit;white-space:pre-wrap;" +
    "word-break:break-word;user-select:text;-webkit-user-select:text;cursor:text;" +
    "height:58px;box-sizing:border-box;overflow-y:auto;padding:4px 6px;border-radius:5px;flex:none;" +
    "background:rgba(0,0,0,.18);border:1px solid rgba(128,128,128,.22);", ""
  );

  wrap.appendChild(head);
  wrap.appendChild(rowsBox);
  wrap.appendChild(foot);
  wrap.appendChild(pvHead);
  wrap.appendChild(pv);

  /* 官方 growable DOM widget：
   *   不覆盖 computeSize；只给 getMinHeight（最少显示 MIN_ROWS 段的真实高度）；
   *   不设 getMaxHeight → 节点拖多高，多出来的高度全归面板（rowsBox flex:1 吃掉），
   *   头部/脚部/预览永远贴边，不会出现「底部一块空白」。 */
  const widget = node.addDOMWidget("前置词段面板", "gulu_prefix_editor", wrap, {
    serialize: false,
    hideOnZoom: false,
    getMinHeight: () => itpPrefixPanelHeight(items.length, ITP_PREFIX_MIN_ROWS),
  });

  /* ---------------- 节点高度（官方布局主导，插件只做两件事） ----------------
   * ① 新建节点给一个舒服的初始高度（最多显示 ITP_PREFIX_VISIBLE 段，之后全靠官方拖角）；
   * ② 内容最小高度变了（增删段）时把节点钳到不低于官方最小值，
   *    原本贴着最小值的跟着内容伸缩；用户自己拖高过的不动。
   * ★ 绝不覆盖 computeSize、不挂 onResize、不用 localStorage 记段数。 */
  let lastNeed = 0;
  /** 官方 arrange()：重算并发布各 widget 的 sizing 给 Vue 布局（growable 的 minHeight 变了必须发一次） */
  function publishSizing() {
    try { if (typeof node.arrange === "function") node.arrange(); } catch (e) { /* 忽略 */ }
  }
  function nodeNeedH() {
    try { return (typeof node.computeSize === "function") ? (node.computeSize()[1] || 0) : 0; }
    catch (e) { return 0; }
  }
  function setNodeH(h) {
    try {
      const w = Math.max(340, (node.size && node.size[0]) || 0);
      if (!node.size || Math.abs(node.size[1] - h) > 0.5) node.setSize([w, h]);
    } catch (e) { /* 忽略 */ }
  }
  /** 内容变的收尾（lastNeed = 变之前的最小高度） */
  function syncMinHeight() {
    publishSizing();
    const need = nodeNeedH();
    if (!need || !node.size) { lastNeed = need; return; }
    const cur = node.size[1];
    if (cur < need - 0.5) setNodeH(need);                       // 不能矮于官方最小值
    else if (lastNeed && cur <= lastNeed + 1 && Math.abs(cur - need) > 0.5) {
      setNodeH(need);                                           // 原来贴着最小值 → 跟着伸缩
    }
    lastNeed = need;
  }
  /** 新建节点的初始高度：显示 min(段数, VISIBLE) 段；工作流载入的 size 会自然覆盖它 */
  function applyInitialHeight() {
    publishSizing();
    const base = nodeNeedH();
    if (!base) return;
    const want = itpPrefixPanelHeight(items.length, ITP_PREFIX_VISIBLE);
    const minP = itpPrefixPanelHeight(items.length, ITP_PREFIX_MIN_ROWS);
    setNodeH(Math.round(base + Math.max(0, want - minP)));
  }

  function sepOf() {
    const w = node.widgets && node.widgets.find((x) => x.name === "分隔符");
    return (w && typeof w.value === "string") ? w.value : ", ";
  }

  function preview() {
    const parts = items
      .filter((it) => it.on && it.text.trim())
      .map((it) => it.text.trim().replace(/,+$/, "").trim());
    pv.textContent = parts.join(sepOf())
      || "（还没有启用的词段；运行后输入提示词会接在后面）";
  }

  /* ---------- 存取 ----------
   * lastSeen = 上次从 widget 读到的原文；persist() 只在用户操作后调用，
   * render() 只负责画 —— 否则首次渲染会把刚读回来的工作流数据盖成空。
   */
  let lastSeen = listW ? String(listW.value || "") : "";

  function persist(fit) {
    if (listW) {
      const raw = JSON.stringify(items);
      listW.value = raw;
      lastSeen = raw;
      try {
        // 记住「上次词段」；把内容清空 = 忘掉这个默认
        if (itpPrefixHasContent(items)) localStorage.setItem(ITP_PREFIX_STORE, raw);
        else localStorage.removeItem(ITP_PREFIX_STORE);
      } catch (e) { /* 忽略 */ }
    }
    itpDirty(node);
    if (fit !== false) itpFit(node);
  }

  /** 用户改了词段：刷新界面 + 落盘 + 跟着内容调最小高度 */
  function applyChange() {
    render();
    persist();
    syncMinHeight();
  }

  /** 只画界面（不写任何数据） */
  function render() {
    counter.textContent = items.length + " 段 / " + items.filter((x) => x.on).length + " 启用"
      + (hint ? "  ·  " + hint : "");
    preview();

    const keepScroll = rowsBox.scrollTop || 0;   // 重建行前记住滚动位置，避免被弹回顶上
    rowsBox.innerHTML = "";
    if (!items.length) {
      rowsBox.scrollTop = 0;
      rowsBox.appendChild(itpDiv(
        "font-size:11px;opacity:.45;text-align:center;padding:8px 0;",
        "点下面「+ 添加词段」开始"
      ));
      return;
    }

    items.forEach((it, i) => {
      const row = itpDiv(
        "display:flex;flex-direction:column;gap:3px;padding:4px 5px 5px;border-radius:6px;flex:none;" +
        "background:" + (it.on ? "rgba(128,128,128,.10)" : "rgba(0,0,0,.12)") + ";" +
        "border:1px solid rgba(128,128,128," + (it.on ? ".24" : ".12") + ");" +
        "opacity:" + (it.on ? "1" : ".55") + ";"
      );

      // 第一行：开关 + 备注 + 上移 / 下移 / 删除
      const line1 = itpDiv("display:flex;align-items:center;gap:4px;");
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = it.on;
      cb.title = "关掉则这段不进提示词";
      cb.style.cssText = "flex:none;margin:0;cursor:pointer;accent-color:#7c9cff;";
      cb.addEventListener("change", () => { it.on = cb.checked; applyChange(); });

      const note = document.createElement("input");
      note.type = "text";
      note.value = it.note;
      note.placeholder = "备注：这段是干嘛的（不进输出）";
      note.style.cssText =
        "flex:1;min-width:0;height:21px;border-radius:5px;padding:0 6px;" +
        "border:1px solid rgba(128,128,128,.3);background:rgba(0,0,0,.2);" +
        "color:inherit;font-size:10px;outline:none;";
      note.addEventListener("input", () => { it.note = note.value; persist(false); });

      const up = itpBtn("↑", "width:18px;min-width:18px;padding:0;font-size:10px;");
      const dn = itpBtn("↓", "width:18px;min-width:18px;padding:0;font-size:10px;");
      const del = itpBtn("×", "width:18px;min-width:18px;padding:0;font-size:10px;opacity:.7;");
      up.title = "上移";
      dn.title = "下移";
      del.title = "删除这段";
      up.addEventListener("click", () => {
        if (i > 0) { const t = items[i - 1]; items[i - 1] = items[i]; items[i] = t; applyChange(); }
      });
      dn.addEventListener("click", () => {
        if (i < items.length - 1) { const t = items[i + 1]; items[i + 1] = items[i]; items[i] = t; applyChange(); }
      });
      del.addEventListener("click", () => { items.splice(i, 1); applyChange(); });

      line1.appendChild(cb);
      line1.appendChild(note);
      line1.appendChild(up);
      line1.appendChild(dn);
      line1.appendChild(del);

      // 第二行：词段正文
      const body = document.createElement("textarea");
      body.value = it.text;
      body.placeholder = "词段内容（英文词组，如：long silver hair）";
      body.rows = 2;
      body.style.cssText =
        "width:100%;box-sizing:border-box;min-height:38px;resize:vertical;" +
        "border-radius:5px;padding:3px 6px;border:1px solid rgba(128,128,128,.3);" +
        "background:rgba(0,0,0,.2);color:inherit;font-size:11px;line-height:1.35;" +
        "outline:none;font-family:inherit;";
      body.addEventListener("input", () => { it.text = body.value; persist(false); preview(); });

      row.appendChild(line1);
      row.appendChild(body);
      rowsBox.appendChild(row);
    });
    rowsBox.scrollTop = keepScroll;        // 画完还原滚动位置
    // 注意：这个 render 绝不写 widget —— 数据改动只由用户操作触发
  }

  allOn.addEventListener("click", () => { items.forEach((x) => { x.on = true; }); applyChange(); });
  allOff.addEventListener("click", () => { items.forEach((x) => { x.on = false; }); applyChange(); });
  addBtn.addEventListener("click", () => {
    items.push({ note: "", text: "", on: true });
    applyChange();
    rowsBox.scrollTop = rowsBox.scrollHeight;
  });

  // 分隔符改了也刷一次预览
  const sepW = node.widgets && node.widgets.find((x) => x.name === "分隔符");
  if (sepW && !sepW.__guluPrefixHooked) {
    sepW.__guluPrefixHooked = true;
    const prev = sepW.callback;
    sepW.callback = function () {
      const out = prev ? prev.apply(this, arguments) : undefined;
      preview();
      return out;
    };
  }

  node.__guluPrefixUI = { pv };

  /** 值被外部改了（读工作流、撤销…）→ 重新读回来画一遍 */
  function syncFromWidget(force) {
    if (!listW) return;
    const raw = String(listW.value || "");
    if (!force && raw === lastSeen) return;
    lastSeen = raw;
    items = itpPrefixLoad(node, listW);
    hint = "";
    render();
    itpFit(node);
    syncMinHeight();
  }

  node.__guluPrefixEditor = { reload: function () { syncFromWidget(true); } };

  // 前端写 widgets_values 的时机不可靠 → 再轻量盯一下（700ms 字符串比较）
  const watcher = setInterval(() => syncFromWidget(false), 700);
  const prevRemoved = node.onRemoved;
  node.onRemoved = function () {
    clearInterval(watcher);
    return prevRemoved ? prevRemoved.apply(this, arguments) : undefined;
  };

  setTimeout(() => {
    // 这期间 widget 可能被「读工作流」写进了真值 → 以真值为准，不能拿记忆值盖掉
    if (listW && String(listW.value || "") !== atBuild) {
      syncFromWidget(true);          // 工作流里的 size 由官方布局恢复，这里只补不低于最小高度
    } else {
      render();
      if (restored) persist();
      applyInitialHeight();          // 新建节点：默认显示 min(段数, VISIBLE) 段
      lastNeed = nodeNeedH();
    }
    itpFit(node);
    itpDirty(node);
  }, 0);
}

/** 运行后把"含输入提示词"的完整结果写进预览 */
function itpUpdatePrefixPanel(node, message) {
  const list = message && message.gulu_prefix;
  const item = Array.isArray(list) ? list[0] : null;
  if (!item) return;
  const pv = wrapPrefixPreview(node);
  if (!pv) return;
  pv.textContent = item.full || "（空）";
  pv.title = "完整提示词共 " + (item.chars || 0) + " 字，启用 " + (item.segments || 0) + " 段";
  itpDirty(node);
}

function wrapPrefixPreview(node) {
  const w = node.__guluPrefixUI;
  return w && w.pv ? w.pv : null;
}

/* ==================================================================
 * 循环推进（批量导入 / LoRA 轮转 专用）
 * ------------------------------------------------------------------
 * ComfyUI 的图是 DAG，线不能接回自己形成环（会被 dependency_cycle 拒绝），
 * 所以「这一轮结束了」这个信号不能靠接线，而是用框架自己的事件：
 *
 *   executed           —— 某个节点跑完了（太早！下游可能还在采样）
 *   execution_success  —— 整轮工作流全部跑完（正确时机）
 *   execution_error / execution_interrupted —— 出错或取消，停止推进
 *
 * 所以流程是：loader 跑完先记住「还有下一张」→ 等整轮 success →
 * 才把「循环位置」+1 并提交下一轮。复杂工作流里也绝不会提前抢跑。
 * ================================================================== */

/* 同一轮里可能有好几个循环节点（图像批量 + 提示词批量 + LoRA 轮转）。
 * 所以这里必须按 nodeId 分别收集，不能用单个变量 —— 否则后执行的那个会把前一个冲掉，
 * 表现就是「只有一路在推进，另一路永远卡在第 1 条」。 */
const ITP_LOOP_PENDING = new Map();   // nodeId -> { nodeId, promptId, info }

/* 控制台日志里给节点起个人能看懂的名字 */
const ITP_LOOP_LABEL = {
  ImageBatchLoopLoader: "图像批量导入",
  PromptBatchLoopLoader: "提示词批量导入",
  LoRACycleCN: "LoRA 轮转",
};
let ITP_QUEUE_WRAPPED = false;
let ITP_EVENTS_HOOKED = false;

function itpLoopNodes(app) {
  const g = app && app.graph;
  return ((g && g._nodes) || []).filter((n) => {
    const c = ITP_NODES[n.type];
    return !!(c && c.loop);
  });
}

function itpSetLoopIndex(node, value) {
  const w = node.widgets && node.widgets.find((x) => x.name === "循环位置");
  if (!w || typeof value !== "number" || !isFinite(value)) return;
  w.value = value;
  // 面板里的勾跟着循环位置走（开始运行归零 / 每轮推进 / 跑完复位 都走这里）
  try {
    const ed = node.__guluLoraEditor;
    if (ed && typeof ed.refreshActive === "function") ed.refreshActive();
  } catch (e) { /* 忽略 */ }
}

function itpFindLoopNode(app, nodeId) {
  const g = app && app.graph;
  if (!g) return null;
  let n = null;
  if (g.getNodeById) {
    n = g.getNodeById(nodeId) || g.getNodeById(Number(nodeId));
  }
  if (!n) {
    n = (g._nodes || []).find((x) => String(x.id) === String(nodeId));
  }
  const c = n ? ITP_NODES[n.type] : null;
  return c && c.loop ? n : null;
}

/** 包一层 queuePrompt：手动点运行时把所有循环节点归零，从第一张重新开始 */
function itpWrapQueue(app) {
  if (ITP_QUEUE_WRAPPED || !app || typeof app.queuePrompt !== "function") return;
  ITP_QUEUE_WRAPPED = true;
  const orig = app.queuePrompt;
  app.queuePrompt = function () {
    try {
      if (!window.__guluAutoQueue) {
        ITP_LOOP_PENDING.clear();
        for (const n of itpLoopNodes(app)) itpSetLoopIndex(n, 0);
      }
    } catch (e) { /* 忽略 */ }
    window.__guluAutoQueue = false;
    return orig.apply(this, arguments);
  };
}

/**
 * 整轮真的跑完了，才推进。items = 这一轮所有报告了 gulu_show 的循环节点。
 *
 * 两条规则：
 *   · 每个节点各自 +1 —— 所以「第 N 张图」天然配「第 N 条提示词」；
 *   · 只要有一个节点报告 more = false，整批立刻结束（按较短的那一批收尾）。
 *     不这么做的话，短的那路会被推超、后端绕回第 1 条 → 无限出图。
 */
function itpApplyPending(app, items) {
  let needQueue = false;
  let anyDone = false;

  for (const it of items) {
    const node = itpFindLoopNode(app, it.nodeId);
    if (!node) continue;
    const info = it.info || {};
    const label = ITP_LOOP_LABEL[node.type] || "批量节点";

    if (!info.more) {
      itpSetLoopIndex(node, 0);
      itpDirty(node);
      anyDone = true;
      console.log(`[GULU工具箱] ${label} 完成：共 ${info.total} 条`);
      continue;
    }

    // next 优先用后端给的；老版本没这个字段就用 index + 1 兜底
    const nextIdx = (typeof info.next === "number") ? info.next : (Number(info.index) + 1);
    itpSetLoopIndex(node, nextIdx);
    itpDirty(node);
    needQueue = true;
    console.log(`[GULU工具箱] ${label} ${info.index + 1}/${info.total} 完成 → 推进到第 ${nextIdx + 1} 个`);
  }

  if (anyDone || !needQueue) {
    // 有一路跑完 = 这一批结束；所有循环节点一起复位，免得下次手动运行从中间开始
    for (const n of itpLoopNodes(app)) itpSetLoopIndex(n, 0);
    window.__guluAutoQueue = false;
    if (anyDone) console.log("[GULU工具箱] 有一路已跑完，本批结束（按较短的那批收尾）");
    return;
  }

  window.__guluAutoQueue = true;
  setTimeout(() => {
    try {
      const p = app.queuePrompt(0, 1);
      if (p && typeof p.catch === "function") p.catch(() => {});
    } catch (e) {
      window.__guluAutoQueue = false;
      console.warn("[GULU工具箱] 自动循环中断：", e);
    }
  }, 120);
}

/** 挂框架事件：记待推进的轮次、整轮成功才推进、出错就停 */
function itpHookLoopEvents(app) {
  if (ITP_EVENTS_HOOKED) return;
  const api = app && app.api;
  if (!api || typeof api.addEventListener !== "function") return;
  ITP_EVENTS_HOOKED = true;

  api.addEventListener("executed", (e) => {
    const d = e && e.detail;
    if (!d || !d.output) return;
    const list = d.output.gulu_show;
    const info = Array.isArray(list) ? list[0] : null;
    if (!info) return;
    // 「一次模式」不循环；没有 mode 字段的老节点默认按循环处理
    if (info.mode && info.mode !== "loop") return;

    const nodeId = String(d.display_node != null ? d.display_node : d.node);
    ITP_LOOP_PENDING.set(nodeId, { nodeId, promptId: d.prompt_id, info });
  });

  api.addEventListener("execution_success", (e) => {
    const pid = e && e.detail && e.detail.prompt_id;
    if (ITP_LOOP_PENDING.size === 0) return;

    const items = [];
    for (const it of ITP_LOOP_PENDING.values()) {
      // 只认这一轮（prompt_id 对得上）的报告，避免上一轮的残留混进来
      if (!pid || !it.promptId || it.promptId === pid) items.push(it);
    }
    ITP_LOOP_PENDING.clear();
    if (!items.length) return;

    itpApplyPending(app, items);
  });

  const stop = () => { ITP_LOOP_PENDING.clear(); };
  api.addEventListener("execution_error", stop);
  api.addEventListener("execution_interrupted", stop);
}

/* ==================================================================
 * 选择文件上传（照官方「加载图像」的做法）
 * 浏览器只能拿到文件名、拿不到完整路径，所以走 ComfyUI 自己的
 * /upload/image 接口把文件复制进 input 目录，再把文件名写进输入框。
 * 后端认得 input 目录里的文件名，所以填完直接能跑。
 * 两种入口共用同一段上传逻辑：点按钮选、直接把文件拖到节点上。
 * ================================================================== */

const ITP_IMG_EXT = /\.(png|jpe?g|webp|bmp|gif|tif?f|avif)$/i;

function itpFileAllowed(file, accept) {
  if (!accept) return true;
  // dragover 阶段 files[0] 常常是 undefined —— 这里必须挡住，否则抛错会让
  // preventDefault 执行不到，浏览器就判定「不接受放置」，drop 永远不触发。
  if (!file) return false;
  const name = (file.name || "").toLowerCase();
  const type = (file.type || "").toLowerCase();
  for (const rule of String(accept).split(",")) {
    const r = rule.trim().toLowerCase();
    if (!r) continue;
    if (r.endsWith("/*")) {
      if (type.startsWith(r.slice(0, -1))) return true;   // image/* -> image/
    } else if (r.startsWith(".")) {
      if (name.endsWith(r)) return true;
    } else if (type === r) {
      return true;
    }
  }
  // 浏览器有时给不出 MIME（尤其是拖进来的 txt），按扩展名兜一道
  if (accept.includes("image") && ITP_IMG_EXT.test(name)) return true;
  return false;
}

/** dragover 阶段只认 types —— files 这时候还是空的，不能拿来判断 */
function itpDragHasFiles(ev) {
  const dt = ev && ev.dataTransfer;
  if (!dt) return false;
  try {
    if (dt.types && Array.prototype.indexOf.call(dt.types, "Files") >= 0) return true;
  } catch (e) { /* types 是 DOMStringList，个别浏览器会抛 */ }
  try { if (dt.files && dt.files.length > 0) return true; } catch (e) { /* ignore */ }
  try { if (dt.items && dt.items.length > 0) return true; } catch (e) { /* ignore */ }
  return false;
}

/** drop 阶段取文件：files 优先，取不到再从 items 里挖（有些浏览器 drop 时 files 为空） */
function itpDropFiles(ev) {
  const dt = ev && ev.dataTransfer;
  const out = [];
  if (!dt) return out;
  try {
    if (dt.files) for (let i = 0; i < dt.files.length; i++) out.push(dt.files[i]);
  } catch (e) { /* ignore */ }
  if (!out.length) {
    try {
      const items = dt.items ? Array.prototype.slice.call(dt.items) : [];
      for (const it of items) {
        if (it && it.kind === "file") {
          const f = it.getAsFile();
          if (f) out.push(f);
        }
      }
    } catch (e) { /* ignore */ }
  }
  return out;
}

async function itpUploadFile(node, widget, file) {
  const body = new FormData();
  body.append("image", file);          // 字段名固定叫 image，传文本文件也一样收
  body.append("type", "input");
  body.append("overwrite", "true");    // 同名直接覆盖，不堆 (1)(2)

  const res = await fetch("/upload/image", { method: "POST", body });
  if (!res.ok) throw new Error("HTTP " + res.status);
  const data = await res.json();

  const name = data.subfolder ? `${data.subfolder}/${data.name}` : data.name;
  widget.value = name;
  if (typeof widget.callback === "function") widget.callback(name, node);
  console.log(`[GULU工具箱] 已上传 ${file.name} → input/${name}`);
  itpFit(node);
  itpDirty(node);
  return name;
}

function itpUploadAndFill(node, widget, accept) {
  const picker = document.createElement("input");
  picker.type = "file";
  picker.accept = accept || "";
  picker.style.position = "fixed";
  picker.style.left = "-9999px";
  picker.style.top = "0";

  picker.addEventListener("change", async () => {
    const file = picker.files && picker.files[0];
    picker.remove();
    if (!file) return;
    try {
      await itpUploadFile(node, widget, file);
    } catch (e) {
      console.warn("[GULU工具箱] 上传失败：", e);
      alert("上传失败：" + (e && e.message ? e.message : e));
    }
  });

  document.body.appendChild(picker);
  picker.click();
}

/* 把文件拖到节点上也能装载（前端会先问 onDragOver，返回 true 才把 drop 交给这个节点） */
function itpWireDrop(node, widget, accept) {
  node.onDragOver = function (e) {
    const dt = e && e.dataTransfer;
    if (!dt || !dt.types) return false;
    return Array.prototype.indexOf.call(dt.types, "Files") !== -1;
  };

  node.onDragDrop = async function (e) {
    const files = itpDropFiles(e);
    if (!files.length) return false;

    const file = files[0];
    if (!itpFileAllowed(file, accept)) {
      // 返回 false 就交还给画布默认行为（拖图片会被当成新建「加载图像」节点）
      console.log(`[GULU工具箱] 这个节点不收 ${file.name}，已忽略`);
      return false;
    }

    try {
      await itpUploadFile(node, widget, file);
      return true;
    } catch (err) {
      console.warn("[GULU工具箱] 拖放上传失败：", err);
      alert("上传失败：" + (err && err.message ? err.message : err));
      return true;
    }
  };
}

function itpAddPicker(node, conf) {
  if (!conf) return;
  const target = node.widgets && node.widgets.find((w) => w.name === conf.widget);
  if (!target) return;

  const label = conf.label || "📂 选择文件上传";
  const btn = node.addWidget("button", label, null, () => {
    itpUploadAndFill(node, target, conf.accept);
  });

  // 按钮不是数据，不写进工作流
  if (btn) {
    btn.serialize = false;
    if (btn.options) btn.options.serialize = false;
    btn.tooltip = "选一个本机文件，复制到 ComfyUI/input 后自动填进上面的框；也可以直接把文件拖到节点上";
  }

  itpWireDrop(node, target, conf.accept);
}

/* 老工作流里没有的新参数，值会是空串 / undefined → 补成默认值，别让后端去猜 */
function itpFillDefaults(node, defaults) {
  if (!defaults || !node.widgets) return;
  for (const name of Object.keys(defaults)) {
    const w = node.widgets.find((x) => x.name === name);
    if (!w) continue;
    const v = w.value;
    if (v === "" || v === null || v === undefined) {
      w.value = defaults[name];
    }
  }
}

/* ==================================================================
 * 🧬 多 LoRA 加载器
 * ------------------------------------------------------------------
 * 数据全在隐藏的「LoRA清单」widget 里：
 *   {"rows": [{"lora": "...", "on": true, "strength": 0.8}]}
 * 一行 = ⋮ 拖拽手柄 | 开关 | 文件名 | ⓘ | ◀ 强度 ▶ | ×
 * 行序 = 加载顺序（后端按数组顺序逐个叠加），拖 ⋮ 即改顺序。
 *
 * 两条铁律：
 *   ① 只有用户真的改了清单才写回 widget（render 只画界面，绝不写数据）——
 *      面板首次渲染早于「读回工作流里的保存值」，一旦渲染时就写，会把刚读到的清单盖成空。
 *   ② 每次都往 localStorage 记一份「上次清单」，新节点 / 清单为空时自动带回来，
 *      这样重启 ComfyUI、开个空白工作流也不用重新一个个挑。
 * ================================================================== */

const ITP_MLORA_ROW_H = 26;          // 行槽位（行高 22 + 间隙 2 = 24 实际节奏，留作旧引用兼容）
const ITP_MLORA_MAX_ROWS = 16;        // 新建节点默认显示的行数上限（之后由用户拖角决定）
const ITP_MLORA_MIN_ROWS = 3;         // 面板最小高度：至少显示 3 行（不够 3 行则全显示）
const ITP_MLORA_STORE = "gulu.mlora.last.v1";

/* 面板尺寸常量（无头 Chromium 真 DOM 实测，380 宽）：
 *   固定 chrome = padding(2+8) + head(20) + foot(23) + 2×gap(4) = 61
 *   行内容      = 24n - 2（每行 22 + 间隙 2）；空清单提示 = 28
 *   批量区      = 128 + gap 4 = 132（高度锁死 128，见 bulkBox 样式） */
const ITP_MLORA_CHROME_H = 61;
const ITP_MLORA_CONTENT_EMPTY_H = 28;
const ITP_MLORA_BULK_H = 132;
const ITP_MLORA_ROW_PITCH = 24;

/** 从 widget 里读出 rows，格式不认识就当空清单 */
function itpMloraLoad(listW) {
  let rows = [];
  try {
    let data = JSON.parse((listW && listW.value) || "{}");
    if (Array.isArray(data)) data = { rows: data };                 // 兼容纯数组
    if (data && Array.isArray(data.rows)) {
      rows = data.rows
        .filter((x) => x && x.lora)
        .map((x) => ({
          lora: String(x.lora),
          on: x.on !== false,
          strength: typeof x.strength === "number" ? x.strength : 1.0,
        }));
    }
  } catch (e) { rows = []; }
  return { rows };
}

/** 行内容自然高度 */
function itpMloraContentH(count) {
  return count ? (ITP_MLORA_ROW_PITCH * count - 2) : ITP_MLORA_CONTENT_EMPTY_H;
}

/**
 * 面板高度（= DOMWidget 的 growable minHeight 来源）
 *   count    LoRA 条数
 *   bulkOpen 批量区是否展开
 *   maxRows  最多显示几行（不传 = 全部显示）
 * ★ 这是官方 DOMWidgetImpl.computeLayoutSize() 的 getMinHeight 返回值（固定最小高度，
 *   不是 computeSize 硬顶）；节点比它高出来的部分由官方布局自动分给面板（growable），
 *   面板内部 rowsBox 是 flex:1 → 自然多显示几行。
 */
function itpMloraHeight(count, bulkOpen, maxRows) {
  const content = itpMloraContentH(count);
  const cap = (maxRows && count) ? (ITP_MLORA_ROW_PITCH * maxRows - 2) : content;
  return ITP_MLORA_CHROME_H + Math.min(content, cap) + (bulkOpen ? ITP_MLORA_BULK_H : 0);
}

function itpBuildMultiLora(node) {
  if (node.__guluMLoraBuilt) return;
  node.__guluMLoraBuilt = true;

  const listW = node.widgets && node.widgets.find((w) => w.name === "LoRA清单");
  if (listW) itpShow(listW, false);         // 原始输入框只当数据容器

  const loaded = itpMloraLoad(listW);
  let rows = loaded.rows;
  const atBuild = listW ? String(listW.value || "") : "";   // 建节点那一瞬的原文

  // 清单是空的 → 试试记忆里的「上次清单」（新节点直接带上，省得重新挑）
  let restored = false;
  let hint = "";
  if (!rows.length) {
    try {
      const raw = localStorage.getItem(ITP_MLORA_STORE);
      if (raw) {
        const mem = itpMloraLoad({ value: raw }).rows;
        if (mem.length) {
          rows = mem;
          restored = true;
          hint = "上次清单";
        }
      }
    } catch (e) { /* 隐身模式 / 禁 cookie，忽略 */ }
  }

  /* 官方 DOMWidget 规范（frontend 1.61 DOMWidgetImpl）：
   *   · 自定义节点不覆盖 widget.computeSize（一覆盖就被当 fixed 高度，和官方布局/拖角打架）；
   *   · DOM 控件天生是 growable：高度 = 节点剩余空间，下限由 options.getMinHeight() 给；
   *   · 面板内部用 flex：rowsBox flex:1 → 节点拖高就多显示几行，拖到下限就滚动，
   *     框架自己管节点高度、拖角、存档，插件不再 setSize 抢方向盘。
   * wrap 铺满控件容器：height:100% + flex column + min-height:0。 */
  const wrap = itpDiv(
    "display:flex;flex-direction:column;gap:4px;padding:2px 6px 8px;" +
    "box-sizing:border-box;height:100%;min-height:0;overflow:hidden;color:inherit;" +
    "font-family:system-ui,'Segoe UI','Microsoft YaHei',sans-serif;"
  );

  /* ---------------- 头部：全开 / 全关 / 计数 ---------------- */
  const head = itpDiv("display:flex;gap:4px;align-items:center;flex:none;");
  const allOn = itpBtn("全开", "height:20px;padding:0 7px;font-size:10px;");
  const allOff = itpBtn("全关", "height:20px;padding:0 7px;font-size:10px;");
  allOn.title = "所有行都打开";
  allOff.title = "所有行都关掉（整块旁路，模型原样输出）";

  const counter = itpDiv(
    "flex:1;min-width:0;text-align:right;font-size:10px;opacity:.55;", ""
  );

  head.appendChild(allOn);
  head.appendChild(allOff);
  head.appendChild(counter);

  /* ---------------- 批量添加区 ---------------- */
  let bulkOpen = false;
  const bulkSel = new Set();
  let bulkQuery = "";
  let allFiles = [];

  const bulkBox = itpDiv(
    "display:none;flex-direction:column;gap:4px;padding:5px;border-radius:6px;flex:none;" +
    "height:" + (ITP_MLORA_BULK_H - 4) + "px;box-sizing:border-box;" +   // 128 + gap 4 → 恒定 132
    "background:rgba(0,0,0,.18);border:1px solid rgba(128,128,128,.22);"
  );
  const qInput = document.createElement("input");
  qInput.type = "text";
  qInput.placeholder = "搜索：输入路径关键词过滤（如 Krea2_自建人物）";
  qInput.style.cssText =
    "width:100%;box-sizing:border-box;height:23px;border-radius:5px;padding:0 6px;flex:none;" +
    "border:1px solid rgba(128,128,128,.35);background:rgba(0,0,0,.28);" +
    "color:inherit;font-size:11px;outline:none;";
  const bList = itpDiv(
    "display:flex;flex-direction:column;gap:1px;overflow-y:auto;overflow-x:hidden;" +
    "flex:1 1 auto;min-height:0;padding:2px;border-radius:5px;background:rgba(0,0,0,.16);"
  );
  const bFoot = itpDiv("display:flex;gap:4px;align-items:center;flex:none;");
  const addSelBtn = itpBtn("添加选中", "height:22px;padding:0 6px;font-size:11px;");
  const allMatchBtn = itpBtn("全选匹配", "height:22px;padding:0 6px;font-size:11px;");
  const bHint = itpDiv("flex:1;min-width:0;font-size:10px;opacity:.5;text-align:right;", "");
  bFoot.appendChild(addSelBtn);
  bFoot.appendChild(allMatchBtn);
  bFoot.appendChild(bHint);
  bulkBox.appendChild(qInput);
  bulkBox.appendChild(bList);
  bulkBox.appendChild(bFoot);

  /* ---------------- 行列表 ----------------
   * flex:1 1 auto → 面板拿到多少高度，列表就占满剩余空间：
   * 节点拖高 = 自然多显示几行；不够就内部滚动。不再用 maxHeight 写死。 */
  const rowsBox = itpDiv(
    "display:flex;flex-direction:column;gap:2px;overflow-y:auto;overflow-x:hidden;" +
    "flex:1 1 auto;min-height:0;"
  );

  /* ---------------- 底部：下拉 + 添加 ---------------- */
  const foot = itpDiv("display:flex;gap:4px;align-items:center;flex:none;");
  const sel = document.createElement("select");
  sel.style.cssText =
    "flex:1;min-width:0;height:23px;border-radius:6px;padding:0 4px;" +
    "border:1px solid rgba(128,128,128,.35);background:rgba(0,0,0,.28);" +
    "color:inherit;font-size:11px;outline:none;cursor:pointer;";
  const addBtn = itpBtn("+ 添加", "height:23px;padding:0 9px;font-size:11px;");
  const bulkBtn = itpBtn("批量", "height:23px;padding:0 7px;font-size:11px;");
  foot.appendChild(sel);
  foot.appendChild(addBtn);
  foot.appendChild(bulkBtn);

  wrap.appendChild(head);
  wrap.appendChild(bulkBox);
  wrap.appendChild(rowsBox);
  wrap.appendChild(foot);

  /* 官方 growable DOM widget：
   *   不覆盖 computeSize；只给 getMinHeight（最少显示 MIN_ROWS 行的真实高度）。
   *   不设 getMaxHeight → 节点拖多高，多出来的高度全部归面板（rowsBox flex:1 吃掉），
   *   不会出现「页脚下面一块空白」。 */
  const widget = node.addDOMWidget("多LoRA面板", "gulu_mlora_editor", wrap, {
    serialize: false,
    hideOnZoom: false,
    getMinHeight: () => itpMloraHeight(rows.length, bulkOpen, ITP_MLORA_MIN_ROWS),
  });

  /* ---------------- 存取 ----------------
   * lastSeen = 上次从 widget 读到的原文，用来判断「值是不是被外部改了」
   * persist() 只在用户操作后调用；render() 绝不写数据
   */
  let lastSeen = listW ? String(listW.value || "") : "";
  let dragging = false;

  /* ---------------- 节点高度（官方布局主导，插件只做两件事） ----------------
   * ① 新建节点给一个舒服的初始高度（最多显示 ITP_MLORA_MAX_ROWS 行，之后全靠官方拖角）；
   * ② 内容最小高度变了（增删行 / 开关批量区）时把节点钳到不低于官方最小值，
   *    原本贴着最小值的节点跟着内容伸缩；用户自己拖高过的不动。
   * ★ 绝不覆盖 computeSize、不挂 onResize、不用 localStorage 记行数——
   *   高度归官方 growable 布局管（DOMWidgetImpl.computeLayoutSize → getMinHeight）。 */
  let lastNeed = 0;
  /** 官方 arrange()：重算并发布各 widget 的 sizing 给 Vue 布局（growable 的 minHeight 变了必须发一次） */
  function publishSizing() {
    try { if (typeof node.arrange === "function") node.arrange(); } catch (e) { /* 忽略 */ }
  }
  function nodeNeedH() {
    try { return (typeof node.computeSize === "function") ? (node.computeSize()[1] || 0) : 0; }
    catch (e) { return 0; }
  }
  function setNodeH(h) {
    try {
      const w = Math.max(380, (node.size && node.size[0]) || 0);
      if (!node.size || Math.abs(node.size[1] - h) > 0.5) node.setSize([w, h]);
    } catch (e) { /* 忽略 */ }
  }
  /** 内容变的收尾（lastNeed = 变之前的最小高度） */
  function syncMinHeight() {
    publishSizing();
    const need = nodeNeedH();
    if (!need || !node.size) { lastNeed = need; return; }
    const cur = node.size[1];
    if (cur < need - 0.5) setNodeH(need);                       // 不能矮于官方最小值
    else if (lastNeed && cur <= lastNeed + 1 && Math.abs(cur - need) > 0.5) {
      setNodeH(need);                                           // 原来贴着最小值 → 跟着伸缩
    }
    lastNeed = need;
  }
  /** 新建节点的初始高度：显示 min(条数, 16) 行；工作流载入的 size 会自然覆盖它 */
  function applyInitialHeight() {
    publishSizing();
    const base = nodeNeedH();
    if (!base) return;
    const want = itpMloraHeight(rows.length, false, ITP_MLORA_MAX_ROWS);
    const minP = itpMloraHeight(rows.length, false, ITP_MLORA_MIN_ROWS);
    setNodeH(Math.round(base + Math.max(0, want - minP)));
  }

  function persist(fit) {
    if (listW) {
      const raw = JSON.stringify({ rows: rows });
      listW.value = raw;
      lastSeen = raw;
      try {
        // 记住「上次清单」；清空清单 = 忘掉默认
        if (rows.length) localStorage.setItem(ITP_MLORA_STORE, raw);
        else localStorage.removeItem(ITP_MLORA_STORE);
      } catch (e) { /* 忽略 */ }
    }
    itpDirty(node);
    if (fit !== false) itpFit(node, 380);
  }

  /** 用户改了清单：刷新界面 + 落盘 + 跟着内容调最小高度 */
  function applyChange() {
    render();
    persist();
    syncMinHeight();
  }

  /* ---------------- 右键菜单：置顶 / 置底 / 替换（只排序或换文件，不锁定） ---------------- */
  let rowMenuEl = null;
  let replacePopEl = null;

  function placePopup(el, x, y) {
    const vw = (window && window.innerWidth) || 1280;
    const vh = (window && window.innerHeight) || 800;
    const r = (el.getBoundingClientRect && el.getBoundingClientRect()) || { width: 0, height: 0 };
    const w = r.width || el.offsetWidth || 120;
    const h = r.height || el.offsetHeight || 80;
    let left = (typeof x === "number" && isFinite(x)) ? x : 8;
    let top = (typeof y === "number" && isFinite(y)) ? y : 8;
    if (left + w > vw - 8) left = Math.max(8, vw - w - 8);
    if (top + h > vh - 8) top = Math.max(8, vh - h - 8);
    el.style.left = left + "px";
    el.style.top = top + "px";
  }

  function onRowMenuDocDown(ev) {
    if (rowMenuEl && rowMenuEl.contains && ev && ev.target && rowMenuEl.contains(ev.target)) return;
    closeRowMenu();
  }
  function onRowMenuKey(ev) {
    if (ev && ev.key === "Escape") closeRowMenu();
  }
  function closeRowMenu() {
    if (rowMenuEl) {
      if (rowMenuEl.parent && rowMenuEl.parent.removeChild) rowMenuEl.parent.removeChild(rowMenuEl);
      else if (rowMenuEl.remove) rowMenuEl.remove();
      rowMenuEl = null;
    }
    document.removeEventListener("pointerdown", onRowMenuDocDown, true);
    document.removeEventListener("keydown", onRowMenuKey, true);
  }
  function onReplaceDocDown(ev) {
    if (replacePopEl && replacePopEl.contains && ev && ev.target && replacePopEl.contains(ev.target)) return;
    closeReplacePop();
  }
  function closeReplacePop() {
    if (replacePopEl) {
      if (replacePopEl.parent && replacePopEl.parent.removeChild) replacePopEl.parent.removeChild(replacePopEl);
      else if (replacePopEl.remove) replacePopEl.remove();
      replacePopEl = null;
    }
    document.removeEventListener("pointerdown", onReplaceDocDown, true);
  }
  function closeMenus() { closeRowMenu(); closeReplacePop(); }

  const MENU_CSS =
    "position:fixed;z-index:100000;min-width:112px;padding:4px;border-radius:8px;" +
    "box-sizing:border-box;background:rgba(30,30,36,.98);" +
    "border:1px solid rgba(150,150,175,.45);box-shadow:0 10px 30px rgba(0,0,0,.6);" +
    "color:#e9e9f0;font-size:12px;line-height:1.35;" +
    "font-family:system-ui,'Segoe UI','Microsoft YaHei',sans-serif;";

  function menuItem(label, title, disabled, onClick) {
    const d = itpDiv(
      "padding:5px 10px;border-radius:5px;white-space:nowrap;" +
      "cursor:" + (disabled ? "not-allowed" : "pointer") + ";" +
      "opacity:" + (disabled ? ".38" : "1") + ";",
      label
    );
    if (title) d.title = title;
    if (!disabled) {
      d.addEventListener("mouseenter", () => { d.style.background = "rgba(124,156,255,.22)"; });
      d.addEventListener("mouseleave", () => { d.style.background = ""; });
      d.addEventListener("click", (e2) => {
        if (e2 && e2.stopPropagation) e2.stopPropagation();
        onClick();
      });
    }
    return d;
  }

  /** 把第 i 行移到最前 / 最后（只是排序，不锁定：之后拖 ⋮ 或再置顶置底照样能改） */
  function moveRow(i, toEnd) {
    if (i < 0 || i >= rows.length) return;
    const before = rows.map((x) => x.lora).join("\n");
    const moved = rows.splice(i, 1)[0];
    if (toEnd) rows.push(moved); else rows.unshift(moved);
    const after = rows.map((x) => x.lora).join("\n");
    if (before !== after) {
      console.log("[GULU工具箱] LoRA " + (toEnd ? "置底" : "置顶") + "：" + moved.lora.split(/[\\/]/).pop());
      applyChange();
    }
  }

  function openRowMenu(ev, i) {
    closeMenus();
    const x = ev ? ev.clientX : 0;
    const y = ev ? ev.clientY : 0;
    const menu = itpDiv(MENU_CSS);
    menu.id = "gulu-mlora-menu";
    menu.addEventListener("pointerdown", (e2) => { if (e2 && e2.stopPropagation) e2.stopPropagation(); });
    menu.appendChild(menuItem("置顶", "移到清单最前面（仅排序，不锁定）", i <= 0, () => {
      closeRowMenu();
      moveRow(i, false);
    }));
    menu.appendChild(menuItem("置底", "移到清单最后面（仅排序，不锁定）", i >= rows.length - 1, () => {
      closeRowMenu();
      moveRow(i, true);
    }));
    menu.appendChild(menuItem("替换", "输入 LoRA 名称搜索并替换这一行（保留强度）", false, () => {
      closeRowMenu();
      openReplacePop(i, x, y);
    }));
    rowMenuEl = menu;
    document.body.appendChild(menu);
    placePopup(menu, x, y);
    document.addEventListener("pointerdown", onRowMenuDocDown, true);
    document.addEventListener("keydown", onRowMenuKey, true);
  }

  function openReplacePop(i, x, y) {
    closeMenus();
    if (i < 0 || i >= rows.length) return;
    const cur = rows[i].lora;
    const pop = itpDiv(
      "position:fixed;z-index:100001;width:300px;padding:8px;border-radius:8px;" +
      "box-sizing:border-box;background:rgba(30,30,36,.98);" +
      "border:1px solid rgba(150,150,175,.45);box-shadow:0 10px 30px rgba(0,0,0,.6);" +
      "color:#e9e9f0;font-family:system-ui,'Segoe UI','Microsoft YaHei',sans-serif;"
    );
    pop.id = "gulu-mlora-replace";
    pop.addEventListener("pointerdown", (e2) => { if (e2 && e2.stopPropagation) e2.stopPropagation(); });

    const head = itpDiv(
      "font-size:10px;opacity:.62;margin-bottom:5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;",
      "替换第 " + (i + 1) + " 行：" + cur.split(/[\\/]/).pop()
    );
    head.title = "当前：" + cur;

    const q = document.createElement("input");
    q.type = "text";
    q.placeholder = "输入 LoRA 名称 / 目录搜索…";
    q.style.cssText =
      "width:100%;box-sizing:border-box;height:24px;border-radius:5px;padding:0 7px;" +
      "border:1px solid rgba(128,128,128,.35);background:rgba(0,0,0,.28);" +
      "color:inherit;font-size:11px;outline:none;font-family:inherit;";

    const listEl = itpDiv(
      "display:flex;flex-direction:column;gap:1px;overflow-y:auto;overflow-x:hidden;" +
      "max-height:190px;margin-top:6px;padding:2px;border-radius:5px;background:rgba(0,0,0,.16);"
    );
    const hint = itpDiv("margin-top:5px;font-size:10px;opacity:.45;text-align:right;", "");

    let query = "";

    function replaceRow(idx, f) {
      if (idx < 0 || idx >= rows.length || !f) return;
      if (rows[idx].lora === f) { closeReplacePop(); return; }
      if (rows.some((r, k) => k !== idx && r.lora === f)) return;   // 已在清单里的不重复替换
      rows[idx].lora = f;      // 强度 / 开关保持原样
      console.log("[GULU工具箱] LoRA 替换：" + f.split(/[\\/]/).pop());
      closeReplacePop();
      applyChange();
    }

    function renderReplaceList() {
      const kw = query.trim().toLowerCase();
      const matched = kw ? allFiles.filter((f) => f.toLowerCase().indexOf(kw) >= 0) : allFiles;
      const shown = matched.slice(0, 120);
      const others = new Set(rows.filter((_, idx) => idx !== i).map((r) => r.lora));
      listEl.innerHTML = "";
      if (!allFiles.length) {
        listEl.appendChild(itpDiv(
          "font-size:11px;opacity:.45;text-align:center;padding:8px 0;", "LoRA 列表还没读到…"
        ));
        hint.textContent = "";
        return;
      }
      if (!shown.length) {
        listEl.appendChild(itpDiv(
          "font-size:11px;opacity:.45;text-align:center;padding:8px 0;", "没有匹配的 LoRA"
        ));
      }
      for (const f of shown) {
        const isCur = (f === cur);
        const inList = others.has(f);
        const usable = !isCur && !inList;
        const row = itpDiv(
          "display:flex;align-items:center;gap:4px;padding:4px 6px;border-radius:5px;" +
          "font-size:11px;line-height:1.3;" +
          "cursor:" + (usable ? "pointer" : "not-allowed") + ";" +
          "opacity:" + (usable ? ".92" : ".42") + ";"
        );
        if (usable) row.dataset.pick = "1";
        const nm = itpDiv(
          "flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;",
          f.split(/[\\/]/).pop()
        );
        nm.title = f;
        row.appendChild(nm);
        if (isCur) row.appendChild(itpDiv("flex:none;font-size:10px;opacity:.8;", "当前"));
        else if (inList) row.appendChild(itpDiv("flex:none;font-size:10px;opacity:.8;", "已在清单"));
        if (usable) {
          row.addEventListener("mouseenter", () => { row.style.background = "rgba(124,156,255,.22)"; });
          row.addEventListener("mouseleave", () => { row.style.background = ""; });
          row.addEventListener("click", (e2) => {
            if (e2 && e2.stopPropagation) e2.stopPropagation();
            replaceRow(i, f);
          });
        }
        listEl.appendChild(row);
      }
      hint.textContent = "匹配 " + matched.length + " 个" +
        (matched.length > shown.length ? "（只显示前 " + shown.length + "）" : "") +
        " · Enter 选第一个 · Esc 取消";
    }

    q.addEventListener("input", () => { query = q.value; renderReplaceList(); });
    q.addEventListener("keydown", (e2) => {
      if (e2 && e2.stopPropagation) e2.stopPropagation();     // 别让 ComfyUI 当快捷键
      if (!e2) return;
      if (e2.key === "Escape") { closeReplacePop(); return; }
      if (e2.key === "Enter") {
        const first = Array.from(listEl.children).find((c) => c && c.dataset && c.dataset.pick === "1");
        if (first) first.click();
      }
    });

    pop.appendChild(head);
    pop.appendChild(q);
    pop.appendChild(listEl);
    pop.appendChild(hint);

    replacePopEl = pop;
    document.body.appendChild(pop);
    placePopup(pop, x, y);
    renderReplaceList();
    document.addEventListener("pointerdown", onReplaceDocDown, true);
    try { if (typeof q.focus === "function") q.focus(); } catch (e) { /* 忽略 */ }

    // 文件列表可能还在异步加载：到了重画一遍
    if (!allFiles.length) {
      itpLoraFiles().then((files) => {
        if (!allFiles.length) allFiles = files.slice();
        if (replacePopEl === pop) renderReplaceList();
      });
    }
  }

  /** 只画界面（不写任何数据） */
  function render() {
    closeMenus();          // 重画时旧菜单/替换框对应的行号已失效，直接关掉
    const onCnt = rows.filter((x) => x.on).length;
    counter.textContent = rows.length + " 个 · " + onCnt + " 启用" + (hint ? "  ·  " + hint : "");
    // 重建行会清空 rowsBox → scrollTop 被浏览器重置为 0（点强度/开关时整列往上滑）
    // 先记住滚动位置，画完再还原
    const keepScroll = rowsBox.scrollTop || 0;
    rowsBox.innerHTML = "";
    if (!rows.length) {
      rowsBox.scrollTop = 0;
      rowsBox.appendChild(itpDiv(
        "font-size:11px;opacity:.45;text-align:center;padding:7px 0;",
        "还没有 LoRA：下面下拉选一个，或点「批量」一次加一堆"
      ));
      return;
    }

    rows.forEach((it, i) => {
      const row = itpDiv(
        "display:flex;align-items:center;gap:3px;height:" + (ITP_MLORA_ROW_H - 4) + "px;" +
        "padding:0 3px;border-radius:5px;box-sizing:border-box;" +
        "background:" + (it.on ? "rgba(128,128,128,.10)" : "rgba(0,0,0,.14)") + ";" +
        "border:1px solid rgba(128,128,128," + (it.on ? ".22" : ".10") + ");"
      );
      row.dataset.k = String(i);

      /* --- ⋮ 拖拽手柄：按住上下拖 = 改顺序 --- */
      const handle = itpDiv(
        "flex:none;width:12px;height:100%;display:flex;align-items:center;" +
        "justify-content:center;cursor:grab;font-size:13px;line-height:1;" +
        "opacity:" + (it.on ? ".55" : ".3") + ";user-select:none;touch-action:none;",
        "⋮"
      );
      handle.title = "按住这里上下拖动 = 调整顺序（同时就是 LoRA 加载顺序）";
      handle.addEventListener("pointerdown", (ev) => {
        if (rows.length < 2) return;
        ev.preventDefault();
        ev.stopPropagation();

        const el = row;
        el.style.background = "rgba(124,156,255,.20)";
        el.style.boxShadow = "0 0 0 1px rgba(124,156,255,.85)";
        handle.style.cursor = "grabbing";
        dragging = true;

        function onMove(e2) {
          e2.preventDefault();
          const kids = Array.from(rowsBox.children);
          const cur = kids.indexOf(el);
          if (cur < 0) return;

          // 长清单：指针贴近上下边自动滚一点，不然拖不到看不见的行
          const boxR = rowsBox.getBoundingClientRect();
          if (e2.clientY < boxR.top + 14) rowsBox.scrollTop -= 8;
          else if (e2.clientY > boxR.bottom - 14) rowsBox.scrollTop += 8;

          const r = el.getBoundingClientRect();
          if (e2.clientY < r.top && cur > 0) {
            rowsBox.insertBefore(el, kids[cur - 1]);            // 往上挪一格
          } else if (e2.clientY > r.bottom && cur < kids.length - 1) {
            rowsBox.insertBefore(el, kids[cur + 2] || null);    // 往下挪一格（后面没东西就追加）
          }
        }

        function onUp() {
          document.removeEventListener("pointermove", onMove);
          document.removeEventListener("pointerup", onUp);

          // 按 DOM 现在的顺序重排数组（data-k 是拖动前的身份标记）
          const order = Array.from(rowsBox.children)
            .map((c) => Number(c.dataset.k))
            .filter((n) => !isNaN(n));
          const byOld = new Map(rows.map((x, idx) => [idx, x]));
          const next = order.map((k) => byOld.get(k)).filter(Boolean);
          if (next.length === rows.length && next.some((x, idx) => x !== rows[idx])) {
            rows = next;
            console.log("[GULU工具箱] LoRA 顺序：" +
              rows.map((x) => x.lora.split(/[\\/]/).pop()).join(" → "));
          }
          dragging = false;
          applyChange();
        }

        document.addEventListener("pointermove", onMove, { passive: false });
        document.addEventListener("pointerup", onUp);
      });

      /* --- 开关 --- */
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = it.on;
      cb.title = "关掉 = 这次不加载这一行";
      cb.style.cssText = "flex:none;margin:0;cursor:pointer;accent-color:#7c9cff;";
      cb.addEventListener("change", () => { it.on = cb.checked; applyChange(); });

      /* --- 文件名 --- */
      const nm = itpDiv(
        "flex:1;min-width:0;font-size:11px;white-space:nowrap;overflow:hidden;" +
        "text-overflow:ellipsis;opacity:" + (it.on ? "1" : ".42") + ";",
        it.lora.split(/[\\/]/).pop()
      );
      nm.title = it.lora + "\n双击 = 快速开关";
      nm.addEventListener("dblclick", () => { it.on = !it.on; applyChange(); });

      /* --- ⓘ 信息 --- */
      const info = itpBtn("i", "width:16px;min-width:16px;padding:0;font-style:italic;opacity:.6;");
      info.title = "看路径 / 底模 / 训练标签（触发词参考）";
      info.addEventListener("click", (e2) => { e2.stopPropagation(); itpMloraInfo(info, it.lora); });

      /* --- 强度 --- */
      const dec = itpBtn("◀", "width:17px;min-width:17px;padding:0;");
      const inc = itpBtn("▶", "width:17px;min-width:17px;padding:0;");
      dec.title = "减 0.05";
      inc.title = "加 0.05";
      const val = document.createElement("input");
      val.type = "text";
      val.value = it.strength.toFixed(2);
      val.title = "可以直接改数字（回车生效），范围 -10 ~ 10";
      val.style.cssText =
        "flex:none;width:38px;height:19px;text-align:center;font-size:11px;" +
        "border-radius:4px;padding:0;border:1px solid rgba(128,128,128,.3);" +
        "background:rgba(0,0,0,.22);color:inherit;outline:none;font-family:inherit;" +
        "opacity:" + (it.on ? ".92" : ".45") + ";";
      function applyVal() {
        const v = parseFloat(val.value);
        it.strength = isNaN(v) ? 1.0 : Math.max(-10, Math.min(10, Math.round(v * 100) / 100));
        applyChange();
      }
      val.addEventListener("change", applyVal);
      val.addEventListener("keydown", (e2) => {
        e2.stopPropagation();            // 别让 ComfyUI 把键盘当快捷键
        if (e2.key === "Enter") val.blur();
      });
      dec.addEventListener("click", () => {
        it.strength = Math.max(-10, Math.round((it.strength - 0.05) * 100) / 100);
        applyChange();
      });
      inc.addEventListener("click", () => {
        it.strength = Math.min(10, Math.round((it.strength + 0.05) * 100) / 100);
        applyChange();
      });

      /* --- 删除 --- */
      const del = itpBtn("×", "width:17px;min-width:17px;padding:0;opacity:.65;");
      del.title = "从清单里删掉这一行";
      del.addEventListener("click", () => { rows.splice(i, 1); applyChange(); });

      /* --- 右键菜单：置顶 / 置底 / 替换 --- */
      row.addEventListener("contextmenu", (ev) => {
        if (ev && ev.preventDefault) ev.preventDefault();
        if (ev && ev.stopPropagation) ev.stopPropagation();
        openRowMenu(ev, i);
      });

      row.appendChild(handle);
      row.appendChild(cb);
      row.appendChild(nm);
      row.appendChild(info);
      row.appendChild(dec);
      row.appendChild(val);
      row.appendChild(inc);
      row.appendChild(del);
      rowsBox.appendChild(row);
    });
    rowsBox.scrollTop = keepScroll;        // 画完还原滚动位置（点 ◀/▶ 不再往上滑）

    // 注意：这个 render 绝不写 widget —— 只负责画，数据改动只由用户操作触发
  }

  /* ---------------- 批量区渲染 ---------------- */
  function updateBulkFoot(matchedCount, shownCount) {
    const n = bulkSel.size;
    addSelBtn.textContent = n ? `添加选中 ${n} 个` : "添加选中";
    addSelBtn.style.opacity = n ? "1" : ".45";
    const parts = [];
    if (typeof matchedCount === "number") parts.push(`匹配 ${matchedCount}`);
    if (typeof shownCount === "number" && matchedCount > shownCount) {
      parts.push(`只显示前 ${shownCount}，缩小搜索范围`);
    }
    bHint.textContent = parts.join(" · ");
  }

  function renderBulk() {
    const q = bulkQuery.trim().toLowerCase();
    const matched = q ? allFiles.filter((f) => f.toLowerCase().indexOf(q) >= 0) : allFiles;
    const shown = matched.slice(0, 150);

    bList.innerHTML = "";
    if (!shown.length) {
      bList.appendChild(itpDiv(
        "font-size:11px;opacity:.45;text-align:center;padding:8px 0;", "没有匹配的 LoRA"
      ));
    }
    for (const f of shown) {
      const row = itpDiv("display:flex;align-items:center;gap:4px;height:19px;padding:0 2px;");
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = bulkSel.has(f);
      cb.style.cssText = "flex:none;margin:0;cursor:pointer;accent-color:#7c9cff;";
      cb.addEventListener("change", () => {
        if (cb.checked) bulkSel.add(f); else bulkSel.delete(f);
        updateBulkFoot(matched.length);
      });
      const nm = itpDiv(
        "flex:1;min-width:0;font-size:10px;white-space:nowrap;overflow:hidden;" +
        "text-overflow:ellipsis;opacity:.85;", f.split(/[\\/]/).pop()
      );
      nm.title = f;
      row.appendChild(cb);
      row.appendChild(nm);
      bList.appendChild(row);
    }
    updateBulkFoot(matched.length, shown.length);
  }

  function toggleBulk(open) {
    const cur = (node.size && node.size[1]) || 0;
    bulkOpen = open;
    bulkBox.style.display = bulkOpen ? "flex" : "none";
    bulkBtn.style.background = bulkOpen ? "rgba(124,156,255,.28)" : "rgba(255,255,255,.06)";
    if (bulkOpen) renderBulk();
    itpDirty(node);
    // 官方最小高度随批量区 ±132：先 arrange 发布新 sizing，再把节点同步 ±132（保持列表可见行数）
    publishSizing();
    const need = nodeNeedH();
    if (need && node.size) {
      const want = bulkOpen ? Math.max(need, cur + ITP_MLORA_BULK_H)
                            : Math.max(need, cur - ITP_MLORA_BULK_H);
      setNodeH(Math.round(want));
    }
    lastNeed = need;
  }

  bulkBtn.addEventListener("click", () => toggleBulk(!bulkOpen));
  qInput.addEventListener("input", () => { bulkQuery = qInput.value; renderBulk(); });
  allMatchBtn.addEventListener("click", () => {
    const q = bulkQuery.trim().toLowerCase();
    const matched = q ? allFiles.filter((f) => f.toLowerCase().indexOf(q) >= 0) : allFiles;
    for (const f of matched) bulkSel.add(f);
    renderBulk();
  });
  addSelBtn.addEventListener("click", () => {
    if (!bulkSel.size) return;
    let added = 0;
    bulkSel.forEach((f) => {
      if (!rows.some((x) => x.lora === f)) { rows.push({ lora: f, on: true, strength: 1.0 }); added++; }
    });
    bulkSel.clear();
    bulkQuery = "";
    qInput.value = "";
    toggleBulk(false);
    applyChange();
    console.log(`[GULU工具箱] 批量添加了 ${added} 个 LoRA`);
  });

  allOn.addEventListener("click", () => { rows.forEach((x) => { x.on = true; }); applyChange(); });
  allOff.addEventListener("click", () => { rows.forEach((x) => { x.on = false; }); applyChange(); });

  addBtn.addEventListener("click", () => {
    const v = sel.value;
    if (!v) return;
    if (!rows.some((x) => x.lora === v)) rows.push({ lora: v, on: true, strength: 1.0 });
    else console.log("[GULU工具箱] 清单里已经有这个 LoRA 了：" + v);
    sel.value = "";
    applyChange();
    rowsBox.scrollTop = rowsBox.scrollHeight;
  });

  itpLoraFiles().then((files) => {
    allFiles = files.slice();
    sel.innerHTML = "";
    const ph = document.createElement("option");
    ph.value = "";
    ph.textContent = "选择要添加的 LoRA（" + files.length + " 个）";
    sel.appendChild(ph);
    for (const f of files) {
      const o = document.createElement("option");
      o.value = f;
      o.textContent = f;
      sel.appendChild(o);
    }
    render();
  });

  /* ---------------- 与 widget 同步（读工作流 / 外部改动） ---------------- */

  /** 值被外部改了（读工作流、撤销…）→ 重新读回来画一遍；force = 不比较直接读 */
  function syncFromWidget(force) {
    if (!listW || dragging) return;
    const raw = String(listW.value || "");
    if (!force && raw === lastSeen) return;
    lastSeen = raw;
    rows = itpMloraLoad(listW).rows;
    hint = "";
    render();
    itpFit(node, 380);
    syncMinHeight();
  }

  node.__guluMLoraEditor = { reload: function () { syncFromWidget(true); } };

  // 前端会把 widgets_values 在 onConfigure 之后的下一拍才写进 widget，
  // 顺序不可靠 → 再轻量盯一下（700ms 一次字符串比较，开销可忽略）
  const watcher = setInterval(() => syncFromWidget(false), 700);
  const prevRemoved = node.onRemoved;
  node.onRemoved = function () {
    clearInterval(watcher);
    closeMenus();
    return prevRemoved ? prevRemoved.apply(this, arguments) : undefined;
  };

  setTimeout(() => {
    // 这期间 widget 可能被「读工作流」写进了真值 → 以真值为准，绝不能拿记忆值盖掉
    if (listW && String(listW.value || "") !== atBuild) {
      syncFromWidget(true);          // 工作流里的 size 由官方布局恢复，这里只补不低于最小高度
    } else {
      render();
      if (restored) persist();   // 记忆里带回来的清单要写进 widget，才会跟着工作流存下来
      applyInitialHeight();      // 新建节点：默认显示 min(条数, 16) 行
      lastNeed = nodeNeedH();
    }
    itpFit(node, 380);
    itpDirty(node);
  }, 0);
}

/* ---------------- ⓘ 弹层：LoRA 元数据 ---------------- */

function itpMloraInfo(anchor, name) {
  const old = document.getElementById("gulu-mlora-info");
  if (old) old.remove();

  const pop = document.createElement("div");
  pop.id = "gulu-mlora-info";
  pop.style.cssText =
    "position:fixed;z-index:99999;width:340px;max-height:62vh;overflow:auto;" +
    "padding:9px 11px 10px;border-radius:8px;box-sizing:border-box;" +
    "background:rgba(30,30,36,.98);border:1px solid rgba(150,150,175,.45);" +
    "box-shadow:0 10px 30px rgba(0,0,0,.6);color:#e9e9f0;" +
    "font-size:11px;line-height:1.5;" +
    "font-family:system-ui,'Segoe UI','Microsoft YaHei',sans-serif;";
  pop.textContent = "读取中…";
  document.body.appendChild(pop);

  function place() {
    const r = anchor.getBoundingClientRect();
    let left = r.left - 348;
    if (left < 8) left = Math.min(window.innerWidth - 348, r.right + 8);
    let top = r.bottom + 4;
    if (top + pop.offsetHeight > window.innerHeight - 8) {
      top = Math.max(8, window.innerHeight - pop.offsetHeight - 8);
    }
    pop.style.left = Math.max(8, left) + "px";
    pop.style.top = Math.max(8, top) + "px";
  }
  place();

  function line(k, v, mono) {
    if (v === "" || v === null || v === undefined) return;
    const row = document.createElement("div");
    row.style.cssText = "display:flex;gap:6px;align-items:flex-start;margin-top:3px;";
    const kk = document.createElement("div");
    kk.style.cssText = "flex:none;width:58px;opacity:.55;";
    kk.textContent = k;
    const vv = document.createElement("div");
    vv.style.cssText = "flex:1;min-width:0;word-break:break-all;user-select:text;cursor:text;" +
      (mono ? "font-family:Consolas,'Courier New',monospace;font-size:10px;" : "");
    vv.textContent = String(v);
    row.appendChild(kk);
    row.appendChild(vv);
    pop.appendChild(row);
  }

  fetch("/gulu/lora_info?name=" + encodeURIComponent(name))
    .then((r) => r.json())
    .then((info) => {
      pop.innerHTML = "";
      const title = document.createElement("div");
      title.style.cssText = "font-size:12px;font-weight:600;word-break:break-all;";
      title.textContent = (info.name || name).split(/[\\/]/).pop();
      pop.appendChild(title);

      if (!info.ok) {
        line("问题", info.error || "读不到这个 LoRA");
        place();
        return;
      }
      line("清单名", info.name, true);
      line("路径", info.path, true);
      line("大小", (info.size_mb != null ? info.size_mb + " MB" : "")
        + (info.mtime ? "   ·   " + info.mtime : ""));
      const m = info.meta || {};
      line("底模", m["底模"]);
      const dim = [m["网络维度"] ? "dim " + m["网络维度"] : "",
        m["网络alpha"] ? "alpha " + m["网络alpha"] : ""].filter(Boolean).join("  ");
      line("网络", dim);
      line("轮数", m["训练轮数"]);
      line("触发词", m["触发词"]);
      const tags = Array.isArray(m["标签"]) ? m["标签"] : [];
      if (tags.length) {
        line("高频标签", tags.map((t) => `${t.tag}(${t.n})`).join("、"));
      }
      place();
    })
    .catch((e) => {
      pop.innerHTML = "";
      line("读取失败", String(e));
      place();
    });

  const close = (ev) => {
    if (ev.type === "keydown") {
      if (ev.key !== "Escape") return;
    } else if (pop.contains(ev.target)) {
      return;
    }
    document.removeEventListener("pointerdown", close, true);
    document.removeEventListener("keydown", close, true);
    pop.remove();
  };
  setTimeout(() => {
    document.addEventListener("pointerdown", close, true);
    document.addEventListener("keydown", close, true);
  }, 0);
}

/* ==================================================================
 * 注册
 * ================================================================== */

if (ITP_APP && typeof ITP_APP.registerExtension === "function") {
  ITP_APP.registerExtension({
    name: "GULUToolbox.WidgetVisibility",

    // 手动擦除：出口节点在后端阻塞时会推这个事件过来，前端接手弹画笔界面
    setup() {
      try {
        ITP_APP.api.addEventListener("gulu-edit-mask", (ev) => {
          const d = (ev && ev.detail) || {};
          const id = String(d.node || "");
          const g = ITP_APP.graph || (ITP_APP.canvas && ITP_APP.canvas.graph);
          const node = g && g.getNodeById ? g.getNodeById(id) : null;
          if (!node) {
            console.warn("[GULU局部重绘] 收到手动擦除任务，但找不到节点：" + id);
            return;
          }
          node.__guluMaskJob = d;
          node.__guluCompText = "⏸ 等待手动擦除…";
          itpDirty(node);
          itpOpenMaskEditor(node, d);
        });
      } catch (e) {
        console.warn("[GULU局部重绘] 手动擦除事件监听未装上：", e);
      }

      // 方向键微调 offset：只认「选中的唯一出口节点」，避免抢别处的按键
      try {
        document.addEventListener("keydown", (ev) => {
          if (ev.defaultPrevented) return;
          const tag = (ev.target && ev.target.tagName || "").toUpperCase();
          if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" ||
              (ev.target && ev.target.isContentEditable)) return;
          if (ev.ctrlKey || ev.metaKey || ev.altKey) return;

          const map = {
            ArrowLeft: ["offset_x", -1], ArrowRight: ["offset_x", 1],
            ArrowUp: ["offset_y", -1], ArrowDown: ["offset_y", 1],
          };
          const hit = map[ev.key];
          if (!hit) return;

          const c = ITP_APP.canvas;
          const sel = c && c.selected_nodes;
          if (!sel) return;
          const nodes = Object.values(sel).filter((n) => n && n.__guluCompUI);
          if (nodes.length !== 1) return;

          const node = nodes[0];
          const step = ev.shiftKey ? 10 : 1;
          if (!itpNudgeOffset(node, hit[0], hit[1] * step)) return;

          ev.preventDefault();
          ev.stopPropagation();
        }, true);
      } catch (e) {
        console.warn("[GULU局部重绘] 方向键微调未装上：", e);
      }
    },

    beforeRegisterNodeDef(nodeType, nodeData) {
      const conf = nodeData ? ITP_NODES[nodeData.name] : null;
      if (!conf) return;
      const rules = conf.rules;
      const hidden = conf.hide || [];

      // ---------------- 创建时：装显隐联动
      const prevCreated = nodeType.prototype.onNodeCreated;
      nodeType.prototype.onNodeCreated = function () {
        const r = prevCreated ? prevCreated.apply(this, arguments) : undefined;
        const node = this;
        try {
          const find = (name) =>
            node.widgets && node.widgets.find((w) => w.name === name);

          // 节点下方的小面板（按边压缩：显示计算后的宽高）
          if (conf.panel === "size") itpBuildSizePanel(node);
          if (conf.panel === "loader") itpBuildLoaderPanel(node);
          if (conf.panel === "prompt") itpBuildPromptPanel(node);
          if (conf.panel === "prefix") itpBuildPrefixEditor(node);
          if (conf.panel === "mlora") itpBuildMultiLora(node);
          if (conf.panel === "edit") { itpBuildEditPanel(node); itpWireEditPreview(node); }
          if (conf.panel === "editcomp") itpBuildEditCompPanel(node);
          if (conf.panel === "lora") { itpBuildLoraEditor(node); itpBuildLoraPanel(node); }
          if (conf.loop) { itpWrapQueue(itpApp()); itpHookLoopEvents(itpApp()); }

          // 「选择文件上传」按钮（放在所有控件之后）
          if (conf.pick) itpAddPicker(node, conf.pick);
          if (conf.defaults) itpFillDefaults(node, conf.defaults);

          // 内部参数：直接不显示
          for (const name of hidden) itpShow(find(name), false);

          for (const ctrlName of Object.keys(rules)) {
            const ctrl = find(ctrlName);
            if (!ctrl || ctrl.__itpHooked) continue;
            ctrl.__itpHooked = true;
            const prev = ctrl.callback;
            ctrl.callback = function () {
              const out = prev ? prev.apply(this, arguments) : undefined;
              itpRefresh(node, rules);
              itpFit(node);
              itpDirty(node);
              return out;
            };
          }

          itpRefresh(node, rules);
          setTimeout(() => { itpRefresh(node, rules); itpFit(node); itpDirty(node); }, 0);
        } catch (e) {
          console.warn("[GULU工具箱] 界面初始化失败（节点功能不受影响）：", e);
        }
        return r;
      };

      // ---------------- 执行完成：把计算出的宽高写进面板
      if (conf.panel) {
        const prevExec = nodeType.prototype.onExecuted;
        nodeType.prototype.onExecuted = function (message) {
          const r = prevExec ? prevExec.apply(this, arguments) : undefined;
          try {
            if (conf.panel === "size") itpUpdateSizePanel(this, message);
            if (conf.panel === "loader") itpUpdateLoaderPanel(this, message);
            if (conf.panel === "prompt") itpUpdatePromptPanel(this, message);
            if (conf.panel === "prefix") itpUpdatePrefixPanel(this, message);
            if (conf.panel === "edit") itpUpdateEditPanel(this, message);
            if (conf.panel === "editcomp") itpUpdateEditCompPanel(this, message);
            if (conf.panel === "lora") itpUpdateLoraPanel(this, message);
          } catch (e) {
            console.warn("[GULU工具箱] 尺寸面板更新失败：", e);
          }
          return r;
        };
      }

      // ---------------- 从工作流载入：按保存的参数恢复显隐
      const prevCfg = nodeType.prototype.onConfigure;
      nodeType.prototype.onConfigure = function () {
        const r = prevCfg ? prevCfg.apply(this, arguments) : undefined;
        const node = this;
        setTimeout(() => {
          try {
            const find = (n) => node.widgets && node.widgets.find((w) => w.name === n);
            if (conf.defaults) itpFillDefaults(node, conf.defaults);
            for (const name of hidden) itpShow(find(name), false);
            if (conf.panel === "prefix" && node.__guluPrefixEditor) {
              node.__guluPrefixEditor.reload();
            }
            if (conf.panel === "lora" && node.__guluLoraEditor && node.__guluLoraEditor.reload) {
              node.__guluLoraEditor.reload();
            }
            if (conf.panel === "mlora" && node.__guluMLoraEditor) {
              node.__guluMLoraEditor.reload();
            }
            if (conf.panel === "edit") {
              // 载入工作流时路径已有值 -> 静默拉一次预览，不必等运行
              itpLoadEditPreview(node, true);
            }
            if (conf.panel === "editcomp") {
              // 载入工作流拿不到上次执行事件 -> 从本地/服务端记忆恢复合成图
              if (!node.__guluCompUI) itpBuildEditCompPanel(node);
              itpCompRestore(node);
            }
            itpRefresh(node, rules);
            itpFit(node);
            itpDirty(node);
          } catch (e) { /* 忽略 */ }
        }, 0);
        return r;
      };
    },
  });
} else {
  console.warn("[GULU工具箱] 未取得 ComfyUI 前端 app，跳过界面联动（节点功能不受影响）");
}
