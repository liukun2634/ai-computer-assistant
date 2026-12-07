# AI 电脑助手源码

TypeScript + Electron 只读电脑助手：CPU/内存采集、一次授权目录内的文件名查找、受控按需正文关键字检索（`search_file_content`）与本任务命中路径的受控 UTF-8 文件正文摘录（`read_file_excerpt`）、白名单脱敏结构化 Trace 与 21 场景离线确定性 Eval Harness、主进程有界内存多轮上下文管理（工具配对原子裁剪、跨轮隐私隔离、历史状态时间戳标注与附带历史原生确认）、协议无关内部模型下的 OpenAI Chat Completions / Responses API 双协议适配与安全流式缓冲、零依赖 JSON-RPC 2.0 over stdio 的外部 MCP 客户端隔离治理（默认关闭内置只读演示服务、命名空间隔离、准入校验、最小白名单子进程环境、三次原生审批与跨轮会话脱敏）、6 项发布前只读体检，以及可复现白名单桌面分发打包与许可证归集（`package:bundle`）。可直接本地查找，也可在逐次原生发送确认后交给模型完成多步查找、正文检索、摘录或受控演示 MCP 调用。相关讲解见[第一章](../docs/01-computer-status.html)、[第二章](../docs/02-file-search.html)、[第三章](../docs/03-file-excerpt.html)、[第四章](../docs/04-trace-eval.html)、[第五章](../docs/05-context-memory.html)、[第六章](../docs/06-protocol-streaming.html)、[第七章](../docs/07-mcp-and-ops.html)和[第八章](../docs/08-retrieval-packaging.html)。

## 运行

需要 Node.js 22.18 或以上版本；本次使用 Node.js 26.13.0 验证。主要依赖锁定为 Electron 45.2.1、TypeScript 7.0.2、OpenAI SDK 7.50.0、esbuild 0.28.2、Playwright 1.64.1 和 Lucide 1.68.0。

在本目录运行：

```powershell
npm ci
npm run typecheck
npm test
npm run check:system
npm run test:desktop
npm run check:preflight
npm run package:bundle
node scripts/package-bundle.mjs --verify
node scripts/eval-agent.ts
node scripts/eval-agent.ts --check
node scripts/replay-chapter.ts
node scripts/snapshot-chapter-02.mjs --check
node scripts/snapshot-chapter-03.mjs --check
node scripts/snapshot-chapter-04.mjs --check
node scripts/snapshot-chapter-05.mjs --check
node scripts/snapshot-chapter-06.mjs --check
node scripts/snapshot-chapter-07.mjs --check
node scripts/snapshot-chapter-08.mjs --check
node tests/site.mjs
npm start
```

Electron 首次启动可能需要下载对应平台的运行组件。`dist/` 是构建产物，`release/ai-computer-assistant-0.1.0-bundle/` 是 `npm run package:bundle` 产出的未签名可复现分发目录结构（含精简 `package.json`、`THIRD_PARTY_NOTICES.txt` 与 `SHA256SUMS.txt`），并非代码签名的 Windows `.exe` 安装器。

## 模型配置

将 `.env.example` 中的字段配置到本地 `.env`，然后启动应用。配置只在后台读取，环境变量优先于配置文件；修改后重启应用。

| 字段 | 含义 |
| --- | --- |
| ASSISTANT_MODEL | 服务实际可用、支持对应协议函数调用的模型 ID。 |
| ASSISTANT_BASE_URL | 默认 OpenAI 接口，也可指向经过确认的兼容服务。远程必须使用 HTTPS，本机允许 HTTP。 |
| ASSISTANT_API_KEY | 云端服务凭据；本机无鉴权服务可留空。 |
| ASSISTANT_API_MODE | 协议模式：`chat`（默认，`/v1/chat/completions`）或 `responses`（`/v1/responses`）。传入其他值直接以 `config_error` 快速失败，不静默回退。 |
| ASSISTANT_STREAM | 安全流式接收开关：`false` / `0`（默认，非流式）或 `true` / `1`（流式）。传入其他值直接以 `config_error` 快速失败。 |
| ASSISTANT_MCP_DEMO | 内置只读演示 MCP 服务开关：`false` / `0`（默认关闭）或 `true` / `1`（仅启用内置只读演示工具 `runtime_info`）。传入其他值直接以 `config_error` 快速失败。 |

开发助手的订阅不自动授予本应用 API 权限。不同服务商对 Chat Completions 与 Responses API 的字段支持存在差异，切换协议或开启流式前应确认目标服务支持对应接口。开启流式时，程序对每轮模型输出做安全缓冲：工具轮次的前导草稿在确认含 `tool_calls` 后立即丢弃，仅最终无工具回答轮确认完整结束后才通过 `delta` 事件发出并收敛为单条纯文本气泡；观测面板中的 `首块 N ms`（`firstChunkMs`）记录上游首块到达耗时，不代表零延迟首字渲染。不要提交 `.env` 或把密钥贴进聊天。

没有模型配置时，可直接使用“状态采集”，或选择练习目录后点击“本地查找”。这两条路径不调用模型。AI 文件任务使用任务输入框，需勾选“AI 文件任务”并重新选择一次范围；主进程依次确认目标服务（同时展示主机、本机/网络属性、协议模式与流式状态）、输入与工具说明，以及即将回传的相对路径和正文摘录。默认取消，本机模型与 Responses/流式组合均不跳过任何确认。外部 MCP 任务默认关闭，仅在配置 `ASSISTANT_MCP_DEMO=true` 且勾选“外部 MCP 工具”时启用（与“AI 文件任务”互斥）；主进程通过 `ELECTRON_RUN_AS_NODE=1`、`shell: false` 与最小白名单环境变量（剔除 `ASSISTANT_API_KEY` 等凭据）启动内置只读演示服务 `scripts/mcp-demo-server.mjs`，将工具隔离为 `mcp__demo__runtime_info`，并依次经由首次发送确认、调用前参数审批（`approval.mcp_call`）和回传前输出审批（`approval.mcp_output`）三次原生确认（预览按完整 Unicode 与 JSON 转义边界截断至 3,200 字符）；单次输出上限 8 KiB UTF-8，stdout 非 JSON 垃圾或反向请求触发 fail-closed 立即终止子进程，任务结束在 `finally` 回收子进程。

目录授权仅在主进程内存中保存，待使用时五分钟过期，下一次文件任务消费一次；完成、失败、取消或窗口关闭后不能复用。renderer 仅收到选择状态与到期时间，用于过期后禁用按钮；不接收绝对路径，模型也不能传入 root、path 或命令。主进程始终独立验证授权。发送确认显示主机与非默认端口。勾选“多轮会话记忆”时，多轮历史仅由主进程有界内存 `SessionStore` 维护（最多保留 12 轮、单次最多附带 6 轮且不超过 8,000 字符估算预算），renderer 只能传布尔开关 `useSession` 而不能提交 `messages[]`；关闭窗口或点击“清空会话”即清空内存且不落盘。凡涉及附带历史的外发均先经原生弹窗明示轮次与字符预算，拒绝则 0 模型请求且记录 `approval_declined`；历史系统状态显式标注 `[历史采样 @ ...]` 时效警告，历史文件任务（`fileTaskRedacted: true`）与外部 MCP 任务（`mcpTaskRedacted: true`）均统一脱敏为占位文本，绝不向后续轮次泄露旧文件名、旧正文、旧目录授权或外部 MCP 参数与输出。普通单轮对话（未勾选或无历史时）保持原有发送行为。

文件查询按名称做大小写不敏感的子串匹配，不读取正文。最大深度 8、扫描 10,000 项、返回 20 条、路径显示预算 2,000 个 JSON 字符、协作式 5 秒，截断或 I/O 错误明确标记。按需正文关键字检索（`search_file_content`）只在当次目录授权内扫描有限 UTF-8 文本文件（深度 <= 6、最多扫描 50 个文件、单文件 <= 256 KiB、最多 10 条命中、单条摘要 <= 160 字符、总载荷 <= 2,400 字符、5 秒截止），跳过链接、隐藏项、敏感名、含空字节二进制与非合法 UTF-8 文件，打开后校验 `dev`/`ino` 防替换，回传前经默认取消的原生确认（3,200 字符合法 JSON/Unicode 预览截断），命中路径自动加入当前任务级 `allowedPaths`。正文摘录（`read_file_excerpt`）仅限本任务 `search_files` 或 `search_file_content` 已返回的相对路径，逐段校验非链接、非隐藏、非敏感名且仍在授权根目录内；单文件超过 1 MiB、含空字节或非有效 UTF-8 均致命拒绝，单次摘录不超过 80 行且不超过 8 KiB UTF-8 字节，弹窗预览超 3,200 字符时截断预览并注明完整回传字节数。跳过链接、隐藏项和有限的常见凭据名称，不承诺识别所有敏感信息。Windows 使用系统 PowerShell 的固定元数据脚本检查 Hidden 属性，路径经 UTF-8 JSON 标准输入传递；不可用时 fail-closed 拒绝或报告 I/O 不完整。路径检查降低逃逸风险，不保证消除文件系统并发 TOCTOU；截止不能强杀阻塞的文件系统调用。

## 已验证范围

- 75 项 Node 测试通过，涵盖前七章 68 项测试以及本章新增的 7 项测试：6 项正文检索与打包测试（`tests/retrieval-packaging.test.ts`）覆盖 `parseContentQuery` / `search_file_content` 可恢复与致命错误分层、大小写不敏感匹配与精准行号、Unicode 码点居中摘要、二进制/非 UTF-8/超 256 KiB/链接/隐藏项/敏感名跳过、5 类 `partial` 截断与中止取消、打开后 `ino` 不一致 fail-closed 0 读取、Windows 隐藏属性辅助进程异常 fail-closed、`formatContentSearchConfirmDetail` 3,200 字符合法 JSON/Unicode 预览截断，以及 `assembleReleaseBundle` 白名单打包、哈希篡改拦截、注入 `.env` 拦截与体检失败拒绝打包；1 项 Agent 集成测试（`tests/agent.test.ts`）覆盖 `search_file_content -> read_file_excerpt` 引文闭环、回传前拒绝阻断与 Trace 零泄露；同时更新 `tests/trace.test.ts` 校验 21 场景 Eval 与第 6 项实验。
- 31 项 Electron 检查通过，保留前七章 29 项并新增 2 项按需正文检索桌面检查：正文检索输出审批拒绝后 1 轮终止、0 `tool` 回传并释放目录授权；完整 `search_file_content -> allowedPaths -> read_file_excerpt` 三次原生确认、纯文本渲染（含 `<script>alert(1)</script>` 转义探针）、零泄露 Trace、新任务自动清空检索与摘录面板并捕获 `retrieval-packaging.png`。模型来自本机 HTTP 模拟服务，文件是临时合成 fixture，状态采样来自真实系统接口。
- 6 项发布前只读体检（`npm run check:preflight`）全部通过：Node.js >= 22.18.0（拒绝同号预发布版）、全部依赖精确锁定稳定版并与 `package-lock.json` 一致、`dist/` 5 个构建产物完整非空、`.env.example` 凭据留空（覆盖含词段后缀变体的敏感键）、核心第三方许可证文件存在、`ASSISTANT_API_MODE` / `ASSISTANT_STREAM` / `ASSISTANT_MCP_DEMO` 语法合法且不打印凭据。
- 可复现桌面分发包构建与验真（`npm run package:bundle` 与 `node scripts/package-bundle.mjs --verify`）通过：校验 10 个分发文件（9 份受 `SHA256SUMS.txt` 保护，含白名单 7 份运行产物、精简 `package.json` 与归集 `electron`/`openai`/`lucide` 许可的 `THIRD_PARTY_NOTICES.txt`），0 禁用文件、0 符号链接、0 本机绝对路径；并明示其为未签名分发目录布局而非已签名 `.exe` 安装器。
- 确定性离线 Eval（`scripts/eval-agent.ts`）通过 21/21 基线场景（新增正文检索定位精读闭环、触发 `partial` 后拒绝审批、跨轮会话脱敏隔离）、6 项对照实验（含第 6 项 `groundedRetrievalAndIsolation`），以及真实注入 8 类合成探针对全部 62 份原始 `TaskTrace` 与报告 JSON 的双重 0 泄露审计。
- 站点检查覆盖首页与八章（共 9 页）的本地链接、代码摘录、TOC、渐进增强交互（阅读进度条、代码/提示词复制按钮不篡改 `code[data-source]`、文末自动翻页、可聚焦滚动表与回到顶部按钮）、可见图片与 320/390/1440 宽度。
- 前七章历史基线（`472736a`、`511b72d`、`a7381b8`、`a6727d1`、`a5a7bb4`、`e508eb6`、`730e56b`）均只读通过，不覆盖历史证据；第八章 43 份快照与合成截图逐字节一致，`08-eval-report.json` 经 JSON 合法性与 `eval-agent.ts --check` 确定性核对通过。
- 中文输入法保护通过组合事件模拟检查；真实输入法仍需人工确认。
- 未调用外部真实模型或第三方线上 MCP 服务，未执行付费 API 请求。

普通状态任务最多请求模型 3 轮、执行工具 2 次；外部 MCP 任务最多请求模型 4 轮、工具尝试 3 次、工具成功 2 次（最多 2 次 MCP 成功）；AI 文件任务最多请求模型 5 轮、工具尝试 4 次、工具成功 3 次（单任务最多 2 次摘录），任务总预算 35 秒，包含等待确认。取消阻止后续动作，不能收回已经同意发送的数据。当前不提供文件打开、清理、进程关闭和项目修改，也不提供任意第三方外部 MCP 服务的配置界面。外部真实模型、不同服务商 Responses API 与 SSE 细节兼容、第三方 MCP 服务兼容性、提示注入语义影响、非 Windows 平台与真实慢盘竞态仍需单独验证。

## 关键文件

- [src/content-search.ts](src/content-search.ts)：按需受控正文关键字检索（`CONTENT_SEARCH_LIMITS`、`parseContentQuery`、`searchFileContent`、256 KiB / 50 文件 / 10 命中 / 2,400 字符 / 5 秒上限、`dev`/`ino` 防替换、严格 UTF-8 与二进制跳过、3,200 字符合法 JSON/Unicode 审批预览）。
- [scripts/package-bundle.mjs](scripts/package-bundle.mjs)：可复现白名单桌面分发打包与验真脚本（前置 6 项体检、精简 `package.json`、`THIRD_PARTY_NOTICES.txt` 许可证归集、`SHA256SUMS.txt` 与反查禁用文件/绝对路径）。
- [src/mcp-client.ts](src/mcp-client.ts)：零依赖 JSON-RPC 2.0 over stdio 客户端 `StdioMcpClient`、命名空间隔离（`validateServerId` / `namespaceMcpTool` / `validateNamespacedMcpToolName`）、`parseMcpToolList` 准入校验、`buildMinimalChildEnv` 最小白名单子进程环境、`formatMcpConfirmDetail` 安全截断预览与非 JSON 垃圾 fail-closed 回收。
- [scripts/mcp-demo-server.mjs](scripts/mcp-demo-server.mjs)：默认关闭的内置只读演示 MCP Server（协议 `2025-03-26`），仅暴露无参 `runtime_info` 工具。
- [scripts/preflight-check.mjs](scripts/preflight-check.mjs)：6 项发布前只读体检脚本（`npm run check:preflight`）。
- [src/protocol.ts](src/protocol.ts)：协议无关内部类型（`ConversationMessage` / `ToolDefinition` / `ToolCall`）、严格配置解析（`parseApiMode` / `parseStreamFlag`）、Chat/Responses 双向映射与安全流式分片组装器 `ToolCallStreamAssembler`。
- [src/model.ts](src/model.ts)：统一模型工厂 `createModel`（兼容导出 `createChatModel`），校验扩展 `mcp__` 工具命名空间与 schema，实现 Chat Completions / Responses API × 非流式 / 流式四种执行路径、中止与断流显式失败及 `TokenUsage` 归一化。
- [src/main.ts](src/main.ts)：窗口、受限 IPC、来源校验、配置加载、任务级路径白名单（`search_files` 与 `search_file_content` 联动写入 `allowedPaths`）、内置演示 MCP 进程管理（`ELECTRON_RUN_AS_NODE=1`）、有界 `TraceStore` 与 `SessionStore` 生命周期、三次原生确认。
- [src/preload.ts](src/preload.ts)：只暴露具体方法（含 `clearSession` / `getSessionState` / `getMcpState`）与包装后的事件。
- [src/session.ts](src/session.ts)：基于协议无关 `Message` 的工具配对校验、朴素切片反例、协议级原子组裁剪、有界内存 `SessionStore`、文件任务与 MCP 任务跨轮脱敏及历史采样时间戳标注。
- [src/agent.ts](src/agent.ts)：协议无关多步工具调用、前置工具配对校验、可恢复错误回传、安全流式 `delta` 透传、正文检索与 MCP 审批门禁、预算与不重叠 Span 记录。
- [src/trace.ts](src/trace.ts)：白名单脱敏 `TraceRecorder`（含 `search_file_content` / `TraceContextMeta` / `TraceProtocolMeta` / `firstChunkMs` / `mcpServerId` 校验）、双协议 `TokenUsage` 校验与有界内存 `TraceStore`。
- [src/system-status.ts](src/system-status.ts)：CPU 差值采样与内存读取。
- [src/tools.ts](src/tools.ts)：静态工具目录（含 `search_file_content`）、协议无关 `ToolDefinition` 输出、判别联合结果、参数分层解析与执行入口。
- [src/file-search.ts](src/file-search.ts)：受限文件名枚举与结构化完整性结果。
- [src/file-excerpt.ts](src/file-excerpt.ts)：受控文件正文摘录、逐段校验、有界流读取与行列截断。
- [src/file-metadata.ts](src/file-metadata.ts)：Windows 隐藏属性的固定元数据辅助进程。
- [scripts/eval-agent.ts](scripts/eval-agent.ts)：21 场景确定性离线 Eval Runner 与 6 项对照实验。
- [tests/retrieval-packaging.test.ts](tests/retrieval-packaging.test.ts)：正文检索边界、`dev`/`ino` 防替换、Windows 隐藏属性 fail-closed、3,200 字符预览与分发打包验真单元测试。
- [tests/mcp.test.ts](tests/mcp.test.ts)：MCP 命名空间、准入校验、环境变量剥离、3,200 字符预览边界、真实 stdio 演示服务与故障矩阵以及 `preflight-check` 单元测试。
- [tests/protocol.test.ts](tests/protocol.test.ts)：协议配置、双向映射、流式组装器畸形防御、本机 HTTP 4 组合 SDK 一致性与断流/取消/错误事件单元测试。
- [tests/session.test.ts](tests/session.test.ts)：工具配对、原子裁剪、会话窗口上限与跨轮隐私隔离单元测试。
- [tests/desktop.mjs](tests/desktop.mjs)：真实窗口与本机模型模拟服务及演示 MCP 子进程的 31 项集成检查。

当前源码对应第八章；前七章（`472736a`、`511b72d`、`a7381b8`、`a6727d1`、`a5a7bb4`、`e508eb6`、`730e56b`）源码快照、报告与截图均已冻结并只读核对。`scripts/replay-chapter.ts` 从第一章历史文本快照在内存编译，`scripts/snapshot-chapter-02.mjs` 至 `scripts/snapshot-chapter-07.mjs` 只读校验各自冻结哈希。修改第八章源码并重跑桌面检查后，可执行 `node scripts/snapshot-chapter-08.mjs` 更新第八章 43 份快照和合成截图，再用 `--check` 核对；不会覆盖前七章。

依赖通过 npm 安装，未复制第三方产品代码或界面素材。Electron、OpenAI SDK、Lucide 等核心依赖的许可证文件已纳入 `check:preflight` 与 `THIRD_PARTY_NOTICES.txt` 自动归集；制作正式签名安装包时仍应完成代码签名并随包保留全部直接与传递依赖许可证及分发义务；本篇分镜图为独立绘制。