# 智能图像拆层（MVP）· v0.16.0

> 基于 SenseNova 视觉理解 + Photoshop 原生选区/蒙版，不新增付费服务、不要求本地模型、不推翻现有插件架构。

## 1. 原有架构分析（改动前）

| 模块 | 现状 |
|---|---|
| `CSXS/manifest.xml` | CEP 面板，PHXS/PHSP 20.0+，Node 直连 API |
| `panel.js` | 单文件 IIFE：API 调用（`chatCall` → `/v1/chat/completions`，规划模型 `sensenova-6.9-flash` 关思考；出图 `sensenova-u1.6-lite`）、参考图导出、面板 UI |
| 已有拆层 | `splitToLayers('pixel')`：视觉模型出 3–8 层矩形计划 → 本地洪水填充分割 → 导出 PNG → `placeSplitLayers` 放回 PS。`splitToLayers('rebuild')`：AI 重构场景底（1 次出图）+ PS 原生 AI 分割（`autoCutout` / Object Selection）提取叠加层，文字建可编辑文字层 |
| `host.jsx` | ExtendScript：`getInfo` / `exportRef` / `placeImage` / `placeSplitLayers` / `psAIExtract` / `_maskFromSelection` 等，返回 JSON 字符串 |
| 限制 | 只有矩形 BBox 计划，没有「轮廓预览 / 人工确认」环节；像素提取直接执行，用户无法先看边界再决定 |

## 2. 改造方案（本版已实施）

新增四阶段流程，**先画轮廓、不急着抠图；先拆完整商品、不拆零件；背景修复不阻塞**：

1. **阶段 1 视觉分析**：`sensenova-6.9-flash` 输出元素 JSON（id/name/category/bbox/z_index/occlusion/segmentation_available/segmentation_format）。
2. **阶段 2 轮廓规划**：同一模型补充 `polygon_outline / alpha_complex / uncertain / extraction_priority / polygon_note`，按 id 合并。
3. **阶段 3 PS 轮廓可视化**：新建独立「轮廓预览 · 原文件名」文档，逐元素画彩色描边 + 标签文字层；原文档与原图层完全不动。面板画布同步显示，支持点选元素、显隐、拖点/加点/删点、撤销/重做。
4. **阶段 4 确认后提取**：用户点「确认提取」后，在原文档按确认后的多边形建选区 → 减去上层遮挡者轮廓 → 可选羽化 → 图层蒙版 → 归组 `拆分 · <原层名>`；原图层隐藏保留为参考，画布尺寸/位置不变。

### 文件清单

**新增**
- `com.sensenova.ps.bridge/splitter.js`：纯逻辑（提示词、宽松 JSON 解析、BBox/Polygon 归一化、模式过滤、坐标映射、命中测试、点编辑、撤销/重做、颜色）。UMD，可在 Node 单测。
- `com.sensenova.ps.bridge/splitter-ui.js`：面板 UI（元素列表、画布、交互、确认提取），通过 `window.__SNB__` 桥接 `panel.js` 私有能力。
- `tools/qa/splitter.test.js`：21 项纯逻辑单测。
- `tools/qa/splitter_ps_test.jsx` / `splitter_ps_test2.jsx` / `splitter_ps_test3.jsx`：Photoshop 集成测试（预览、提取、组件模式、显隐、重绘）。
- `docs/split-layers-mvp.md`：本文件。

**修改**
- `com.sensenova.ps.bridge/index.html`：新增「智能拆层（先看轮廓再提取）」区块；加载 `splitter.js` / `splitter-ui.js`；版本号 0.16.0。
- `com.sensenova.ps.bridge/panel.js`：新增 `exportForSplit()`；`BUSY_IDS` 增加新控件；boot 时暴露 `window.__SNB__` 并初始化 `SNBSplitterUI`。**原有 `splitToLayers` / `placeSplitLayers` / 所有生成流程未改。**
- `com.sensenova.ps.bridge/host.jsx`：末尾追加 `openOutlinePreview` / `refreshOutlinePreview` / `setOutlineVisibility` / `closeOutlinePreview` / `extractElementsFromOutlines`。
- `com.sensenova.ps.bridge/styles.css`：新增 `.ss-*` 样式。
- `com.sensenova.ps.bridge/CSXS/manifest.xml`：0.15.0 → 0.16.0。
- `README.md`：新增「智能拆层（v0.16.0）」说明与更新日志。

## 3. 数据结构

阶段 1（模型输出，面板内部规范化为 0–1000）：

```json
{"elements":[{"id":"product_bottle_complete_000","name":"完整玻璃瓶","category":"product",
 "bbox":[324,142,663,918],"z_index":10,
 "occlusion":{"occludes":["bg_paper_001"],"occluded_by":[]},
 "segmentation_available":false,"segmentation_format":null}]}
```

阶段 2（模型输出，按 id 合并）：

```json
{"elements":[{"id":"product_bottle_complete_000","polygon_outline":[[500,142],"...：约 67 个顶点"],
 "alpha_complex":true,"uncertain":false,"extraction_priority":1,"polygon_note":"透明玻璃，需 alpha_complex 处理"}]}
```

兼容性（`splitter.js`）：
- 接受 `{elements:[...]}`、`{items:[...]}` 或裸数组；自动去 Markdown 代码块。
- BBox 接受 0–1 与 0–1000；`bbox` 按 `[x1,y1,x2,y2]`，`box` 按 `[x,y,w,h]`；缺 bbox 时由多边形回推。
- Polygon 接受 0–1 与 0–1000、闭合点去重；`segmentation_available` 强制 `false`，`segmentation_format` 强制 `null`。
- 商品内部组件（`part_of` 或 `component_mode_only=true` 或 `category=product_component`）只在 `component` 模式参与提取；默认 `default_complete` 只输出完整商品。

## 4. Photoshop 侧实现

| 功能 | 实现 |
|---|---|
| 预览 | `src.duplicate('轮廓预览 · ' + src.name, false)` 建独立副本；每元素一个 `轮廓 · <id> · <name>` 图层，`selection.select(poly)` + `selection.stroke`（深色底边 + 彩色边，线宽随画布自适应）；可选 `标签 · <id>` 文字层 |
| 坐标 | `pixel_x = normalized_x / 1000 * image_width`，`pixel_y = normalized_y / 1000 * image_height`（`_polyPx`） |
| 显隐 | `setOutlineVisibility({id,visible})` 同时切换该元素描边层与标签层 |
| 重绘 | `refreshOutlinePreview({elements})` 删旧层重画（顶点编辑后调用） |
| 提取 | `extractElementsFromOutlines({docId,srcLayerId,feather,elements})`：`src.duplicate()` → `selection.select(poly)` → 对 `occluded_by` 中 z 更高的遮挡者 `SelectionType.DIMINISH` → `selection.feather` → `_maskFromSelection()`（Mk/Chnl Msk RvlS）→ 命名 `ID · 名称` → 移入 `拆分 · <原层名>` → 原层 `visible=false` |
| 非破坏 | 预览用副本；提取只新建图层与蒙版；原图层像素不变（实测像素差 0） |

## 5. 测试结果

### 单元测试（`node tools/qa/splitter.test.js`）—— 21/21 通过
覆盖：JSON 宽松解析、BBox 0–1/0–1000/xywh、Polygon 归一化与校验、元素规范化与 id 去重、模式过滤、轮廓合并、坐标映射、命中测试、顶点增删改、撤销重做、遮挡者减法、真实素材（23 元素 / 默认 11 / 组件 23）。

### Photoshop 集成测试（PHXS 23.5.0，`u15_v2_1781x2353.png`）

| 项 | 结果 |
|---|---|
| 原图尺寸 | 1781×2353，1 个背景层 |
| 预览 | `ok:1`，预览文档「轮廓预览 · u15_v2_1781x2353.png」，4 个元素 → 9 层（4 描边 + 4 标签 + 背景） |
| 默认模式提取 | `ok:1, n:1`，组「拆分 · 背景」，层名 `product_bottle_complete_000 · 商品主体：完整玻璃瓶（含木塞、麻绳、蜡封、标签、瓶内油液）` |
| 坐标贴合 | 图层 bounds `[577,334,1181,2161]`；多边形换算 `[577.04,334.13,1180.8,2160.05]`；四边误差 0.04/0.13/0.20/0.95 px |
| 画布/位置 | 文档仍 1781×2353；图层为全画布透明层 + 蒙版（`LayerKind.NORMAL`），未裁切画布 |
| 原图层 | `visible=false` 保留；bounds 仍 `[0,0,1781,2353]`；提取前后导出原图像素比对：最大像素差 0，差异像素数 0 |
| 组件模式 | 追加提取 `bottle_cap_013`、`label_paper_009` → 新组 2 层；默认模式不含组件（单测） |
| 显隐开关 | 隐藏 `branch_left_005` → 描边+标签 2 层隐藏；瓶子描边仍显示；恢复后 2 层显示 |
| 顶点编辑重绘 | `refreshOutlinePreview` → `ok:1, n:1`，旧层清除、按新顶点重建 |
| 预览关闭 | `closeOutlinePreview` → 副本关闭，原文档保持打开 |

产物：`tools/qa/out_preview2.png`（轮廓预览合成）、`out_composite2.png`（透明底提取结果）、`out_test2.psd`（图层结构）、`orig_before.png` / `orig_after.png`（原图像素比对）。

## 6. 已知限制

1. `polygon_outline` 是模型给的规划轮廓，不是像素级 Mask；水彩杏枝/远山/石磨等软边对象的边界是近似值（JSON 中已标 `uncertain`），贴合度取决于模型。
2. 透明玻璃、瓶内液体、半透明边缘标记 `alpha_complex=true`；MVP 仅做多边形蒙版 + 可选羽化，精细透明边缘需在 PS 中继续用「选择并遮住」/ 通道蒙版精修（面板会提示）。
3. 遮挡减法只针对模型在 `occluded_by` 中列出且 z 更高的元素；未列出的遮挡不会自动扣除。
4. 面板 UI（CEP 内的 DOM 交互）在本机未做自动化点击回归；纯逻辑与 PS host 函数已实测，面板文件通过 `node --check` 语法检查。
5. 背景修复不在本流程内：继续使用原有「AI 重构拆层」（可选，会消耗 1 次出图）；不阻塞基础拆层。
6. 预览文档是原文档的副本，原文档有大量图层/大尺寸时建副本需要几秒；预览期间不要改名/关闭原文档。
7. 文字层标签在预览文档中是普通文字层（`标签 · <id>`），随描边层一起显隐。

## 7. 操作说明

1. Photoshop 打开海报（原图保持可见、活动图层为要提取的图层）。
2. 打开面板「窗口 → 扩展功能 → 日日新 · 生图回填」，确认 API Key 已保存。
3. 「智能拆层（先看轮廓再提取）」区：选「完整商品」（默认）或「组件模式」。
4. 点「识别并预览轮廓」→ SenseNova 识别元素（阶段 1）→ 规划多边形（阶段 2）→ 自动打开「轮廓预览 · 原文件名」文档并显示彩色轮廓与标签；原文档不变。
5. 在面板画布（或元素列表）点选要拆的元素：勾选框 = 参与提取；眼睛 = 显示/隐藏轮廓；拖顶点移动、双击边加点、右键顶点删点、Alt+点击边加点；「撤销/重做」可回退。
6. 点「确认提取」：原文档生成 `拆分 · <原层名>` 组，图层命名 `ID · 名称`，原图隐藏保留；预览文档自动关闭。
7. 玻璃/液体等透明边缘：在生成的蒙版层上用 PS「选择并遮住」精修。
8. 需要背景时，再点原有「AI 重构拆层」（可选）。

安装/更新：把 `com.sensenova.ps.bridge/` 整个目录复制到 `%APPDATA%\Adobe\CEP\extensions\com.sensenova.ps.bridge`（或运行仓库根的 `安装.bat`），重启 Photoshop 或关闭重开面板。
