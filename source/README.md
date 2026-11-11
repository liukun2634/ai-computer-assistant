# AI 电脑助手源码

第一章的可运行实现：TypeScript + Electron 窗口、官方模型 SDK、受控工具循环，以及 CPU/内存只读采集。相关讲解见 [第一章：先让助手查一次内存](https://liukun2634.github.io/ai-computer-assistant/01-computer-status.html)。

## 运行

需要 Node.js 22.18 或以上版本；本次使用 Node.js 26.13.0 验证。主要依赖锁定为 Electron 45.2.1、TypeScript 7.0.2、OpenAI SDK 7.50.0、esbuild 0.28.2、Playwright 1.64.1 和 Lucide 1.68.0。

在本目录运行：

```powershell
npm ci
npm run typecheck
npm test
npm run check:system
npm run test:desktop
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

没有模型配置时，可点击“状态采集”直接检查只读工具；自然语言发送会明确提示配置缺失，不会静默伪装成模型已完成任务。

## 已验证范围

- 12 项工具及控制流程测试通过。
- 9 项实际 Electron 检查通过，模型响应来自本机 HTTP 测试服务，采样来自真实系统接口。
- 单独的实时采集检查通过，仅打印检查结论，不记录本机指标。
- 中文输入法保护通过组合事件模拟检查；真实输入法仍需人工确认。
- 未调用外部真实模型，未执行付费 API 请求。

最多请求模型三轮、执行工具两次，任务总超时 35 秒。取消会停止后续动作。只读工具不接受命令或路径，不提供清理、进程关闭、文件搜索和项目修改能力。

## 关键文件

- [src/main.ts](src/main.ts)：窗口、受限 IPC、来源校验和任务生命周期。
- [src/preload.ts](src/preload.ts)：只暴露具体方法与包装后的事件。
- [src/model.ts](src/model.ts)：Chat Completions 模型适配。
- [src/agent.ts](src/agent.ts)：工具调用、历史回传与预算。
- [src/system-status.ts](src/system-status.ts)：CPU 差值采样与内存读取。
- [tests/desktop.mjs](tests/desktop.mjs)：真实窗口与本机模型模拟服务的集成检查。

依赖通过 npm 安装，未复制第三方产品代码或界面素材。Electron、OpenAI SDK、Lucide 等依赖的许可证与分发义务应在制作安装包时一并保留和核对；本篇分镜图为独立绘制。