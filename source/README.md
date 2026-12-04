# AI 电脑助手源码

TypeScript + Electron 只读电脑助手：CPU/内存采集、一次授权目录内的文件名查找、本任务搜索命中路径的受控 UTF-8 文件正文摘录，以及白名单脱敏结构化 Trace、不重叠分阶段耗时与 Token 归因和离线确定性 Eval Harness。可直接本地查找，也可在逐次原生发送确认后交给模型完成多步查找、摘录与回答。相关讲解见[第一章](../docs/01-computer-status.html)、[第二章](../docs/02-file-search.html)、[第三章](../docs/03-file-excerpt.html)和[第四章](../docs/04-trace-eval.html)。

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
node tests/site.mjs
npm start
```

Electron 首次启动可能需要下载对应平台的运行组件。`dist/` 是构建产物；当前运行的是开发项目，尚未制作正式安装包。

## 模型配置

将 `.env.example` 中的字段配置到本地 `.env`，然后启动应用。配置只在后台读取，环境变量优先于配置文件；修改后重启应用。

| 字段 | 含义 |
| --- | --- |
| ASSISTANT_MODEL | 服务实际可用、支持 Chat Completions 函数调用的模型 ID。 |
| ASSISTANT_BASE_URL | 默认 OpenAI 接口，也可指向经过确认的兼容服务。远程必须使用 HTTPS，本机允许 HTTP。 |
| ASSISTANT_API_KEY | 云端服务凭据；本机无鉴权服务可留空。 |

开发助手的订阅不自动授予本应用 API 权限。需 Responses API 的模型不能只换名字接入，需要实现对应适配。不要提交 `.env` 或把密钥贴进聊天。

没有模型配置时，可直接使用“状态采集”，或选择练习目录后点击“本地查找”。这两条路径不调用模型。AI 文件任务使用任务输入框，需勾选“AI 文件任务”并重新选择一次范围；主进程依次确认目标服务、输入与工具说明，以及即将回传的相对路径。默认取消，本机模型也不跳过确认。

目录授权仅在主进程内存中保存，待使用时五分钟过期，下一次文件任务消费一次；完成、失败、取消或窗口关闭后不能复用。renderer 仅收到选择状态与到期时间，用于过期后禁用按钮；不接收绝对路径，模型也不能传入 root、path 或命令。主进程始终独立验证授权。发送确认显示主机与非默认端口。普通状态对话保持原有发送行为，会向配置的服务发送问题和采样指标。

文件查询按名称做大小写不敏感的子串匹配，不读取正文。最大深度 8、扫描 10,000 项、返回 20 条、路径显示预算 2,000 个 JSON 字符、协作式 5 秒，截断或 I/O 错误明确标记。正文摘录（`read_file_excerpt`）仅限本任务 `search_files` 已返回的相对路径，逐段校验非链接、非隐藏、非敏感名且仍在授权根目录内；单文件超过 1 MiB、含空字节或非有效 UTF-8 均致命拒绝，单次摘录不超过 80 行且不超过 8 KiB UTF-8 字节，弹窗预览超 3,200 字符时截断预览并注明完整回传字节数。跳过链接、隐藏项和有限的常见凭据名称，不承诺识别所有敏感信息。Windows 使用系统 PowerShell 的固定元数据脚本检查 Hidden 属性，路径经 UTF-8 JSON 标准输入传递；不可用时 fail-closed 拒绝或报告 I/O 不完整。路径检查降低逃逸风险，不保证消除文件系统并发 TOCTOU；截止不能强杀阻塞的文件系统调用。

## 已验证范围

- 37 项 Node 测试通过，包含合成目录的枚举、过滤、五类预算、受控正文摘录切片/截断/打开后增长与句柄关闭/JSON 安全预览截断、多步工具链、上下文隔离、可恢复错误自纠、致命越权拦截、提示注入白名单拦截、3 次成功工具上限、Windows 元数据辅助进程故障清理，以及 `TraceRecorder` 单调时间轴（含亚毫秒不重叠）计时、多轮 `TokenUsage` 诚实聚合、`TraceStore` 有界环形淘汰、白名单脱敏与离线 Eval 确定性验证。
- 20 项 Electron 检查通过，保留原 19 项并增加观测摘要面板、分阶段耗时、有/无 `usage` 展示、进行中与非文件任务旧结果清空、拒绝/超时/模型拒绝 `stopReason` 映射及 `TaskResult.trace` 脱敏断言。模型来自本机 HTTP 模拟服务，文件是临时合成 fixture，状态采样来自真实系统接口。
- 确定性离线 Eval（`scripts/eval-agent.ts`）通过 9/9 基线场景、受控对照实验（2 项生产控制流回归 + 1 项评测断言自检）、可控时钟延迟归因与部分 `usage` 缺失实验，以及 5 类合成探针 0 泄露审计。
- 站点检查覆盖首页与四章的本地链接、代码摘录、TOC、图片与 320/390/1440 宽度。
- 第一章冻结 Agent 回放（`472736a`）、第二章冻结快照校验（`511b72d`）与第三章冻结快照校验（`a7381b8`）均只读通过，不覆盖历史证据；第四章 27 份快照、Eval 报告与合成截图逐字节一致。
- 中文输入法保护通过组合事件模拟检查；真实输入法仍需人工确认。
- 未调用外部真实模型，未执行付费 API 请求。

普通状态任务最多请求模型 3 轮、执行工具 2 次；AI 文件任务最多请求模型 5 轮、工具尝试 4 次、工具成功 3 次（单任务最多 2 次摘录），任务总预算 35 秒，包含等待确认。取消阻止后续动作，不能收回已经同意发送的数据。当前不提供文件打开、清理、进程关闭和项目修改。外部真实模型、提示注入语义影响、非 Windows 平台与真实慢盘竞态仍需单独验证。

## 关键文件

- [src/main.ts](src/main.ts)：窗口、受限 IPC、来源校验、任务级路径白名单、有界 `TraceStore` 和任务生命周期。
- [src/preload.ts](src/preload.ts)：只暴露具体方法与包装后的事件。
- [src/model.ts](src/model.ts)：Chat Completions 模型适配，透传 `finishReason` 与校验后的 `usage`。
- [src/agent.ts](src/agent.ts)：多步工具调用、可恢复错误回传、统一审批、预算与不重叠 Span 记录。
- [src/trace.ts](src/trace.ts)：白名单脱敏 `TraceRecorder`、`TokenUsage` 校验与有界内存 `TraceStore`。
- [src/system-status.ts](src/system-status.ts)：CPU 差值采样与内存读取。
- [src/tools.ts](src/tools.ts)：静态工具目录、判别联合输出、schema、参数分层解析与执行入口。
- [src/file-search.ts](src/file-search.ts)：受限文件名枚举与结构化完整性结果。
- [src/file-excerpt.ts](src/file-excerpt.ts)：受控文件正文摘录、逐段校验、有界流读取与行列截断。
- [src/file-metadata.ts](src/file-metadata.ts)：Windows 隐藏属性的固定元数据辅助进程。
- [scripts/eval-agent.ts](scripts/eval-agent.ts)：9 场景确定性离线 Eval Runner 与两项对照实验。
- [tests/desktop.mjs](tests/desktop.mjs)：真实窗口与本机模型模拟服务的集成检查。

当前源码已进入第四章；第一章（`472736a`）、第二章（`511b72d`）与第三章（`a7381b8`）源码快照与截图均已冻结并只读核对。`scripts/replay-chapter.ts` 从第一章历史文本快照在内存编译，`scripts/snapshot-chapter-02.mjs` 与 `scripts/snapshot-chapter-03.mjs` 只读校验各自冻结哈希。修改第四章源码并重跑桌面检查后，可执行 `node scripts/snapshot-chapter-04.mjs` 更新第四章快照和合成截图，再用 `--check` 核对；不会覆盖前三章。

依赖通过 npm 安装，未复制第三方产品代码或界面素材。Electron、OpenAI SDK、Lucide 等依赖的许可证与分发义务应在制作安装包时一并保留和核对；本篇分镜图为独立绘制。