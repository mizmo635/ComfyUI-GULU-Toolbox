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

function itpFit(node, minW) {
  try {
    const cs = node.computeSize();
    const w = Math.max(minW || ITP_MIN_W, node.size[0] || 0);
    node.setSize([w, Math.max(120, cs[1])]);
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
 * 列表拉伸条（多 LoRA / 前置词段 / LoRA 轮转 三个面板共用）
 * ------------------------------------------------------------------
 * 为什么需要：这些面板的高度原先写死（最多 N 行），widget.computeSize
 * 每次返回固定值、itpFit 又把节点尺寸顶回这个值 —— 节点右下角拖不动，
 * 列表里再多内容也只能在固定几行里滚。
 *
 * 做法：列表下方加一条 ns-resize 拉伸条，按住上下拖 = 改「可见行数」，
 * 同步改列表 maxHeight + widget.computeSize + 节点尺寸。行数写进
 * localStorage，下次开节点 / 重启 ComfyUI 还在，不用每次重拉。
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
 * 给滚动列表装一条拉伸条。
 * ctx = {
 *   node, widget, rowsBox, host, before(可选), key,
 *   rowH, defRows, minRows, maxRows, minW,
 *   totalH(viewRows) -> 面板总像素高,
 *   fit() -> 重排节点尺寸
 * }
 */
function itpAddListResize(ctx) {
  let view = itpLoadViewRows(ctx.key, ctx.defRows);
  const clamp = (n) => Math.max(ctx.minRows || 2, Math.min(ctx.maxRows, Math.round(n)));

  function sync(save) {
    view = clamp(view);
    ctx.rowsBox.style.maxHeight = (view * ctx.rowH) + "px";
    ctx.widget.computeSize = function (width) {
      return [Math.max(ctx.minW || ITP_MIN_W, width || ctx.minW || ITP_MIN_W), ctx.totalH(view)];
    };
    if (save) itpSaveViewRows(ctx.key, view);
    ctx.fit();
    itpDirty(ctx.node);
  }
  sync(false);

  const bar = itpDiv(
    "flex:none;height:12px;display:flex;align-items:center;justify-content:center;" +
    "cursor:ns-resize;user-select:none;touch-action:none;color:inherit;" +
    "font-size:11px;line-height:1;letter-spacing:3px;opacity:.45;",
    "···"
  );
  bar.title = "按住上下拖动 = 改变列表可见高度（会记住，不用每次重拉）";
  bar.addEventListener("pointerdown", (ev) => {
    ev.preventDefault();
    ev.stopPropagation();          // 别让 ComfyUI 把这当成拖动整个节点
    const startY = ev.clientY;
    const startView = view;
    bar.style.opacity = "1";
    bar.style.background = "rgba(124,156,255,.18)";
    bar.style.borderRadius = "4px";

    function move(e) {
      e.preventDefault();
      const next = clamp(startView + Math.round((e.clientY - startY) / ctx.rowH));
      if (next !== view) { view = next; sync(false); }
    }
    function up() {
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", up);
      bar.style.opacity = "";
      bar.style.background = "";
      bar.style.borderRadius = "";
      itpSaveViewRows(ctx.key, view);
    }
    document.addEventListener("pointermove", move, { passive: false });
    document.addEventListener("pointerup", up);
  });

  if (ctx.before && ctx.host.insertBefore) ctx.host.insertBefore(bar, ctx.before);
  else ctx.host.appendChild(bar);

  return { get view() { return view; } };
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
    `position:relative;width:100%;height:${ITP_LOADER_PREVIEW_H}px;border-radius:8px;` +
    "background:rgba(0,0,0,.22);border:1px solid rgba(128,128,128,.28);" +
    "overflow:hidden;display:flex;align-items:center;justify-content:center;cursor:zoom-in;"
  );
  const img = document.createElement("img");
  img.style.cssText = "max-width:100%;max-height:100%;display:block;";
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
 * ================================================================== */

const ITP_LORA_ROW_H = 27;
const ITP_LORA_MAX_ROWS = 7;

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

function itpLoraPanelHeight(count, bulkOpen, viewRows) {
  const rows = Math.min(Math.max(count, 1), viewRows || ITP_LORA_MAX_ROWS);
  let h = 36 + rows * ITP_LORA_ROW_H + (count ? 0 : 22) + 10;
  if (bulkOpen) h += 196;   // 搜索框 + 复选列表 + 按钮行
  return h;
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
        on: x.on !== false,
        strength: typeof x.strength === "number" ? x.strength : 1.0,
      }));
    }
  } catch (e) { items = []; }

  const wrap = itpDiv(
    "display:flex;flex-direction:column;gap:5px;padding:2px 6px 8px;" +
    "box-sizing:border-box;color:inherit;" +
    "font-family:system-ui,'Segoe UI','Microsoft YaHei',sans-serif;"
  );

  const head = itpDiv("display:flex;gap:4px;align-items:center;");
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

  /* ---------------- 批量添加区 ---------------- */
  let bulkOpen = false;
  const bulkSel = new Set();
  let bulkQuery = "";
  let allFiles = [];

  const bulkBox = itpDiv(
    "display:none;flex-direction:column;gap:4px;padding:5px;border-radius:6px;" +
    "background:rgba(0,0,0,.18);border:1px solid rgba(128,128,128,.22);"
  );
  const qInput = document.createElement("input");
  qInput.type = "text";
  qInput.placeholder = "搜索：输入路径关键词过滤（如 Krea2_自建人物）";
  qInput.style.cssText =
    "width:100%;box-sizing:border-box;height:23px;border-radius:5px;padding:0 6px;" +
    "border:1px solid rgba(128,128,128,.35);background:rgba(0,0,0,.28);" +
    "color:inherit;font-size:11px;outline:none;";
  const bList = itpDiv(
    "display:flex;flex-direction:column;gap:1px;overflow-y:auto;overflow-x:hidden;" +
    "max-height:120px;padding:2px;border-radius:5px;background:rgba(0,0,0,.16);"
  );
  const bFoot = itpDiv("display:flex;gap:4px;align-items:center;");
  const addSelBtn = itpBtn("添加选中", "height:22px;padding:0 6px;font-size:11px;");
  const allMatchBtn = itpBtn("全选匹配", "height:22px;padding:0 6px;font-size:11px;");
  const bHint = itpDiv("flex:1;min-width:0;font-size:10px;opacity:.5;text-align:right;", "");
  bFoot.appendChild(addSelBtn);
  bFoot.appendChild(allMatchBtn);
  bFoot.appendChild(bHint);
  bulkBox.appendChild(qInput);
  bulkBox.appendChild(bList);
  bulkBox.appendChild(bFoot);

  const rowsBox = itpDiv(
    "display:flex;flex-direction:column;gap:3px;overflow-y:auto;overflow-x:hidden;" +
    "max-height:" + (ITP_LORA_ROW_H * ITP_LORA_MAX_ROWS) + "px;"
  );

  wrap.appendChild(head);
  wrap.appendChild(bulkBox);
  wrap.appendChild(rowsBox);

  const widget = node.addDOMWidget("LoRA面板", "gulu_lora_editor", wrap, {
    serialize: false,
    hideOnZoom: false,
  });
  // 拉伸条放在列表后面；wrap 里 head/bulkBox/rowsBox 已 append，拉伸条会接在 rowsBox 之后
  itpAddListResize({
    node, widget, rowsBox, host: wrap,
    key: "lora", rowH: ITP_LORA_ROW_H,
    defRows: ITP_LORA_MAX_ROWS, minRows: 2, maxRows: 30, minW: 300,
    totalH: (v) => itpLoraPanelHeight(items.length, bulkOpen, v),
    fit: () => itpFit(node),
  });

  /* 只有用户改了清单才写 widget；render 只负责画（否则首次渲染会盖掉读回来的值） */
  let lastSeen = listW ? String(listW.value || "") : "";

  function persist() {
    if (listW) {
      const raw = JSON.stringify(items);
      listW.value = raw;
      lastSeen = raw;
    }
    itpFit(node);
    itpDirty(node);
  }

  function applyChange() {
    render();
    persist();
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
    bulkOpen = open;
    bulkBox.style.display = bulkOpen ? "flex" : "none";
    bulkBtn.style.background = bulkOpen ? "rgba(124,156,255,.28)" : "rgba(255,255,255,.06)";
    if (bulkOpen) renderBulk();
    itpFit(node);
    itpDirty(node);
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
    rowsBox.innerHTML = "";
    if (!items.length) {
      rowsBox.appendChild(itpDiv(
        "font-size:11px;opacity:.45;text-align:center;padding:6px 0;",
        "还没有 LoRA，用上面的下拉添加"
      ));
      return;
    }

    items.forEach((it, i) => {
      const row = itpDiv(
        "display:flex;align-items:center;gap:4px;height:" + (ITP_LORA_ROW_H - 5) + "px;"
      );

      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = it.on;
      cb.style.cssText = "flex:none;margin:0;cursor:pointer;accent-color:#7c9cff;";
      cb.addEventListener("change", () => { it.on = cb.checked; applyChange(); });

      const base = it.lora.split(/[\\/]/).pop();
      const nm = itpDiv(
        "flex:1;min-width:0;font-size:11px;white-space:nowrap;overflow:hidden;" +
        "text-overflow:ellipsis;opacity:" + (it.on ? "1" : ".42") + ";",
        base
      );
      nm.title = it.lora;

      const dec = itpBtn("◀", "width:18px;min-width:18px;padding:0;");
      const val = itpDiv(
        "flex:none;width:36px;text-align:center;font-size:11px;opacity:" + (it.on ? ".85" : ".42") + ";",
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
  });

  /** 值被外部改了（读工作流、撤销…）→ 重新读回来画一遍 */
  function syncFromWidget(force) {
    if (!listW) return;
    const raw = String(listW.value || "");
    if (!force && raw === lastSeen) return;
    lastSeen = raw;
    try {
      const parsed = JSON.parse(raw || "[]");
      if (Array.isArray(parsed)) {
        items = parsed.filter((x) => x && x.lora).map((x) => ({
          lora: String(x.lora),
          on: x.on !== false,
          strength: typeof x.strength === "number" ? x.strength : 1.0,
        }));
      }
    } catch (e) { /* 保持原样 */ }
    render();
    itpFit(node);
  }

  node.__guluLoraEditor = { reload: function () { syncFromWidget(true); }, items, render };

  const watcher = setInterval(() => syncFromWidget(false), 700);
  const prevRemoved = node.onRemoved;
  node.onRemoved = function () {
    clearInterval(watcher);
    return prevRemoved ? prevRemoved.apply(this, arguments) : undefined;
  };

  setTimeout(() => { render(); itpFit(node); itpDirty(node); }, 0);
}

/* ==================================================================
 * LoRA 轮转面板（显示第几个 / 当前 LoRA / 强度）
 * ================================================================== */

const ITP_LORA_PANEL_H = 62;

function itpBuildLoraPanel(node) {
  const wrap = itpDiv(
    "display:flex;flex-direction:column;justify-content:center;gap:2px;" +
    "padding:6px 8px 8px;box-sizing:border-box;color:inherit;" +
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

  const widget = node.addDOMWidget("轮转进度", "gulu_lora_panel", wrap, {
    serialize: false,
    hideOnZoom: false,
  });
  widget.computeSize = function (width) {
    return [Math.max(140, width || 240), ITP_LORA_PANEL_H];
  };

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
 * 前置提示词编辑器（前置提示词拼接节点专用）
 * ------------------------------------------------------------------
 * 一段 = 开关 + 备注 + 内容。备注只给自己看，不进输出。
 * 数据存进隐藏的「词段清单」widget（JSON），随工作流一起保存。
 * 上方编辑、下方结果预览 —— 打开的词段按顺序拼，输入提示词接在后面。
 * ================================================================== */

const ITP_PREFIX_ROW_H = 84;      // 每段占多少高度（备注行 + 内容行）
const ITP_PREFIX_VISIBLE = 5;     // 面板最多显示几段，多的滚动
const ITP_PREFIX_STORE = "gulu.prefix.last.v1";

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

function itpPrefixPanelHeight(count, viewRows) {
  const rows = Math.min(Math.max(count, 1), viewRows || ITP_PREFIX_VISIBLE);
  return 30 + rows * ITP_PREFIX_ROW_H + 30 + 74 + 12;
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

  const wrap = itpDiv(
    "display:flex;flex-direction:column;gap:5px;padding:2px 6px 8px;" +
    "box-sizing:border-box;color:inherit;" +
    "font-family:system-ui,'Segoe UI','Microsoft YaHei',sans-serif;"
  );

  const head = itpDiv("display:flex;gap:4px;align-items:center;");
  const title = itpDiv(
    "flex:1;min-width:0;font-size:11px;opacity:.72;", "词段（上=备注 / 下=内容）"
  );
  const allOn = itpBtn("全开", "height:21px;padding:0 7px;font-size:10px;");
  const allOff = itpBtn("全关", "height:21px;padding:0 7px;font-size:10px;");
  head.appendChild(title);
  head.appendChild(allOn);
  head.appendChild(allOff);

  const rowsBox = itpDiv(
    "display:flex;flex-direction:column;gap:5px;overflow-y:auto;overflow-x:hidden;" +
    "max-height:" + (ITP_PREFIX_VISIBLE * ITP_PREFIX_ROW_H) + "px;padding-right:2px;"
  );

  const foot = itpDiv("display:flex;gap:4px;align-items:center;");
  const addBtn = itpBtn("+ 添加词段", "height:22px;padding:0 8px;font-size:11px;");
  const counter = itpDiv("flex:1;min-width:0;text-align:right;font-size:10px;opacity:.55;", "");
  foot.appendChild(addBtn);
  foot.appendChild(counter);

  const pvHead = itpDiv("font-size:10px;opacity:.55;padding-top:3px;", "拼接预览（启用的词段）：");
  const pv = itpDiv(
    "font-size:11px;line-height:1.4;opacity:.9;color:inherit;white-space:pre-wrap;" +
    "word-break:break-word;user-select:text;-webkit-user-select:text;cursor:text;" +
    "max-height:48px;overflow-y:auto;padding:4px 6px;border-radius:5px;" +
    "background:rgba(0,0,0,.18);border:1px solid rgba(128,128,128,.22);", ""
  );

  wrap.appendChild(head);
  wrap.appendChild(rowsBox);
  wrap.appendChild(foot);
  wrap.appendChild(pvHead);
  wrap.appendChild(pv);

  const widget = node.addDOMWidget("前置词段面板", "gulu_prefix_editor", wrap, {
    serialize: false,
    hideOnZoom: false,
  });
  itpAddListResize({
    node, widget, rowsBox, host: wrap, before: foot,
    key: "prefix", rowH: ITP_PREFIX_ROW_H,
    defRows: ITP_PREFIX_VISIBLE, minRows: 2, maxRows: 20, minW: 340,
    totalH: (v) => itpPrefixPanelHeight(items.length, v),
    fit: () => itpFit(node),
  });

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

  /** 用户改了词段：刷新界面 + 落盘 */
  function applyChange() {
    render();
    persist();
  }

  /** 只画界面（不写任何数据） */
  function render() {
    counter.textContent = items.length + " 段 / " + items.filter((x) => x.on).length + " 启用"
      + (hint ? "  ·  " + hint : "");
    preview();

    rowsBox.innerHTML = "";
    if (!items.length) {
      rowsBox.appendChild(itpDiv(
        "font-size:11px;opacity:.45;text-align:center;padding:8px 0;",
        "点下面「+ 添加词段」开始"
      ));
      return;
    }

    items.forEach((it, i) => {
      const row = itpDiv(
        "display:flex;flex-direction:column;gap:3px;padding:4px 5px 5px;border-radius:6px;" +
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
      syncFromWidget(true);
    } else {
      render();
      if (restored) persist();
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
  if (w && typeof value === "number" && isFinite(value)) w.value = value;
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
    const files = e && e.dataTransfer && e.dataTransfer.files;
    if (!files || !files.length) return false;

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

const ITP_MLORA_ROW_H = 26;
const ITP_MLORA_MAX_ROWS = 16;
const ITP_MLORA_STORE = "gulu.mlora.last.v1";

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

function itpMloraHeight(count, bulkOpen, viewRows) {
  const rows = Math.min(Math.max(count, 1), viewRows || ITP_MLORA_MAX_ROWS);
  let h = 26 + rows * ITP_MLORA_ROW_H + (count ? 0 : 24) + 28 + 14;
  if (bulkOpen) h += 200;
  return h;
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

  const wrap = itpDiv(
    "display:flex;flex-direction:column;gap:4px;padding:2px 6px 8px;" +
    "box-sizing:border-box;color:inherit;" +
    "font-family:system-ui,'Segoe UI','Microsoft YaHei',sans-serif;"
  );

  /* ---------------- 头部：全开 / 全关 / 计数 ---------------- */
  const head = itpDiv("display:flex;gap:4px;align-items:center;");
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
    "display:none;flex-direction:column;gap:4px;padding:5px;border-radius:6px;" +
    "background:rgba(0,0,0,.18);border:1px solid rgba(128,128,128,.22);"
  );
  const qInput = document.createElement("input");
  qInput.type = "text";
  qInput.placeholder = "搜索：输入路径关键词过滤（如 Krea2_自建人物）";
  qInput.style.cssText =
    "width:100%;box-sizing:border-box;height:23px;border-radius:5px;padding:0 6px;" +
    "border:1px solid rgba(128,128,128,.35);background:rgba(0,0,0,.28);" +
    "color:inherit;font-size:11px;outline:none;";
  const bList = itpDiv(
    "display:flex;flex-direction:column;gap:1px;overflow-y:auto;overflow-x:hidden;" +
    "max-height:120px;padding:2px;border-radius:5px;background:rgba(0,0,0,.16);"
  );
  const bFoot = itpDiv("display:flex;gap:4px;align-items:center;");
  const addSelBtn = itpBtn("添加选中", "height:22px;padding:0 6px;font-size:11px;");
  const allMatchBtn = itpBtn("全选匹配", "height:22px;padding:0 6px;font-size:11px;");
  const bHint = itpDiv("flex:1;min-width:0;font-size:10px;opacity:.5;text-align:right;", "");
  bFoot.appendChild(addSelBtn);
  bFoot.appendChild(allMatchBtn);
  bFoot.appendChild(bHint);
  bulkBox.appendChild(qInput);
  bulkBox.appendChild(bList);
  bulkBox.appendChild(bFoot);

  /* ---------------- 行列表 ---------------- */
  const rowsBox = itpDiv(
    "display:flex;flex-direction:column;gap:2px;overflow-y:auto;overflow-x:hidden;" +
    "max-height:" + (ITP_MLORA_ROW_H * ITP_MLORA_MAX_ROWS) + "px;"
  );

  /* ---------------- 底部：下拉 + 添加 ---------------- */
  const foot = itpDiv("display:flex;gap:4px;align-items:center;");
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

  const widget = node.addDOMWidget("多LoRA面板", "gulu_mlora_editor", wrap, {
    serialize: false,
    hideOnZoom: false,
  });
  // 高度与可见行数绑定：拉伸条改行数 → computeSize 跟着变 → 节点真的能长高
  const mloraResize = itpAddListResize({
    node, widget, rowsBox, host: wrap, before: foot,
    key: "mlora", rowH: ITP_MLORA_ROW_H,
    defRows: ITP_MLORA_MAX_ROWS, minRows: 3, maxRows: 40, minW: 380,
    totalH: (v) => itpMloraHeight(rows.length, bulkOpen, v),
    fit: () => itpFit(node, 380),
  });

  /* ---------------- 存取 ----------------
   * lastSeen = 上次从 widget 读到的原文，用来判断「值是不是被外部改了」
   * persist() 只在用户操作后调用；render() 绝不写数据
   */
  let lastSeen = listW ? String(listW.value || "") : "";
  let dragging = false;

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

  /** 用户改了清单：刷新界面 + 落盘 */
  function applyChange() {
    render();
    persist();
  }

  /** 只画界面（不写任何数据） */
  function render() {
    const onCnt = rows.filter((x) => x.on).length;
    counter.textContent = rows.length + " 个 · " + onCnt + " 启用" + (hint ? "  ·  " + hint : "");
    rowsBox.innerHTML = "";
    if (!rows.length) {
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
    bulkOpen = open;
    bulkBox.style.display = bulkOpen ? "flex" : "none";
    bulkBtn.style.background = bulkOpen ? "rgba(124,156,255,.28)" : "rgba(255,255,255,.06)";
    if (bulkOpen) renderBulk();
    itpFit(node, 380);
    itpDirty(node);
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
  }

  node.__guluMLoraEditor = { reload: function () { syncFromWidget(true); } };

  // 前端会把 widgets_values 在 onConfigure 之后的下一拍才写进 widget，
  // 顺序不可靠 → 再轻量盯一下（700ms 一次字符串比较，开销可忽略）
  const watcher = setInterval(() => syncFromWidget(false), 700);
  const prevRemoved = node.onRemoved;
  node.onRemoved = function () {
    clearInterval(watcher);
    return prevRemoved ? prevRemoved.apply(this, arguments) : undefined;
  };

  setTimeout(() => {
    // 这期间 widget 可能被「读工作流」写进了真值 → 以真值为准，绝不能拿记忆值盖掉
    if (listW && String(listW.value || "") !== atBuild) {
      syncFromWidget(true);
    } else {
      render();
      if (restored) persist();   // 记忆里带回来的清单要写进 widget，才会跟着工作流存下来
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
