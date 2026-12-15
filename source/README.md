# AI 电脑助手源码

TypeScript + Electron 只读电脑助手源码（当前对应第八章完整主线），围绕真实工程痛点逐章实现：

- **本地只读能力**：CPU/内存采集、单次授权目录内的文件名查找（`search_files`）、按需正文关键字检索（`search_file_content`）与本任务命中路径的受控 UTF-8 摘录（`read_file_excerpt`）。
- **观测与多轮治理**：白名单脱敏结构化 Trace、21 场景离线确定性 Eval Harness、主进程有界内存多轮上下文管理（工具配对原子裁剪、跨轮隐私隔离、历史采样时间戳标注与附带历史原生确认）。
- **协议、外部工具与交付**：协议无关内部模型下的 OpenAI Chat Completions / Responses API 双协议适配与安全流式缓冲、零依赖 JSON-RPC 2.0 over stdio 外部 MCP 客户端隔离治理（默认关闭内置只读演示服务）、6 项发布前只读体检，以及可复现白名单桌面分发打包与许可证归集（`package:bundle`）。

配套分章讲解见：[第一章](../docs/01-computer-status.html)、[第二章](../docs/02-file-search.html)、[第三章](../docs/03-file-excerpt.html)、[第四章](../docs/04-trace-eval.html)、[第五章](../docs/05-context-memory.html)、[第六章](../docs/06-protocol-streaming.html)、[第七章](../docs/07-mcp-and-ops.html)、[第八章](../docs/08-retrieval-packaging.html)。

## 快速运行

环境要求：**Node.js 22.18 或以上**（本次使用 Node.js 26.13.0 验证）。主要依赖精确锁定为 Electron 45.2.1、TypeScript 7.0.2、OpenAI SDK 7.50.0、esbuild 0.28.2、Playwright 1.64.1 与 Lucide 1.68.0。

在本目录（`source/`）启动应用：

```powershell
npm ci
npm start
```

<details>
<summary>完整验证、打包与 8 章快照回归命令</summary>

```powershell
npm run typecheck
npm run build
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
```

</details>

> 说明：Electron 首次安装可能需要下载平台运行组件。`dist/` 为构建产物；`release/ai-computer-assistant-0.1.0-bundle/` 是 `npm run package:bundle` 生成的未签名可复现分发目录结构（含精简 `package.json`、`THIRD_PARTY_NOTICES.txt` 与 `SHA256SUMS.txt`），并非代码签名的 Windows `.exe` 安装器。`snapshot-chapter-08.mjs --check` 会逐字节比对 100% 缩放基线截图，高分屏（如 125%/150% DPI）下 `test:desktop` 截图像素字节数随缩放比变化属预期现象。

## 模型与功能配置

将 `.env.example` 中的字段复制到本地 `.env` 后重启应用。配置仅在主进程读取，环境变量优先于 `.env`；**切勿提交 `.env` 或把密钥贴进聊天窗口**。

| 字段 | 含义与合法值 |
| --- | --- |
| `ASSISTANT_MODEL` | 目标服务实际可用、支持对应协议函数调用的模型 ID。 |
| `ASSISTANT_BASE_URL` | 默认 OpenAI 接口，也可指向已确认的兼容服务。远程必须使用 HTTPS，本机允许 HTTP。 |
| `ASSISTANT_API_KEY` | 云端服务凭据；本机无鉴权服务可留空。 |
| `ASSISTANT_API_MODE` | 协议模式：`chat`（默认，`/v1/chat/completions`）或 `responses`（`/v1/responses`）。非法值以 `config_error` 快速失败，不静默回退。 |
| `ASSISTANT_STREAM` | 安全流式接收：`false` / `0`（默认，非流式）或 `true` / `1`（流式）。非法值快速失败。 |
| `ASSISTANT_MCP_DEMO` | 内置只读演示 MCP 服务：`false` / `0`（默认关闭）或 `true` / `1`（仅启用只读演示工具 `runtime_info`）。非法值快速失败。 |

> **注意**：编程助手的订阅不会自动授予本应用 API 额度；不同服务商对 Chat Completions 与 Responses API 字段的支持存在差异，切换前请确认目标服务兼容。开启流式时程序按轮做安全缓冲：含 `tool_calls` 的轮次会丢弃前导草稿，仅最终纯文本轮完整结束后通过 `delta` 输出并收敛为单条气泡；观测面板中的 `首块 N ms`（`firstChunkMs`）记录上游首块到达耗时，不代表零延迟首字渲染。

## 安全边界与交互机制

### 无模型本地路径
未配置模型时，可直接使用 **“状态采集”** 或选择练习目录后点击 **“本地查找”**，两条路径均不调用模型、不外发数据。

### 授权与三级原生审批（默认取消）
- **一次性目录授权**：仅保存在主进程内存中，待使用时 5 分钟过期，下一次文件任务消费一次即释放；完成、失败、取消或关窗后不可复用。renderer 仅拿到选择状态与到期时间，不接触绝对路径；模型也不能传入 `root`、`path` 或命令。本机模型与 Responses/流式组合均不跳过任何确认。
- **AI 文件任务**：勾选“AI 文件任务”并重新选择目录，主进程依次确认目标服务（含主机、非默认端口、本机/网络标记、协议模式与流式状态）、输入与工具说明，以及即将回传的相对路径、正文检索片段或正文摘录。
- **外部 MCP 任务（与 AI 文件任务互斥）**：默认关闭，仅在 `ASSISTANT_MCP_DEMO=true` 且勾选“外部 MCP 工具”时启用。主进程通过 `ELECTRON_RUN_AS_NODE=1`、`shell: false` 与最小白名单环境变量（剔除 `ASSISTANT_API_KEY` 等凭据）启动内置演示服务 `scripts/mcp-demo-server.mjs`，隔离为 `mcp__demo__runtime_info`，依次经由首次发送确认、调用前参数审批（`approval.mcp_call`）与回传前输出审批（`approval.mcp_output`）三次原生确认（预览按完整 Unicode 与 JSON 转义边界截断至 3,200 字符）。单次输出上限 8 KiB UTF-8；stdout 非 JSON 垃圾或反向请求触发 fail-closed 立即终止子进程，任务结束在 `finally` 回收。

### 多轮上下文与跨轮隐私隔离
- 勾选“多轮会话记忆”后，历史仅由主进程有界内存 `SessionStore` 维护（最多保留 12 轮、单次最多附带 6 轮且 ≤ 8,000 字符估算预算），renderer 只能传布尔值 `useSession`，不能提交 `messages[]`；关窗或点击“清空会话”即清空内存且不落盘。
- 凡附带历史的外发均先经原生弹窗明示轮次与字符预算，拒绝则 0 模型请求并记 `approval_declined`；普通单轮对话保持原有行为。
- 历史系统状态显式标注 `[历史采样 @ ...]` 时效警告；历史文件任务（`fileTaskRedacted: true`）与外部 MCP 任务（`mcpTaskRedacted: true`）统一脱敏为占位文本，绝不向后续轮次泄露旧文件名、旧正文、旧目录授权或 MCP 参数与输出。

### 检索、摘录与任务预算上限

| 能力 | 硬上限与防线 |
| --- | --- |
| 文件名查找（`search_files`） | 大小写不敏感子串匹配，不读正文；深度 ≤ 8、扫描 ≤ 10,000 项、返回 ≤ 20 条、路径显示预算 ≤ 2,000 JSON 字符、协作式 5 秒。 |
| 按需正文检索（`search_file_content`） | 仅扫当前授权目录 UTF-8 文本：深度 ≤ 6、≤ 50 文件、单文件 ≤ 256 KiB、≤ 10 条命中、单条摘要 ≤ 160 字符、总载荷 ≤ 2,400 字符、5 秒截止；跳过链接/隐藏项/敏感名/含空字节二进制/非合法 UTF-8，打开后校验 `dev`/`ino` 防替换；命中路径自动加入当前任务 `allowedPaths`。 |
| 正文摘录（`read_file_excerpt`） | 仅限本任务已命中的相对路径，逐段校验非链接/非隐藏/非敏感名且在授权根目录内；单文件 > 1 MiB、含空字节或非有效 UTF-8 致命拒绝；单次 ≤ 80 行且 ≤ 8 KiB UTF-8；弹窗预览超 3,200 字符安全截断并注明完整字节数。 |
| 任务执行预算 | 状态任务：≤ 3 轮模型 / 2 次工具；MCP 任务：≤ 4 轮模型 / 3 次尝试 / 2 次成功；AI 文件任务：≤ 5 轮模型 / 4 次尝试 / 3 次成功（≤ 2 次摘录）；总预算均 35 秒（含等待确认）。 |

> **诚实边界**：跳过链接、隐藏项（Windows 通过系统 PowerShell 固定元数据脚本经 UTF-8 JSON stdin 检查 Hidden 属性，不可用时 fail-closed）与常见凭据名只是有限防线，不承诺识别所有敏感内容；路径检查降低逃逸风险，但不保证消除文件系统并发 TOCTOU；5 秒截止无法强杀阻塞的系统调用；取消只能阻止后续步骤，无法收回已同意发送的数据。

## 已验证范围

- **75 项 Node 单元测试**：覆盖前七章 68 项及第八章新增 7 项（`tests/retrieval-packaging.test.ts` 6 项覆盖 `parseContentQuery`/`search_file_content` 分层错误、大小写匹配与精准行号、Unicode 居中摘要、跳过策略、5 类 `partial` 与中止、`ino` 变化 fail-closed、Windows Hidden 异常 fail-closed、3,200 字符预览与 `assembleReleaseBundle` 白名单/防篡改/体检门禁；`tests/agent.test.ts` 1 项覆盖引文闭环与零泄露；`tests/trace.test.ts` 校验 21 场景 Eval）。
- **31 项 Electron 桌面检查**：保留前七章 29 项并新增 2 项（正文检索审批拒绝 1 轮终止并释放授权；完整 `search_file_content -> allowedPaths -> read_file_excerpt` 三次确认、纯文本转义探针渲染、零泄露 Trace 与面板重置，捕获 `retrieval-packaging.png`）。模型来自本机 HTTP 模拟服务，文件为合成 fixture，状态来自真实系统接口。
- **6 项发布前只读体检（`npm run check:preflight`）**：Node.js ≥ 22.18.0（拒绝同号预发布版）、依赖精确锁定稳定版并与 `package-lock.json` 一致、`dist/` 5 份构建产物完整非空、`.env.example` 凭据留空（含词段后缀变体）、核心第三方许可证存在、环境变量语法合法且不回显密钥。
- **可复现分发包构建与验真（`package:bundle` / `--verify`）**：校验 10 个分发文件（9 份受 `SHA256SUMS.txt` 保护，含白名单 7 份运行产物、精简 `package.json` 与归集 `electron`/`openai`/`lucide` 许可的 `THIRD_PARTY_NOTICES.txt`），0 禁用文件、0 符号链接、0 本机绝对路径。
- **确定性离线 Eval（`scripts/eval-agent.ts`）**：21/21 基线场景、6 项对照实验（含 `groundedRetrievalAndIsolation`），以及 8 类合成探针对全部 62 份原始 `TaskTrace` 与报告 JSON 的双重 0 泄露审计。
- **静态站点检查（`tests/site.mjs`）**：覆盖首页与八章共 9 页的本地链接、代码摘录、TOC、渐进增强交互、可见图片与 320 / 390 / 1440 三宽度布局。
- **8 章快照一致性**：前七章冻结基线（`472736a` 至 `730e56b`）均只读校验通过；第八章 43 份快照与合成截图逐字节一致，`08-eval-report.json` 经 JSON 合法性与 `--check` 核对通过。
- **未覆盖项**：中文输入法保护通过组合事件模拟检查，真实输入法需人工确认；未调用外部真实模型、付费 API 或第三方线上 MCP 服务；非 Windows 平台、提示注入语义影响及真实慢盘竞态仍需单独验证。当前不提供文件打开、清理、进程关闭、项目修改或任意第三方 MCP 配置界面。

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

依赖通过 npm 安装，未复制第三方产品代码或界面素材。Electron、OpenAI SDK、Lucide 等核心依赖的许可证文件已纳入 `check:preflight` 与 `THIRD_PARTY_NOTICES.txt` 自动归集；制作正式签名安装包时仍应完成代码签名并随包保留全部直接与传递依赖许可证及分发义务。