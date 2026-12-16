# Gemini review 核对与 v0.2.2 修复记录

日期：2026-12-16　基准：v0.2.1（fa5c4d5）　状态：v0.2.2 本地版本，未 push / 未发 Release。

## 核对结论

Gemini 的两条「确认 bug」都成立；「潜在风险」里有几条确实值得加固。但第 1 条 P0 对 `stretch=true` 的判断是误读：那条路径的坐标换算是通的。没有照着报告全盘改，逐条核对后按下面的口径处理。

| # | Gemini 结论 | 核对结果 | v0.2.2 |
|---|---|---|---|
| 1 | estimateAlign 尺度/裁剪偏差（P0 潜在） | **部分成立**。`stretch=true` 时两张图都按回填区 W:H 重采样，配准得到的 `s,t` 正是回填时又会用到的同一坐标，`pf={x−tx/s, y−ty/s, w/s, h/s}` 换算正确；s>1 时缩小的框是故意让放大的内容缩回原位，不是 bug。`stretch=false` 且输出与回填区比例不同时，配准却是在被非等比拉过的图上做的，而回填用的是「等比覆盖 + 居中裁切」，确实不能直接套 | 已修：`stretch=false` 且长宽比差 >0.5% 时跳过对齐并记 `align skip`；等比输出或 `stretch=true` 原路径不变。未照建议收紧 s 阈值（1%–2% 是真实模型行为） |
| 2 | downloadViaPs 没校验 exitCode / 文件存在就 readFileSync（P0 确认） | **成立**（错误提示会退化成「系统通道下载异常」，并可能留残余） | 已修：先看 `.err`、再验 exitCode、再验 out 是否存在，最后才读盘；失败/超时/spawn 失败都清 out，错误带 exit code |
| 3 | run() 等待时允许改 ref/layerOnly 等状态（P1 确认） | **成立**，而且实际受影响的不止 ref/layerOnly：autoAlign、stretch、matchTex、feather 也在 await 后被读；clearKey 也能中途清 key | 已修：run 开头做参数快照 `task`；`setBusy` 锁定全部输入控件和 chips，并给任务期操作加 guard；等待中切换文档或改画布尺寸会拒绝回填 |
| 4 | placeImage 失败留半成品、无回滚（P1 潜在） | **成立**（不是 PSD 马上会损坏，但可能留下半成品层/选区，且 resize/translate 原本异常会被吞） | 已修：转智能对象、缩放、定位、插入源层上方失败都走统一回滚——移除本次新层、恢复活动层、清理本次选区；源层不存在时明确失败；smart object 转失败不再假装成功。`exportRef` 临时副本仍用 try/finally close |
| 5 | 代理端口串行探测等待过长（P1 潜在） | **成立**（端口丢包场景；端口拒绝连接本身是秒回） | 已修：CONNECT 超时 12s → 4s；Node 实测 CONNECT 成功后该 req timeout 不再终止隧道会话，因此只影响握手，不会掐 20–40s 的出图响应 |
| 6 | 没有任务取消 + log.txt 无上限（P1 潜在） | **部分处理**：日志会无限长，已修；真正的取消功能本轮**没做** | log 超 2MB 自动只留尾部约 1.2MB；`trimTemp` 同时清 6h 以上 `.bin/.json/.out/.err`。取消仍是已知待办（要贯通 Node/代理/PowerShell 三条通道） |
| 7 | exportRef 的隐藏层/空层/特殊模式提示不够好（P2 建议） | 部分成立；主要为 UX 改进，本轮**没改** | 留作后续 |
| 8 | api.ps1 参数校验、apiPostPs 失败残留（P2 建议） | **部分成立** | 已加 `-OutFile` 必填、`-Endpoint/-BodyFile` 校验、`BodyFile` 存在检查；apiPostPs spawn 同步抛错/error 时清临时请求体 |

## 本轮顺手发现并修的一个额外问题

`fillRect()` 以前总是优先取「当前选区」，但 `取整幅` 导出的是当前层/整幅的参考图。带选区点「取整幅」时，参考图与回填区会不一致；取完参考图后再改选区，也同样会串。v0.2.2 起回填区改为以「取参考图」时记录的矩形（`x/y/rw/rh`）为准，并显示来源（选区 / 当前层 / 整幅）；`clearRef()` 后恢复跟随当前文档。

## 回归

- `node --check`：panel.js / host.jsx（去掉首行 #target 后）通过；api.ps1 PowerShell Parser 0 错（保留 UTF-8 BOM，否则 PS 5.1 会按 ANSI 读中文）；manifest 版本为 0.2.2。
- Photoshop 23.5.0（PS 2022）冒烟：新建 600×600 RGB 文档，实际调用修改后的 `placeImage`：
  - 成功：`{"ok":true,"w":300,"h":320,"textured":true}`，图层 2→3，新层边界约 (99,119)–(401,441)，source anchor 存在；
  - 故意传不存在的 aboveLayerId：返回 `ERR:源图层已不存在，已取消回填`，图层数保持 3，活动层恢复为之前那层（没有半成品残留）；
  - 不存在的文件：`NO_FILE`，图层数不变。测试文档已弃存关闭，原测试 PSD 仍打开。
- 未做：真实 API 出图—回填的端到端回归（省额度）、PS 2023/2025、其他机器、真正的取消功能。

## 文件 / 版本

- `com.sensenova.ps.bridge/panel.js`：setBusy、任务快照、下载/日志/代理/文档守卫/fillRect
- `com.sensenova.ps.bridge/host.jsx`：`getInfo` 返回 `docId`；`placeImage` 回滚重写
- `com.sensenova.ps.bridge/api.ps1`：参数校验
- `panel.js` 头 / `index.html` / `CSXS/manifest.xml` → 0.2.2
- `README.md`、`docs/get-api-key.md`：更新当前公测积分口径（5h/120,000，10 张约5,000）
