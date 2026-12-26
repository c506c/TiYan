# 题砚 TiYan · 书案智能刷题与精解工作台

> **本地优先 · 自带 API Key（BYOK）· 单人免登录**  
> 把习题册、讲义、试卷与笔记变成可刷、可问、可复盘的「书案」。

**TiYan** is a local-first, BYOK study workbench: import DOCX / PDF / text / images into a structured question bank, practise with a keyboard-first split desk, ask AI on each question, review answer conflicts non-destructively, and keep every exam draft and mistake record on your own machine.

![题砚首页](docs/screenshots/bank.jpg)

## 界面速览

| 书案 · 刷题主体 | 冲突复核台（双卷批定） |
| --- | --- |
| ![标准做题](docs/screenshots/study.jpg) | ![冲突复核台](docs/screenshots/review.jpg) |
| **题库详情 · 多维入口** | **书案设置 · 6 境主题** |
| ![题库详情](docs/screenshots/bank.jpg) | ![书案设置](docs/screenshots/settings.jpg) |

> 截图均来自内置示范题册（12 题，含全部 6 种题型、A3 共用题干、LaTeX 公式与双答案冲突演示），不含任何个人题库。

## 为什么是题砚

- **书案式双栏工作台**：左侧 68ch 主卷面，右侧「精解 / 问 AI / 手记 / 答题卡」研墨侧牍；作答即展开解析，不离开卷面。
- **全键盘闭环**：`1–6 / A–F` 选答、`←/→` 翻题、`F` 收藏、`X` 斩题、`I` 问 AI、`Space` 提交/下一步、`?` 查看快捷键、`Ctrl/⌘+K` 呼出全站命令台。
- **五种刷题与测试模式**：标准做题、速刷模式（自动倒计时翻页、可暂停）、背题模式（开卷练习不计分）、随机巩固（A3/B 整组保序）、模拟测试（草稿自动保存、可恢复、成绩报告、主观题自评）。
- **真·BYOK AI 体系**：任意 OpenAI 兼容接口（Chat Completions / Responses API）；批量生成答案与解析、三省六部多模型交叉验证、随题追问流式对话、单题深度精讲。
- **非破坏的答案冲突保护**：AI 与原答案不一致时保留原答案、写入 AI 建议、单独排队到「冲突复核台」，逐题采纳 / 维持 / 跳过，不产生作答记录，不改正确率与错题本；覆写解析前自动存档「上一版解析」。
- **可预期的费用**：批量生成前先看预检（精确处理题数、Token 估算、参考费用与单价依据）；高风险范围/强度需要勾选确认；失败题保留清单，可只重跑失败题。
- **多源导入**：`.docx`（正文+表格+内嵌配图）、文字/扫描 `.pdf`、`.md` / `.txt`、图片、粘贴文本，以及兼容 `ShuaLeGeTi v3` 的 `.json` / `.qbk` 题库包；五段压印流水线、质检预览、断点续传与离线正则兜底。
- **错题手札与统计**：未掌握 / 重点标红 / 已掌握 / 收藏夹 / 斩题墙；答错入错题本、重刷再错置顶、再答对自动掌握；8/16/32 周墨迹热力图、分题库明细与一键重刷当日错题。
- **6 套材质主题 × 日/夜**：暖纸赤陶、极简水墨、瑞士包豪斯、极简原生、复古书房、北欧极夜；KaTeX 公式、中文避头尾排印与暗色对比。
- **数据全在自己手里**：单文件 SQLite（Node 24 内置 `node:sqlite`，WAL）落在本地 `data/`；整站 ZIP 备份与原子恢复、单库 JSON/QBK 导出。

## 快速开始

### 方式 A：Windows 便携版（推荐给非开发者）

1. 到仓库 **Releases** 下载 `tiyan-v0.1.2-win64.zip` 并解压（无需安装 Node.js）。
2. 双击 `启动题砚.vbs`，浏览器会自动打开 <http://127.0.0.1:3099/>。
3. 首页点「一键载入示范题册（12 题）」即可立刻体验；要导入自己的题库点「导入题库」。
4. 停止服务：双击 `停止题砚.cmd`。

> 便携版已内置 Node 24 运行时与生产依赖；首次运行会在当前目录自动创建 `data/`，不会上传任何数据。  
> 如 Windows 提示脚本来源不安全：右键脚本 → 属性 → 勾选「解除锁定」再运行。

### 方式 B：源码运行（Windows / macOS / Linux）

要求 **Node.js ≥ 24**（服务端使用内置 `node:sqlite`；启动时的 ExperimentalWarning 属于正常提示）。

```bash
npm ci
npm run build
npm start
# 打开 http://127.0.0.1:3099/
```

- Windows 上也可先 `npm run build` 后双击 `启动题砚.vbs`；需要守护进程与自动重启时由它拉起 `guardian.mjs`。
- 开机自启为**可选**：`install-autostart.ps1`（PowerShell）或 `setup-autostart.py` 会在当前用户 `HKCU\...\Run` 写入 `TiYanServiceGuard`，不需要时手动删除该键值即可。
- 开发模式：`npm run dev`（同时启动服务端与 Vite）；自定义端口/数据目录：`PORT=3100 DATA_DIR=./my-data npm start`。

### 配置 AI 模型（BYOK）

打开「书案设置 → 模型 → 添加模型」：

| 字段 | 说明 |
| --- | --- |
| 名称 | 任意备注，如「DeepSeek 主部」 |
| 接口协议 | `chat_completions`（通用 OpenAI 兼容）或 `responses`（Codex Responses 兼容端点） |
| Base URL | 如 `https://api.deepseek.com` 或你的中转站 `/v1` 地址 |
| API Key | 仅保存在本机 `data/tiyan.db`，接口返回时自动脱敏 |
| 模型名 | 服务商提供的模型 ID |
| 支持视觉 | 可选；用于扫描 PDF / 图片题目的视觉识图 |
| 高级参数 | `temperature`、`request_params_json`、自定义输入/输出单价（用于用量账本估算） |

未配置模型也能纯离线刷题、导入与统计；只影响 AI 解析、批量生成、问 AI 与深度精讲。

## 数据与隐私

- 所有业务数据都在 **`data/`**（默认 `./data/tiyan.db`、`data/question_images/`、`data/imports/`），**已加入 `.gitignore`，请勿提交或随源码分享**。
- 备份：「书案设置 → 备份迁移」可导出整站 ZIP 并原子恢复（保留本机模型配置与界面设置）；题库详情页可导出 `.json` / `.qbk`。
- 无遥测、无云同步、无账号系统；应用默认面向**单人本机**使用。服务端默认只绑定回环地址 `127.0.0.1`；同时会校验 `Host` / `Origin` / `Sec-Fetch-Site` 并拒绝 `text/plain` 等可绕过预检的写请求，以阻断 DNS rebinding 与跨站 CSRF。**不要将 3099 端口直接暴露到公网**（当前没有登录鉴权与多租户隔离）；确需局域网访问时显式设置 `HOST=0.0.0.0`（启动会打印警告），并置于可信私有网络或自行加反向代理鉴权；如有反向代理域名，可用 `ALLOWED_ORIGINS`（逗号分隔，如 `https://tiyan.example.com`）白名单放行其页面来源。
- 如果曾把包含 `data/tiyan.db` 的目录发给别人，请到模型服务商后台轮换 API Key。

## 键盘快捷键

| 场景 | 按键 | 作用 |
| --- | --- | --- |
| 全站 | `Ctrl / ⌘ + K` | 命令台：搜题、跳转、切换主题 |
| 全站 | `?` | 快捷键帮助 |
| 全站 | `Esc` | 关闭弹层 / 收起侧牍 |
| 刷题页 | `1–6` 或 `A–F` | 选择选项（多选可连按） |
| 刷题页 | `→ / J`、`← / K` | 下一题 / 上一题 |
| 刷题页 | `Space / Enter` | 提交答案 / 显示答案 / 下一题 |
| 刷题页 | `F` / `X` / `I` | 收藏 / 斩题 / 随题问 AI |
| 考试页 | `1–6` 或 `A–F`、`← / →` | 选答（不立即判分）、前后翻题 |
| 冲突复核台 | `1` / `2` / `S` / `←→` / `Esc` | 采纳 AI / 维持原答案 / 跳过 / 切换 / 返回题库 |

> 输入框聚焦时快捷键自动失效，避免影响文字输入。

## 导入说明

- 支持 `.docx`（正文+表格+内嵌配图）、文字与扫描 `.pdf`、`.md` / `.txt`、图片（视觉模型）、粘贴文本，以及双向兼容的 `.json` / `.qbk`（含图压缩包）。
- 导入流程：**原稿摄取 → 视觉识图（仅扫描件）→ 预热与并发解析 → 质检预览 → 确认入库**；可暂停、断点续传、查看质检报告与预览前 50 题。
- 解析引擎可选「AI 智能解析（无模型自动离线兜底）」或「纯离线正则（零费用秒级）」。
- 追加导入会把新题并入已有题库；题库组为虚拟聚合，不搬移题目，可随时拆分。
- 建议先用示范题册或小段文本验证解析效果，再导入整本大题库。

## 工程结构

```text
tiyan/
├─ apps/
│  ├─ server/          # Hono + node:sqlite；导入/AI/生成/考试/统计/备份 API
│  └─ web/             # React 19 + Vite + Tailwind v4；书案 UI 与 6 套主题
├─ packages/
│  └─ shared/          # 类型、判分、选项对齐、洗牌分组、成本估算、解析器
├─ docs/
│  ├─ screenshots/     # 示范题册截图
│  └─ superpowers/     # 设计说明与实现计划（内部设计稿归档）
├─ scripts/
│  ├─ dev.mjs          # 本地并行开发
│  └─ build-release.mjs# Windows 便携版打包（release/ 已忽略）
├─ guardian.mjs        # 本地守护进程（仅按需使用）
├─ start.ps1 / 启动题砚.vbs / 停止题砚.cmd
├─ package.json        # npm workspaces
└─ LICENSE (MIT)
```

技术栈：React 19、React Router、Vite 6、Tailwind CSS v4、KaTeX、react-markdown；Hono、`@hono/node-server`、Zod、JSZip、`node:sqlite`（WAL）。零外部中间件，所有持久化收敛在 `DATA_DIR`。

## 开发、测试与打包

```bash
npm ci
npm run build      # shared -> web -> server
npm test           # shared / server / web 全部测试
npm run release:win  # 生成 release/tiyan-v0.1.2-win64(.zip)（需 Windows 与 runtime/node.exe）
```

- `npm run release:win` 会把构建产物、服务端生产依赖闭包、Node 24 运行时与启动脚本打进便携版；**不会包含 `data/`、`run/`、源码、测试、日志**。
- 不需要打包时可直接删除 `release/`（已加入 `.gitignore`）。

## 版本状态（v0.1.2）

v0.1.2 在 v0.1.1 基础上重点加固了运行生命周期、输入校验、资源上限与 AI 流式稳定性：

- **优雅关闭与 WAL 收敛**：服务端监听 `SIGINT` / `SIGTERM`（及守护进程 `stdin EOF`），退出前执行 `PRAGMA wal_checkpoint(TRUNCATE)` 并安全关闭 SQLite；`guardian.mjs` 支持 `PORT`、按端口与目录哈希隔离命名管道、5 MB 日志轮转并通过 `STOP` 指令触发优雅停止，`stop.ps1` 改为不区分大小写匹配并先优雅停止再超时强杀。
- **后台任务与 API 健壮性**：修复 `generate` / `imports` 终态 SSE 连接挂死、`generate-worker` 中 `runningKeys` 异常未释放、`imports` 启动任务校验与未捕获 rejection；新增全局 `app.onError`、静态路由 `\0`/`URIError` 防护、正整数 ID 校验与 `ShuaQuestionJsonSchema` / `http(s)` URL / 冲突裁决 / 未交卷自评校验；`extractTextPdf` 的 `doc.destroy()` 放入 `finally`。
- **上传与 ZIP 防护及图片一致性**：加入上传大小上限（单图 20 MB、文档与题库包 100 MB、整站备份 500 MB）、流式解压防 ZIP 炸弹（≤ 10,000 条目、单条 ≤ 200 MB）、图片文件头魔数校验；备份恢复先校验清单与数据结构、图片先暂存后落位；GC 与备份同步识别正文/材料/解析中的 `[[IMG:...]]`，仅立即回收被删题目/题库自身图片，其余未引用新图保留 10 分钟宽限期；归档与导入统一抽离 `[[IMG:...]]` 避免界面露出占位符。
- **LLM 超时与流式可靠性**：`listModels` / 余额查询加 15 秒超时；`chatStream` / `responsesStream` 串行 `await` 异步 `onDelta`；`chat_completions` 流式补齐 `stream_options` 等 HTTP 400 参数降级重试；深度解题失败时中止并行辅部请求；追问历史发给模型时限制为最近 20 条 / 24,000 字符（本地 DB 仍完整保留）。

v0.1.1 已包含的基础可靠性特性：

- 模拟考答案 / 计时 / 题号自动保存草稿，刷新与重进可恢复；交卷始终二次确认；题库详情与首页可继续未交卷考试并查看历史记录。
- 本地服务边界加固：服务端默认仅绑定 `127.0.0.1`，并校验 `Host` / `Origin` / `Sec-Fetch-Site` 与写请求内容类型，阻断 DNS rebinding 与跨站 CSRF（`/api/backup/restore`、模型配置等写接口不再可被外部网页调用）；显式 `HOST=0.0.0.0` 才开放局域网。
- 背题模式与「提前偷看答案」后的作答只记为开卷练习：不计正确率、已刷覆盖、错题本与掌握度；考试的未作答题不再计入已刷统计。
- 批量 AI 生成前先做预检（题数 / Token / 参考费用 / 风险勾选）；失败题可单独重跑；覆写解析前自动存档旧版。
- 冲突复核台支持选项原文高亮、重复选项警告、键盘连审、无作答记录；AI 文字答案可自动对齐到选项字母。

## 路线图 / 已知限制

- 当前为**单人本地版**：无登录、无多租户隔离；若要转为公开在线服务，需要先引入账号认证、权限隔离、HTTPS 与持久化部署。
- 批量生成并发请求、长文档解析与多模型合议尚未在大规模真实数据上压测。
- PDF 中的 OMML 公式不转 LaTeX；扫描件依赖视觉模型。
- 计划中：学习计划与间隔重复、错因标签、题库体检与一键修题、跨题库组卷、题目移动/合并/去重、统计洞察升级与更完善的可访问性。

## 贡献与反馈

- 欢迎提交 Issue 描述使用场景、bug 与改进建议；提交 PR 前请先跑 `npm test && npm run build`。
- 请勿在 Issue / 截图 / 日志中粘贴自己的 API Key、个人题库或 `data/` 内容。

## 第三方与声明

- 第三方依赖及其许可证见 `package-lock.json` 与各包 `node_modules/*/LICENSE`（React、KaTeX、pdfjs-dist、Hono、JSZip、Zod 等）。
- 内置示范题册为项目自编演示内容，仅用于展示功能；AI 生成内容仅供参考，请自行核对，因使用产生的模型费用与结果准确性由使用者自行承担。
- 本项目与任何模型服务商无隶属或背书关系。

## License

[MIT](LICENSE)
