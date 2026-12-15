# 从零开发 AI 电脑助手（AI Computer Assistant）

<p align="center">
  <strong>中文 · <a href="README_EN.md">English</a></strong>
</p>

<p align="center">
  <a href="https://liukun2634.github.io/ai-computer-assistant/"><img src="https://img.shields.io/badge/在线阅读-8%20章完整文档站-17665B?style=flat-square" alt="在线阅读文档站"></a>
  <a href="https://github.com/liukun2634/ai-computer-assistant/actions/workflows/ci.yml"><img src="https://github.com/liukun2634/ai-computer-assistant/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/liukun2634/ai-computer-assistant/actions/workflows/pages.yml"><img src="https://github.com/liukun2634/ai-computer-assistant/actions/workflows/pages.yml/badge.svg" alt="Deploy Docs to GitHub Pages"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-Apache--2.0-075FB8?style=flat-square" alt="Apache-2.0 License"></a>
  <img src="https://img.shields.io/badge/Node.js-%3E%3D22.18-339933?style=flat-square" alt="Node.js >=22.18">
</p>

> **别只停留在玩具 Demo 和黑盒框架。**  
> 不套 LangChain 等重型封装，从最简单的“查一次电脑空闲内存”出发，用 8 章亲手写出一个**权限可控、可观测、可离线评测**的 TypeScript + Electron 只读桌面助手。

<p align="center">
  <a href="https://liukun2634.github.io/ai-computer-assistant/"><strong>📖 立即在线阅读 8 章完整教程（GitHub Pages）→</strong></a>
</p>

<p align="center">
  <img src="docs/assets/08-retrieval-packaging.png" alt="AI 电脑助手第八章实测界面：左侧为按需正文检索与精读引文对话，右侧展示文件查找、正文关键字检索与纯文本内容摘录" width="880">
</p>
<p align="center"><sub>第八章完整桌面实测截图（Electron 自动化测试捕获，使用本机模拟模型与合成目录；全系列从<a href="docs/assets/01-desktop.png">第一章最小内存查询窗口</a>逐章演进至此）</sub></p>

---

## 为什么值得 Star（与普通 Agent 教程有什么不同）

- **不套黑盒框架，每一行控制流都透明**：手写有界 Agent 循环、静态工具目录、协议无关消息模型（Chat Completions / Responses API）、流式分片组装器与零依赖 MCP stdio 客户端，每一步都能直接对照真实源码。
- **把安全与人机审批（HITL）写进运行时，而不是只写在提示词里**：单次 5 分钟目录授权、任务级路径白名单（`allowedPaths`）、默认取消的多级原生确认框、子进程最小白名单环境变量与跨轮会话脱敏，全部有负例测试守门。
- **零 API 费用即可本地体验与离线回归**：不配置任何模型密钥也能运行“状态采集”和“本地查找”，并可一键复现 **75 项单元测试、31 项 Electron 桌面检查、6 项发布体检与 21 场景离线确定性 Eval（0 泄露审计）**。
- **8 章独立冻结快照，绝不出现“教程和代码对不上”**：前 7 章（`472736a` 至 `730e56b`）各自保留只读冻结源码快照与实测截图，第 8 章对应当前最新源码；既可以按顺序从头动手，也可以直接挑关心的章节单章精读。

---

## 架构一览

```mermaid
flowchart LR
  UI["渲染进程 UI\n（沙箱 · 仅 textContent 渲染）"]
  Bridge["Preload 桥接\n（contextBridge · 受限 IPC）"]
  Main["Electron 主进程\n单次授权 · 三级原生审批\nSessionStore · TraceStore"]
  Agent["Agent 控制循环\n预算上限 · 错误分层\n工具配对校验"]
  Proto["双协议适配层\nChat / Responses API\n安全流式分片缓冲"]
  Tools["内置只读工具集\n状态采集 · 文件名查找\n正文检索 · 受控摘录"]
  MCP["零依赖 MCP 客户端\nJSON-RPC 2.0 over stdio\n最小环境 · 命名空间隔离"]

  UI <--> Bridge <--> Main
  Main --> Agent
  Agent --> Proto
  Agent --> Tools
  Agent --> MCP
```

---

## 6 个可直接复用的零依赖 TypeScript 核心模块

即使你暂时没空通读全部 8 章，下面 6 个自包含模块也可以直接作为 Agent 工程参考源码收藏复用：

| 核心模块 | 可直接复用的工程模式 |
| :--- | :--- |
| [`source/src/protocol.ts`](source/src/protocol.ts) | 协议无关内部消息模型、Chat Completions ↔ Responses API 双向映射、安全流式分片组装器 `ToolCallStreamAssembler`（64 KiB 限制、冲突/重名 ID 防御、工具轮前导草稿丢弃） |
| [`source/src/mcp-client.ts`](source/src/mcp-client.ts) | 零依赖 JSON-RPC 2.0 over stdio MCP 客户端（协议 `2025-03-26`）、`mcp__<server>__<tool>` 命名空间隔离、最小子进程环境白名单与非 JSON 垃圾 fail-closed 杀进程 |
| [`source/src/session.ts`](source/src/session.ts) | 工具调用配对校验（`validateToolPairing`）、协议级原子组裁剪（对比朴素 `slice(-N)` 反例）、有界内存 `SessionStore` 与跨轮隐私脱敏 |
| [`source/src/trace.ts`](source/src/trace.ts) | 字段级白名单脱敏 `TraceRecorder`、单调时钟不重叠分阶段 Span（模型/工具/审批/自纠）与诚实 `TokenUsage`（缺失即标 `unavailable`，不伪造 `0`） |
| [`source/src/content-search.ts`](source/src/content-search.ts) | 有界按需 UTF-8 正文关键字检索（`dev`/`ino` 防替换、二进制/超限跳过、Unicode 码点居中摘要、3,200 字符合法 JSON 审批预览截断） |
| [`source/scripts/eval-agent.ts`](source/scripts/eval-agent.ts) | 21 场景确定性离线 Eval Harness + 6 项对照实验 + 8 类合成敏感探针覆盖 62 份原始 Trace 的 0 泄露审计 |

---

## 8 章实战路线（已完结 · 点击在线阅读）

| 章节 | 主题（GitHub Pages 在线直达） | 核心 Agent 工程能力 | 快照基线 |
| :---: | :--- | :--- | :---: |
| 01 | **[先让助手查一次内存](https://liukun2634.github.io/ai-computer-assistant/01-computer-status.html)** | Tool Calling 闭环、最小有界 Agent 循环、Electron 沙箱与 Preload 隔离 | `472736a` |
| 02 | **[找文件，先把权限说清楚](https://liukun2634.github.io/ai-computer-assistant/02-file-search.html)** | 静态 `toolCatalog`、单次 5 分钟目录授权、本地无模型查找、两次原生确认与有界枚举 | `511b72d` |
| 03 | **[读一小段正文，学会多步与自纠](https://liukun2634.github.io/ai-computer-assistant/03-file-excerpt.html)** | 任务级 `allowedPaths` 白名单、80 行 / 8 KiB 受控 UTF-8 摘录、可恢复/致命错误分层与三次确认 | `a7381b8` |
| 04 | **[让每次调用可观测、可回归评测](https://liukun2634.github.io/ai-computer-assistant/04-trace-eval.html)** | 白名单脱敏 `TraceRecorder`、不重叠分阶段耗时与 Token 归因、标准化 `StopReason` 与离线 Eval | `a6727d1` |
| 05 | **[多轮上下文与记忆管理](https://liukun2634.github.io/ai-computer-assistant/05-context-memory.html)** | 主进程内存 `SessionStore`、工具配对校验与原子组裁剪、跨轮文件脱敏与历史采样时间戳 | `a5a7bb4` |
| 06 | **[协议适配与流式响应](https://liukun2634.github.io/ai-computer-assistant/06-protocol-streaming.html)** | 协议无关内部模型、Chat / Responses 双向映射、`ToolCallStreamAssembler` 安全缓冲与断流显式失败 | `e508eb6` |
| 07 | **[MCP 外部工具与交付运维](https://liukun2634.github.io/ai-computer-assistant/07-mcp-and-ops.html)** | 零依赖 JSON-RPC 2.0 over stdio、命名空间隔离与准入校验、三次原生审批与 6 项发布前只读体检 | `730e56b` |
| 08 | **[按需正文检索与桌面分发打包](https://liukun2634.github.io/ai-computer-assistant/08-retrieval-packaging.html)** | 受控按需 `search_file_content`、`allowedPaths` 引文闭环、`package:bundle` 白名单打包与许可证归集 | 当前最新 |

<details>
<summary>离线本地 HTML 文件路径（克隆后可直接用浏览器打开，零外部依赖）</summary>

- [系列目录（`docs/index.html`）](docs/index.html)
- [第一章：先让助手查一次内存](docs/01-computer-status.html)
- [第二章：找文件，先把权限说清楚](docs/02-file-search.html)
- [第三章：读一小段正文，学会多步与自纠](docs/03-file-excerpt.html)
- [第四章：让每次调用可观测、可回归评测](docs/04-trace-eval.html)
- [第五章：多轮上下文与记忆管理](docs/05-context-memory.html)
- [第六章：协议适配与流式响应](docs/06-protocol-streaming.html)
- [第七章：MCP 外部工具与交付运维](docs/07-mcp-and-ops.html)
- [第八章：按需正文检索与桌面分发打包](docs/08-retrieval-packaging.html)
- [源码与配置说明（`source/README.md`）](source/README.md)

</details>

---

## 30 秒快速上手（无需模型 API Key）

需要 **Node.js 22.18 或以上**。克隆仓库后直接运行（PowerShell / Bash 通用）：

```bash
git clone https://github.com/liukun2634/ai-computer-assistant.git
cd ai-computer-assistant
npm --prefix source ci
npm --prefix source start
```

打开窗口后即可直接体验两条**不调用模型、零费用**的本地路径：
1. 点击 **“状态采集”**：直接读取本机真实 CPU 与内存状态。
2. 选择一个练习目录后点击 **“本地查找”**：在单次授权范围内按文件名查找，完全不外发数据。

如需接入 OpenAI 或兼容协议模型、切换协议/流式开关（`ASSISTANT_API_MODE=chat|responses`、`ASSISTANT_STREAM=false|true`）或开启内置只读演示 MCP 服务（`ASSISTANT_MCP_DEMO=false|true`，默认关闭），请参阅 [源码与配置说明](source/README.md)。

<details>
<summary>完整自动化验证与 8 章快照回归命令（75 单测 · 31 桌面检查 · 21 离线 Eval）</summary>

```powershell
npm --prefix source run typecheck
npm --prefix source run build
npm --prefix source test
npm --prefix source run test:desktop
npm --prefix source run check:preflight
npm --prefix source run package:bundle
node source/scripts/package-bundle.mjs --verify
node source/scripts/eval-agent.ts
node source/scripts/eval-agent.ts --check
node source/scripts/replay-chapter.ts
node source/scripts/snapshot-chapter-02.mjs --check
node source/scripts/snapshot-chapter-03.mjs --check
node source/scripts/snapshot-chapter-04.mjs --check
node source/scripts/snapshot-chapter-05.mjs --check
node source/scripts/snapshot-chapter-06.mjs --check
node source/scripts/snapshot-chapter-07.mjs --check
node source/scripts/snapshot-chapter-08.mjs --check
node source/tests/site.mjs
```

已验证内容包括：75 项 Node 单元测试、31 项 Electron 桌面检查、6 项发布前只读体检、10 文件可复现分发包验真、21 场景离线确定性 Eval（含 6 项对照实验与 8 类敏感探针扫描 62 份原始 Trace 0 泄露审计），以及全站 9 页静态链接、代码摘录与三宽度布局校验。注：`snapshot-chapter-08.mjs --check` 会同时逐字节比对 100% 缩放基线合成截图，在 125%/150% 等高分屏缩放或跨系统字体环境下 PNG 字节数存在差异属正常现象（CI 通过独立脚本逐字节校验全部 43 份源码快照）。

</details>

---

## 安全设计与能力边界（透明声明）

- **全程只读定位**：当前仅提供系统状态采样、授权目录内的文件名查找/正文关键字检索/有限正文摘录，以及默认关闭的内置只读演示 MCP 工具（`runtime_info`）；不包含文件修改、删除、清理、进程关闭或任意 Shell 命令执行。
- **硬上限与诚实截断**：文件名查找只枚举名称与元数据；按需正文检索限定深度 ≤ 6、≤ 50 文件、单文件 ≤ 256 KiB、≤ 10 条命中、≤ 2,400 字符载荷、5 秒截止；正文摘录限定本任务已命中路径、单文件 ≤ 1 MiB、单次 ≤ 80 行且 ≤ 8 KiB；任一受限均显式标记不完整或已截断。敏感名过滤为有限防线，AI 文件任务与外部 MCP 任务互斥并分别经三次默认取消的原生审批。
- **测试与分发边界**：自动化测试与离线 Eval 均基于本机 HTTP 模拟模型与临时合成目录，没有调用外部真实付费模型或第三方线上 MCP 服务；`package:bundle` 产出的是可复现的未签名分发目录结构，而非经过代码签名的 `.exe` 安装器。

---

## 项目结构

```text
ai-computer-assistant/
├── .github/workflows/             # CI 全链路回归校验与 GitHub Pages 自动部署
├── LICENSE                        # Apache-2.0 开源许可证
├── README.md                      # 中文总览与快速上手
├── README_EN.md                   # English overview & quick start
├── docs/                          # 纯本地 HTML 教程阅读站（无需文档构建）
│   ├── index.html                 # 系列首页（浏览器直接打开）
│   ├── 01-computer-status.html    # 第 1–8 章正文
│   ├── ...
│   ├── 08-retrieval-packaging.html
│   ├── assets/                    # 样式、交互脚本、各章 Electron 实测截图与图标
│   └── code/                      # 第 1–8 章冻结源码快照与离线 Eval 报告
└── source/                        # TypeScript + Electron 应用源码与完整测试套件
    ├── README.md
    ├── package.json
    ├── src/
    ├── scripts/
    └── tests/
```

## 预览与发布到 GitHub Pages

- **在线阅读**：推送 `docs/` 到 `main` 后，由 [`.github/workflows/pages.yml`](.github/workflows/pages.yml) 自动部署至 [https://liukun2634.github.io/ai-computer-assistant/](https://liukun2634.github.io/ai-computer-assistant/)（在仓库 **Settings → Pages** 中将 Source 设为 **GitHub Actions** 即可生效）。
- **本地离线预览**：直接在浏览器打开 `docs/index.html`，无需安装任何文档依赖或启动本地服务器。
- **说明**：静态站仅展示教程与冻结源码快照，不运行 Electron，也不会访问访问者的本机信息。

---

如果这套从零手写、每章可复现的 Agent 工程实战对你有帮助，欢迎点一个 **Star** 支持，也欢迎提 Issue 交流你的实践与改进建议。