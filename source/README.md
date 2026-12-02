# AI 电脑助手源码

TypeScript + Electron 只读电脑助手：CPU/内存采集，以及一次授权目录内的文件名查找。可直接本地查找，也可在两次原生发送确认后交给模型组织查询和回答。相关讲解见[第一章](../docs/01-computer-status.html)和[第二章](../docs/02-file-search.html)。

## 运行

需要 Node.js 22.18 或以上版本；本次使用 Node.js 26.13.0 验证。主要依赖锁定为 Electron 45.2.1、TypeScript 7.0.2、OpenAI SDK 7.50.0、esbuild 0.28.2、Playwright 1.64.1 和 Lucide 1.68.0。

在本目录运行：

```powershell
npm ci
npm run typecheck
npm test
npm run check:system
npm run test:desktop
node scripts/replay-chapter.ts
node scripts/snapshot-chapter-02.mjs --check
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

文件查询按名称做大小写不敏感的子串匹配，不读取正文。最大深度 8、扫描 10,000 项、返回 20 条、路径显示预算 2,000 个 JSON 字符、协作式 5 秒，截断或 I/O 错误明确标记。结果数量和显示预算用于限制原生确认框篇幅。跳过链接、隐藏项和有限的常见凭据名称，不承诺识别所有敏感信息。Windows 使用系统 PowerShell 的固定元数据脚本检查 Hidden 属性，路径经 UTF-8 JSON 标准输入传递；不可用时明确报告 I/O 不完整。路径检查降低逃逸风险，不保证消除文件系统并发 TOCTOU；截止不能强杀阻塞的文件系统调用。

## 已验证范围

- 17 项 Node 测试通过，包含合成目录的枚举、过滤、五类预算、错误、取消、工具循环及 Windows 元数据辅助进程的故障清理。
- 16 项 Electron 检查通过，保留原 9 项并增加一次授权、两次审批、重入、过期、窗口关闭与文件 UI。模型来自本机 HTTP 模拟服务，文件是临时合成 fixture，状态采样来自真实系统接口。
- 站点检查覆盖首页、两章的本地链接、代码摘录、TOC、图片与 320/390/1440 宽度。
- 第一章冻结 Agent 回放与既有 trace 的 UTF-8/LF hash 和字段一致，校验不写第一章文件。
- 中文输入法保护通过组合事件模拟检查；真实输入法仍需人工确认。
- 未调用外部真实模型，未执行付费 API 请求。

最多请求模型三轮、执行工具两次，任务总预算 35 秒，包含等待确认。取消阻止后续动作，不能收回已经同意发送的数据。当前不提供正文搜索、文件打开、清理、进程关闭和项目修改。外部真实模型、非 Windows 平台与真实慢盘竞态仍需单独验证。

## 关键文件

- [src/main.ts](src/main.ts)：窗口、受限 IPC、来源校验和任务生命周期。
- [src/preload.ts](src/preload.ts)：只暴露具体方法与包装后的事件。
- [src/model.ts](src/model.ts)：Chat Completions 模型适配。
- [src/agent.ts](src/agent.ts)：工具调用、历史回传与预算。
- [src/system-status.ts](src/system-status.ts)：CPU 差值采样与内存读取。
- [src/tools.ts](src/tools.ts)：静态工具目录、schema、参数解析与执行入口。
- [src/file-search.ts](src/file-search.ts)：受限文件名枚举与结构化完整性结果。
- [src/file-metadata.ts](src/file-metadata.ts)：Windows 隐藏属性的固定元数据辅助进程。
- [tests/desktop.mjs](tests/desktop.mjs)：真实窗口与本机模型模拟服务的集成检查。

当前源码已进入第二章；第一章源码与实验冻结在 `472736a` 阶段。`scripts/replay-chapter.ts` 从历史文本快照在内存编译，不验证新 Agent 冒充旧基线。修改本章源码并重跑桌面检查后，可执行 `node scripts/snapshot-chapter-02.mjs` 更新第二章快照和合成截图，再用 `--check` 核对；不会覆盖第一章。

依赖通过 npm 安装，未复制第三方产品代码或界面素材。Electron、OpenAI SDK、Lucide 等依赖的许可证与分发义务应在制作安装包时一并保留和核对；本篇分镜图为独立绘制。