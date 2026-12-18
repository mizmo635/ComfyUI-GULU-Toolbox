# -*- coding: utf-8 -*-
"""
GULU工具箱（ComfyUI-GULU-Toolbox）
------------------------------------------------------------------
自用节点合集。目前包含：

    🖼️ 图像后处理导出   —— 压缩（PNG / JPG）+ 贴透明底水印 + 保存到指定目录
    📏 分辨率计算       —— 识别横图 / 竖图 / 正方形，按固定比例算宽高，不改图
    📐 按边压缩         —— 按长边 / 短边等比压缩，可对齐到指定倍数，输出宽高
                           也可接「📏 分辨率计算」的宽高按指定尺寸压缩
    📂 图像批量顺序导入 —— 逐张读图，每张跑完自动下一张，全部跑完自动结束
    🔁 LoRA 轮转         —— 登记多个 LoRA，一次运行逐个出图
    🧬 多 LoRA 加载器    —— 一条链叠多个 LoRA，可开关 / 调强度 / 拖拽排序
    🏷️ GULU 提示词提取   —— 从单张图片里读出提示词，只有一个字符串输出
    📝 批量提示词顺序导入 —— 一个文本文件里多条正面提示词，逐条喂给工作流
    🧹 提示词清洗        —— 把反推出的 caption 洗成可直接喂编码器的单段提示词
    🧩 前置提示词拼接    —— 多词段可开关 / 可备注，拼成人物基本信息前缀，输入提示词接在后面
    🎯 局部重绘 · 入口   —— 从原图裁出选区交给 Qwen 编辑工作流，输出原图 + 坐标 + 编辑包
    🧩 局部重绘 · 出口   —— 把 Qwen 修好的图贴回原位置，自动差异蒙版 / 羽化 / 像素级微调

随机提示词的 ComfyUI 节点已移除；纯引擎 py/randprompt_engine.py 与词库保留，
仅供 agent 技能「标签库抽词出图提示词」调用（draw.py --out roll）。

仅依赖 ComfyUI 自带环境（Pillow / numpy / torch），无需额外安装。
"""

from .py.node_post import ImagePostExportCN
from .py.node_resize import ImageEdgeResizeCN, ImageRatioSizeCN
from .py.node_batch_loader import ImageBatchLoopLoader
from .py.node_lora_cycle import LoRACycleCN
from .py.node_multi_lora import MultiLoraLoaderCN
from .py.node_gulu_extract import GuluPromptExtractCN
from .py.node_prompt_loader import PromptBatchLoopLoader
from .py.node_prompt_clean import PromptCleanCN
from .py.node_prompt_prefix import PromptPrefixCN
from .py.node_edit_io import GuluEditLoadCN, GuluEditCompositeCN

NODE_CLASS_MAPPINGS = {
    # 注意：ImagePostExportCN 这个 ID 不要改，已有工作流引用了它
    "ImagePostExportCN": ImagePostExportCN,
    "ImageEdgeResizeCN": ImageEdgeResizeCN,
    "ImageRatioSizeCN": ImageRatioSizeCN,
    "ImageBatchLoopLoader": ImageBatchLoopLoader,
    "LoRACycleCN": LoRACycleCN,
    "MultiLoraLoaderCN": MultiLoraLoaderCN,
    "GuluPromptExtractCN": GuluPromptExtractCN,
    "PromptBatchLoopLoader": PromptBatchLoopLoader,
    "PromptCleanCN": PromptCleanCN,
    "PromptPrefixCN": PromptPrefixCN,
    "GuluEditLoadCN": GuluEditLoadCN,
    "GuluEditCompositeCN": GuluEditCompositeCN,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "ImagePostExportCN": "🖼️ 图像后处理导出",
    "ImageEdgeResizeCN": "📐 按边压缩",
    "ImageRatioSizeCN": "📏 分辨率计算",
    "ImageBatchLoopLoader": "📂 图像批量顺序导入",
    "LoRACycleCN": "🔁 LoRA 轮转",
    "MultiLoraLoaderCN": "🧬 多 LoRA 加载器",
    "GuluPromptExtractCN": "🏷️ GULU 提示词提取",
    "PromptBatchLoopLoader": "📝 批量提示词顺序导入",
    "PromptCleanCN": "🧹 提示词清洗",
    "PromptPrefixCN": "🧩 前置提示词拼接",
    "GuluEditLoadCN": "🎯 局部重绘 · 入口",
    "GuluEditCompositeCN": "🧩 局部重绘 · 出口",
}

WEB_DIRECTORY = "./web"

__all__ = [
    "NODE_CLASS_MAPPINGS",
    "NODE_DISPLAY_NAME_MAPPINGS",
    "WEB_DIRECTORY",
]

print("[GULU工具箱] 已加载：图像后处理导出 / 分辨率计算 / 按边压缩 / 图像批量顺序导入 / LoRA 轮转 / 多 LoRA 加载器 / GULU 提示词提取 / 批量提示词顺序导入 / 提示词清洗 / 前置提示词拼接 / 局部重绘入口 / 局部重绘出口")
