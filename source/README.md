# AI 电脑助手源码

TypeScript + Electron 只读电脑助手：CPU/内存采集、一次授权目录内的文件名查找、本任务搜索命中路径的受控 UTF-8 文件正文摘录、白名单脱敏结构化 Trace 与离线确定性 Eval Harness、主进程有界内存多轮上下文管理（工具配对原子裁剪、跨轮文件任务隐私隔离、历史状态时间戳标注与附带历史原生确认），以及协议无关内部模型下的 OpenAI Chat Completions / Responses API 双协议适配与安全流式缓冲。可直接本地查找，也可在逐次原生发送确认后交给模型完成多步查找、摘录与回答。相关讲解见[第一章](../docs/01-computer-status.html)、[第二章](../docs/02-file-search.html)、[第三章](../docs/03-file-excerpt.html)、[第四章](../docs/04-trace-eval.html)、[第五章](../docs/05-context-memory.html)和[第六章](../docs/06-protocol-streaming.html)。

## 运行

需要 Node.js 22.18 或以上版本；本次使用 Node.js 26.13.0 验证。主要依赖锁定为 Electron 45.2.1、TypeScript 7.0.2、OpenAI SDK 7.50.0、esbuild 0.28.2、Playwright 1.64.1 和 Lucide 1.68.0。

在本目录运行：

```powershell
npm ci
npm run typecheck
npm test
npm run check:system
npm run test:desktop
node scripts/eval-agent.ts
node scripts/eval-agent.ts --check
node scripts/replay-chapter.ts
node scripts/snapshot-chapter-02.mjs --check
node scripts/snapshot-chapter-03.mjs --check
node scripts/snapshot-chapter-04.mjs --check
node scripts/snapshot-chapter-05.mjs --check
node scripts/snapshot-chapter-06.mjs --check
node tests/site.mjs
npm start
```

Electron 首次启动可能需要下载对应平台的运行组件。`dist/` 是构建产物；当前运行的是开发项目，尚未制作正式安装包。

## 模型配置

将 `.env.example` 中的字段配置到本地 `.env`，然后启动应用。配置只在后台读取，环境变量优先于配置文件；修改后重启应用。

| 字段 | 含义 |
| --- | --- |
| ASSISTANT_MODEL | 服务实际可用、支持对应协议函数调用的模型 ID。 |
| ASSISTANT_BASE_URL | 默认 OpenAI 接口，也可指向经过确认的兼容服务。远程必须使用 HTTPS，本机允许 HTTP。 |
| ASSISTANT_API_KEY | 云端服务凭据；本机无鉴权服务可留空。 |
| ASSISTANT_API_MODE | 协议模式：`chat`（默认，`/v1/chat/completions`）或 `responses`（`/v1/responses`）。传入其他值直接以 `config_error` 快速失败，不静默回退。 |
| ASSISTANT_STREAM | 安全流式接收开关：`false` / `0`（默认，非流式）或 `true` / `1`（流式）。传入其他值直接以 `config_error` 快速失败。 |

开发助手的订阅不自动授予本应用 API 权限。不同服务商对 Chat Completions 与 Responses API 的字段支持存在差异，切换协议或开启流式前应确认目标服务支持对应接口。开启流式时，程序对每轮模型输出做安全缓冲：工具轮次的前导草稿在确认含 `tool_calls` 后立即丢弃，仅最终无工具回答轮确认完整结束后才通过 `delta` 事件发出并收敛为单条纯文本气泡；观测面板中的 `首块 N ms`（`firstChunkMs`）记录上游首块到达耗时，不代表零延迟首字渲染。不要提交 `.env` 或把密钥贴进聊天。

没有模型配置时，可直接使用“状态采集”，或选择练习目录后点击“本地查找”。这两条路径不调用模型。AI 文件任务使用任务输入框，需勾选“AI 文件任务”并重新选择一次范围；主进程依次确认目标服务（同时展示主机、本机/网络属性、协议模式与流式状态）、输入与工具说明，以及即将回传的相对路径和正文摘录。默认取消，本机模型与 Responses/流式组合均不跳过任何确认。

目录授权仅在主进程内存中保存，待使用时五分钟过期，下一次文件任务消费一次；完成、失败、取消或窗口关闭后不能复用。renderer 仅收到选择状态与到期时间，用于过期后禁用按钮；不接收绝对路径，模型也不能传入 root、path 或命令。主进程始终独立验证授权。发送确认显示主机与非默认端口。勾选“多轮会话记忆”时，多轮历史仅由主进程有界内存 `SessionStore` 维护（最多保留 12 轮、单次最多附带 6 轮且不超过 8,000 字符估算预算），renderer 只能传布尔开关 `useSession` 而不能提交 `messages[]`；关闭窗口或点击“清空会话”即清空内存且不落盘。凡涉及附带历史的外发均先经原生弹窗明示轮次与字符预算，拒绝则 0 模型请求且记录 `approval_declined`；历史系统状态显式标注 `[历史采样 @ ...]` 时效警告，历史文件任务统一脱敏为占位文本，绝不向后续轮次泄露旧文件名、旧正文或旧目录授权。普通单轮对话（未勾选或无历史时）保持原有发送行为。

文件查询按名称做大小写不敏感的子串匹配，不读取正文。最大深度 8、扫描 10,000 项、返回 20 条、路径显示预算 2,000 个 JSON 字符、协作式 5 秒，截断或 I/O 错误明确标记。正文摘录（`read_file_excerpt`）仅限本任务 `search_files` 已返回的相对路径，逐段校验非链接、非隐藏、非敏感名且仍在授权根目录内；单文件超过 1 MiB、含空字节或非有效 UTF-8 均致命拒绝，单次摘录不超过 80 行且不超过 8 KiB UTF-8 字节，弹窗预览超 3,200 字符时截断预览并注明完整回传字节数。跳过链接、隐藏项和有限的常见凭据名称，不承诺识别所有敏感信息。Windows 使用系统 PowerShell 的固定元数据脚本检查 Hidden 属性，路径经 UTF-8 JSON 标准输入传递；不可用时 fail-closed 拒绝或报告 I/O 不完整。路径检查降低逃逸风险，不保证消除文件系统并发 TOCTOU；截止不能强杀阻塞的文件系统调用。

## 已验证范围

- 55 项 Node 测试通过，涵盖前五章 46 项测试以及本章新增的 9 项测试：8 项协议与流式测试（`tests/protocol.test.ts`）覆盖 `parseApiMode` / `parseStreamFlag` 配置快速失败不回退、协议无关消息与工具向 Chat Completions / Responses API 的双向映射与非法角色拒绝、`ToolCallStreamAssembler` 双协议分片组装与 64 KiB UTF-8 上限/冲突 ID 与名称/跨槽重复 ID/Responses 结束事件参数不一致防御、本机 HTTP 4 种 SDK 组合（`chat` / `responses` × 非流式 / 流式）多步文件摘录与审批一致性、半途断流/缺终止事件/`response.failed`/`response.incomplete`/`error`/`finish_reason=length` 显式失败、异常 Chat `finish_reason` 矛盾流（如 `tool_calls` 无工具槽或 `stop` 含工具槽）0 次 `onDelta` 派发、流中 `AbortSignal` 取消并验证服务端在 1 秒内收到连接关闭、流式拒答，以及流式合法帧中的 `INVALID_JSON` 可恢复自纠 vs 畸形帧 0 重试阻断；1 项文件摘录句柄同一性测试（`tests/file-excerpt.test.ts`）覆盖打开前后 `dev`/`ino` 不一致时致命拒绝并关闭句柄；同时在 `tests/trace.test.ts` 校验 `TaskTrace.protocol` 与 `firstChunkMs` 白名单脱敏及 15 场景 Eval 确定性。
- 26 项 Electron 检查通过，保留前五章 24 项并新增 2 项协议与流式检查：在 `ASSISTANT_API_MODE=responses` 与 `ASSISTANT_STREAM=true` 下完成多步文件查找与正文摘录（3 次原生确认框均展示 `host` / 协议模式 / 流式状态、工具轮前导草稿不上屏、收敛为单条纯文本气泡、右侧观测面板展示 `协议：responses · 流式` 与每轮 `首块 N ms` 且 0 敏感泄露），以及半途断流以 `model_error` 显式失败且不残留半截已完成气泡、非法 `ASSISTANT_API_MODE` / `ASSISTANT_STREAM` 环境变量 0 请求快速失败。模型来自本机 HTTP 模拟服务，文件是临时合成 fixture，状态采样来自真实系统接口。
- 确定性离线 Eval（`scripts/eval-agent.ts`）通过 15/15 基线场景（含多轮追问、跨轮文件隐私隔离、协议级原子裁剪、Responses 一致性、流式工具轮前导草稿不上屏与经生产流终态校验的流式截断显式失败）、4 项对照实验（受控退化 2 项生产回归 + 1 项评测断言自检、可控时钟延迟归因与部分 `usage` 缺失边界、朴素切片 vs 原子裁剪对比、双协议映射与安全流式缓冲/断流/畸形防御对比），以及真实注入 5 类合成探针对原始 `TaskTrace` 数组与报告 JSON 的双重 0 泄露审计。
- 站点检查覆盖首页与六章（共 7 页）的本地链接、代码摘录、TOC、图片与 320/390/1440 宽度。
- 第一章冻结 Agent 回放（`472736a`）、第二章冻结快照校验（`511b72d`）、第三章冻结快照校验（`a7381b8`）、第四章冻结快照校验（`a6727d1`）与第五章冻结快照校验（`a5a7bb4`）均只读通过，不覆盖历史证据；第六章 34 份快照与合成截图逐字节一致，`06-eval-report.json` 经 JSON 合法性与 `eval-agent.ts --check` 确定性核对通过。
- 中文输入法保护通过组合事件模拟检查；真实输入法仍需人工确认。
- 未调用外部真实模型，未执行付费 API 请求。

普通状态任务最多请求模型 3 轮、执行工具 2 次；AI 文件任务最多请求模型 5 轮、工具尝试 4 次、工具成功 3 次（单任务最多 2 次摘录），任务总预算 35 秒，包含等待确认。取消阻止后续动作，不能收回已经同意发送的数据。当前不提供文件打开、清理、进程关闭和项目修改。外部真实模型、不同服务商 Responses API 与 SSE 细节兼容、提示注入语义影响、非 Windows 平台与真实慢盘竞态仍需单独验证。

## 关键文件

- [src/protocol.ts](src/protocol.ts)：协议无关内部类型（`ConversationMessage` / `ToolDefinition` / `ToolCall`）、严格配置解析（`parseApiMode` / `parseStreamFlag`）、Chat/Responses 双向映射与安全流式分片组装器 `ToolCallStreamAssembler`。
- [src/model.ts](src/model.ts)：统一模型工厂 `createModel`（兼容导出 `createChatModel`），实现 Chat Completions / Responses API × 非流式 / 流式四种执行路径、中止与断流显式失败及 `TokenUsage` 归一化。
- [src/main.ts](src/main.ts)：窗口、受限 IPC、来源校验、配置加载、任务级路径白名单、有界 `TraceStore` 与 `SessionStore` 生命周期、标明协议与流式状态的原生确认。
- [src/preload.ts](src/preload.ts)：只暴露具体方法（含 `clearSession` / `getSessionState`）与包装后的事件。
- [src/session.ts](src/session.ts)：基于协议无关 `Message` 的工具配对校验、朴素切片反例、协议级原子组裁剪、有界内存 `SessionStore`、文件任务脱敏与历史采样时间戳标注。
- [src/agent.ts](src/agent.ts)：协议无关多步工具调用、前置工具配对校验、可恢复错误回传、安全流式 `delta` 透传、统一审批、预算与不重叠 Span 记录。
- [src/trace.ts](src/trace.ts)：白名单脱敏 `TraceRecorder`（含 `TraceContextMeta` / `TraceProtocolMeta` / `firstChunkMs` 校验）、双协议 `TokenUsage` 校验与有界内存 `TraceStore`。
- [src/system-status.ts](src/system-status.ts)：CPU 差值采样与内存读取。
- [src/tools.ts](src/tools.ts)：静态工具目录、协议无关 `ToolDefinition` 输出、判别联合结果、参数分层解析与执行入口。
- [src/file-search.ts](src/file-search.ts)：受限文件名枚举与结构化完整性结果。
- [src/file-excerpt.ts](src/file-excerpt.ts)：受控文件正文摘录、逐段校验、有界流读取与行列截断。
- [src/file-metadata.ts](src/file-metadata.ts)：Windows 隐藏属性的固定元数据辅助进程。
- [scripts/eval-agent.ts](scripts/eval-agent.ts)：15 场景确定性离线 Eval Runner 与 4 项对照实验。
- [tests/protocol.test.ts](tests/protocol.test.ts)：协议配置、双向映射、流式组装器畸形防御、本机 HTTP 4 组合 SDK 一致性与断流/取消/错误事件单元测试。
- [tests/session.test.ts](tests/session.test.ts)：工具配对、原子裁剪、会话窗口上限与跨轮隐私隔离单元测试。
- [tests/desktop.mjs](tests/desktop.mjs)：真实窗口与本机模型模拟服务的 26 项集成检查。

当前源码已进入第六章；第一章（`472736a`）、第二章（`511b72d`）、第三章（`a7381b8`）、第四章（`a6727d1`）与第五章（`a5a7bb4`）源码快照、报告与截图均已冻结并只读核对。`scripts/replay-chapter.ts` 从第一章历史文本快照在内存编译，`scripts/snapshot-chapter-02.mjs`、`scripts/snapshot-chapter-03.mjs`、`scripts/snapshot-chapter-04.mjs` 与 `scripts/snapshot-chapter-05.mjs` 只读校验各自冻结哈希。修改第六章源码并重跑桌面检查后，可执行 `node scripts/snapshot-chapter-06.mjs` 更新第六章 34 份快照和合成截图，再用 `--check` 核对；不会覆盖前五章。

依赖通过 npm 安装，未复制第三方产品代码或界面素材。Electron、OpenAI SDK、Lucide 等依赖的许可证与分发义务应在制作安装包时一并保留和核对；本篇分镜图为独立绘制。