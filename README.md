# PS · 日日新生图回填

> 把**商汤日日新（SenseNova）**的图像生成与编辑能力接进 Photoshop：选区 → 参考图 → 出图 → 自动回填为智能对象。
>
> 非官方项目，与商汤科技无隶属或背书关系。模型与接口均来自商汤日日新开放平台，使用需自行申请 API Key。

![面板在 PS 内运行](docs/panel-in-ps.webp)

---

## 它做什么

1. 在 PS 里拉一个选区（或整幅）
2. 点「取选区」，把这块画面导出成参考图
3. 写提示词，点「生成并回填」
4. 出图自动贴回原位，成为可反复缩放的智能对象

省掉的是「网页生图 → 下载 → 拖进 PS → 缩放对齐 → 建图层」这一串手工动作。

编辑模式下会走 `images/edits`，模型基于参考图改；没有参考图时走 `images/generations` 纯文生图。

## 模型与接口

| 项 | 值 |
|---|---|
| 模型 | **商汤日日新 SenseNova U1.5 Lite**（`sensenova-u1.5-lite`），生成 + 编辑一体 |
| 接口 | `https://token.sensenova.cn/v1`，兼容 OpenAI 图像接口规范 |
| 鉴权 | 请求头 `Authorization: Bearer sk-...` |
| 出图尺寸 | 2K / 4K 常量，或 `宽x高`（32 的倍数，512–4096，最大比例 3:1） |
| 返回 | `url`（24 小时失效）或 `b64_json`；本插件用 `b64_json`，不依赖临时链接 |

模型能力说明见商汤官方发布：<https://www.sensetime.com/cn/news/sensenova-u1-5-lite-token-plan-20260911-1741>

## 申请 API Key

1. 打开 **<https://platform.sensenova.cn>**，注册账号并完成手机号验证
2. 进入 **控制台 → API Keys**，点「创建」，得到一枚 `sk-` 开头的密钥
3. 复制保存（只显示一次），粘到插件面板第一栏，点「保存 Key」
4. 点面板里的「测试」验证连通（会消耗 1 次生成额度）

**配额与计费**：公测期间每 5 小时 1500 次请求、`watermark=false` 可出无水印图；后续是否转为付费以控制台公示为准。详见 [docs/get-api-key.md](docs/get-api-key.md)。

> 仓库里不含任何 API Key。Key 只存在你本机面板的 localStorage 里，请勿提交到任何代码或截图。

## 安装

**环境**：Windows + Photoshop 20.0 以上（仅在 PS 2022 上实测；2023 / 2025 按清单应兼容，未逐一验证）。本插件为 CEP 扩展，Mac 需另行适配。

1. 下载 Release 里的 `ps-sensenova-bridge-vX.Y.Z.zip` 并解压
2. 双击 `安装.bat`
   - 复制到 `%APPDATA%\Adobe\CEP\extensions\com.sensenova.ps.bridge`
   - 写入 `HKCU\Software\Adobe\CSXS.9~14\PlayerDebugMode = 1`
3. **完全退出** Photoshop（不是关窗口），重新打开
4. 菜单 `窗口 → 扩展功能 → 日日新 · 生图回填`

卸载：删掉上面那个目录；不用了就把 `PlayerDebugMode` 改回 `0`。

## 面板参数

| 参数 | 作用 |
|---|---|
| 参考图 | 「取选区」按当前选区导出（长边压到 2048），「取整幅」导整张 |
| 比例 | 出图比例；「自动」跟随参考图 |
| 清晰度 | **跟选区**（默认，按回填区像素出图，不缩放）/ 2K / 4K |
| 拉伸铺满 | 勾选 = 拉伸填满回填区；不勾 = 等比放大后居中裁切 |
| 边缘羽化 | 回填层从边缘内缩并羽化建蒙版，默认 12px，消除矩形接缝 |
| 质感匹配 | 给回填层加 0.5px 柔化 + 1.5% 单色噪点，落成智能滤镜，贴近实拍质感 |
| 提示词增强 | 对应 `prompt_extend`，默认**关**；开着会被自动扩写成「高清、电影感」 |
| 加水印 | 对应 `watermark`，默认关 |

![效果示例（虚拟品牌）](docs/sample-poster.webp)

## 网络受限时

面板按顺序试三条通道，前一条失败才走下一跳：

1. **直连**（Node https）
2. **本机代理隧道**：读 `HTTPS_PROXY`，并试 10808 / 7890 等常见端口，用 CONNECT 建隧道
3. **系统通道**：`api.ps1`（PowerShell 子进程），Key 走环境变量，不进命令行

如果报 `connect EACCES`，说明安全软件按进程拦了 `CEPHtmlEngine.exe`。在安全软件里给它放行出站 443 即可，之后走直连最快。放行后仍失败到「系统通道被拦截」，说明连子进程也被禁，只能用白名单或换机器。

所有通道都会写日志到 `%TEMP%\SenseNovaBridge\log.txt`（接口、退出码、字节数、错误原文，不含 Key）。

## 安全说明

- **Key 明文存储**：面板的 localStorage 在本机 `%APPDATA%` 下，不加密。公用电脑不要保存
- **CEP 侧载开关**：`PlayerDebugMode=1` 是全局的，开启期间任何未签名 CEP 扩展都能装进 PS。不用时建议改回 `0`
- **网络范围**：插件只连 `token.sensenova.cn`，没有任何其他外联
- **仓库不含密钥**：提交前已扫描，无 `sk-` 字符串

## 常见问题

**边缘有硬边？** AI 会重绘整块选区，底色/光影/颗粒对不上就出现矩形接缝。把「边缘羽化」调到 20–30，选区别框满、四周留 30–50px 余量。

**出图比原图锐？** 模型输出没有镜头柔化和噪点。开「质感匹配」；不够就双击智能滤镜把模糊调到 0.8–1px、噪点 2–3%。提示词用正向描述（浅景深、轻微柔焦、胶片颗粒），别写「不要锐化」。

**支持透明底吗？** 不支持。扩散模型输出 RGB，没有 alpha。需要透明元素就出纯白底，回 PS 用「移除背景」抠，或单独跑抠图模型。

**面板打不开？** 确认 PS 已完全退出重启；确认注册表 `HKCU\Software\Adobe\CSXS.12\PlayerDebugMode = 1`；确认扩展目录存在。

## 已知限制

- 仅 Windows，仅 CEP；Adobe 正在推 UXP，未来版本可能失效
- 模型每次都会**整图重绘**，做不到「只改这一小块」。往成品稿里加元素时，漂移和锐度差无法完全避免
- 需要联网，且依赖商汤接口的可用性与配额
- 单张生成 20–40 秒属正常

## 目录结构

```
com.sensenova.ps.bridge/
  CSXS/manifest.xml   CEP 清单
  index.html          面板结构
  styles.css          面板样式
  panel.js            面板逻辑：取图、请求、回填调度
  host.jsx            Photoshop ExtendScript：导出参考图、贴图层
  api.ps1             系统通道（PowerShell 转发请求）
安装.bat              安装脚本
docs/                 说明与截图
```

## License

[MIT](LICENSE)
