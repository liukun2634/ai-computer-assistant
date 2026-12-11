# 从零开发 AI 电脑助手（AI Computer Assistant）

> **别只停留在玩具 Demo 和黑盒框架。**  
> 跟着编程 Agent，从“查询一次电脑空闲内存”出发，用 8 章亲手演进出一款**权限可控、可观测、可离线评测**的 TypeScript + Electron 只读桌面助手。

<p align="center">
  <img src="docs/assets/08-retrieval-packaging.png" alt="AI 电脑助手第八章实测界面：左侧为按需正文检索与精读引文对话，右侧展示文件查找、正文关键字检索与纯文本内容摘录" width="880">
</p>
<p align="center"><sub>第八章完整桌面实测截图（Electron 自动化测试捕获，使用本机模拟模型与合成目录；全系列从<a href="docs/assets/01-desktop.png">第一章最小内存查询窗口</a>逐章演进至此）</sub></p>

---

## 为什么值得看（与普通 Agent 教程有什么不同）

- **不套黑盒框架，每一行控制流都透明**：手写有界 Agent 循环、静态工具目录、协议无关消息模型（Chat Completions / Responses API）、流式分片组装器与零依赖 MCP stdio 客户端，每一步都能直接对照真实源码。
- **把安全与人机审批（HITL）写进运行时，而不是只写在提示词里**：单次 5 分钟目录授权、任务级路径白名单（`allowedPaths`）、默认取消的多级原生确认框、子进程最小白名单环境变量与跨轮会话脱敏，全部有负例测试守门。
- **零 API 费用即可本地体验与离线回归**：不配置任何模型密钥也能运行“状态采集”和“本地查找”，并可一键复现 **75 项单元测试、31 项 Electron 桌面检查、6 项发布体检与 21 场景离线确定性 Eval（0 泄露审计）**。
- **8 章独立冻结快照，绝不出现“教程和代码对不上”**：前 7 章（`472736a` 至 `730e56b`）各自保留只读冻结源码快照与实测截图，第 8 章对应当前最新源码；既可以按顺序从头动手，也可以直接挑关心的章节单章精读。

---

## 8 章实战路线（已完结）

> **阅读提示**：`docs/` 是零外部依赖的纯本地 HTML 阅读站（内置阅读进度条、代码/提示词一键复制、响应式目录与章节翻页）。在 GitHub 直接点击 `.html` 文件会显示源码，建议**克隆仓库后用浏览器打开 `docs/index.html`**，或在 Fork 后开启 **GitHub Pages（`/docs`）** 在线阅读。

| 章节 | 主题 | 核心 Agent 工程能力 | 快照基线 |
| :---: | :--- | :--- | :---: |
| 01 | **先让助手查一次内存** | Tool Calling 闭环、最小有界 Agent 循环、Electron 沙箱与 Preload 隔离 | `472736a` |
| 02 | **找文件，先把权限说清楚** | 静态 `toolCatalog`、单次 5 分钟目录授权、本地无模型查找、两次原生确认与有界枚举 | `511b72d` |
| 03 | **读一小段正文，学会多步与自纠** | 任务级 `allowedPaths` 白名单、80 行 / 8 KiB 受控 UTF-8 摘录、可恢复/致命错误分层与三次确认 | `a7381b8` |
| 04 | **让每次调用可观测、可回归评测** | 白名单脱敏 `TraceRecorder`、不重叠分阶段耗时与 Token 归因、标准化 `StopReason` 与离线 Eval | `a6727d1` |
| 05 | **多轮上下文与记忆管理** | 主进程内存 `SessionStore`、工具配对校验与原子组裁剪、跨轮文件脱敏与历史采样时间戳 | `a5a7bb4` |
| 06 | **协议适配与流式响应** | 协议无关内部模型、Chat / Responses 双向映射、`ToolCallStreamAssembler` 安全缓冲与断流显式失败 | `e508eb6` |
| 07 | **MCP 外部工具与交付运维** | 零依赖 JSON-RPC 2.0 over stdio、命名空间隔离与准入校验、三次原生审批与 6 项发布前只读体检 | `730e56b` |
| 08 | **按需正文检索与桌面分发打包** | 受控按需 `search_file_content`、`allowedPaths` 引文闭环、`package:bundle` 白名单打包与许可证归集 | 当前最新 |

<details>
<summary>本地 HTML 文件快速路径（克隆后在浏览器打开）</summary>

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

需要 **Node.js 22.18 或以上**。在仓库根目录运行：

```powershell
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

已验证内容包括：75 项 Node 单元测试、31 项 Electron 桌面检查、6 项发布前只读体检、10 文件可复现分发包验真、21 场景离线确定性 Eval（含 6 项对照实验与 8 类敏感探针扫描 62 份原始 Trace 0 泄露审计），以及全站 9 页静态链接、代码摘录与三宽度布局校验。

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
├── README.md
├── docs/                          # 纯本地 HTML 教程阅读站（无需文档构建）
│   ├── index.html                 # 系列首页（浏览器直接打开）
│   ├── 01-computer-status.html    # 第 1–8 章正文
│   ├── ...
│   ├── 08-retrieval-packaging.html
│   ├── assets/                    # 样式、交互脚本、实测截图与图标
│   └── code/                      # 第 1–8 章冻结源码快照与离线 Eval 报告
└── source/                        # TypeScript + Electron 应用源码与完整测试套件
    ├── README.md
    ├── package.json
    ├── src/
    ├── scripts/
    └── tests/
```

## 预览与发布到 GitHub Pages

- **本地预览**：直接在浏览器打开 `docs/index.html`，无需安装文档依赖或启动静态服务器。
- **GitHub Pages**：在仓库 **Settings → Pages** 中选择 **Deploy from a branch**，指定发布分支与 **/docs** 目录即可。全站资源均使用相对路径，无需构建步骤或额外 Actions。
- **说明**：Pages 是否可启用及访问范围取决于你的 GitHub 账号方案与设置；静态站仅展示教程，不运行 Electron，也不会访问访问者的本机信息。

---

如果这套从零手写、每章可复现的 Agent 工程实战对你有帮助，欢迎点一个 **Star** 支持，也欢迎提 Issue 交流你的实践与改进建议。