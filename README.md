# 用 AI 从零开发属于你自己的电脑助手

跟着编程 Agent，从查询一次内存开始，做出自己的桌面助手，再沿着实际代码理解工具调用与 Agent 优化。

可以先跟着做出功能，也可以停下来深挖原理。全系列共 8 章，当前已完结全部主线：支持 CPU/内存只读采集、一次授权目录内的文件名查找、受控按需正文关键字检索（`search_file_content`）与命中文件精读摘录（`read_file_excerpt`）引文闭环、白名单脱敏 Trace 与 21 场景离线确定性 Eval、主进程内存多轮上下文管理（工具配对原子裁剪、跨轮隐私隔离、历史状态时间戳标注与附带历史发送前原生确认）、协议无关内部模型下的 OpenAI Chat Completions / Responses API 双协议适配与安全流式缓冲（`ASSISTANT_API_MODE` / `ASSISTANT_STREAM`）、零依赖 JSON-RPC 2.0 over stdio 的外部 MCP 客户端隔离治理（默认关闭内置只读演示服务 `ASSISTANT_MCP_DEMO=false`）与 6 项发布前只读体检（`check:preflight`），以及白名单桌面分发打包、第三方许可证归集与防篡改校验（`package:bundle` / `--verify`）。本地查找默认不调用模型；AI 文件任务与外部 MCP 任务互斥并分别经三次原生确认。每章交代自己的起点与验证边界，可以单独阅读。

## 阅读入口

- [系列目录](docs/index.html)
- [第一章：先让助手查一次内存](docs/01-computer-status.html)
- [第二章：找文件，先把权限说清楚](docs/02-file-search.html)
- [第三章：读一小段正文，学会多步与自纠](docs/03-file-excerpt.html)
- [第四章：让每次调用可观测、可回归评测](docs/04-trace-eval.html)
- [第五章：多轮上下文与记忆管理](docs/05-context-memory.html)
- [第六章：协议适配与流式响应](docs/06-protocol-streaming.html)
- [第七章：MCP 外部工具与交付运维](docs/07-mcp-and-ops.html)
- [第八章：按需正文检索与桌面分发打包](docs/08-retrieval-packaging.html)
- [源码说明](source/README.md)

八章包含分步需求、代码讲解和实际测试截图；文档站采用纯本地中文阅读排版与轻量渐进增强交互（阅读进度条、代码/提示词一键复制、文末章节翻页与响应式目录），零外部字体或 CDN 依赖。前七章快照（`472736a`、`511b72d`、`a7381b8`、`a6727d1`、`a5a7bb4`、`e508eb6`、`730e56b`）均保持独立只读冻结基线，当前源码对应第八章。已验证 75 项 Node 单元测试、31 项 Electron 桌面检查、6 项交付前只读体检、10 文件可复现分发包校验、21 场景确定性离线 Eval（含 6 项对照实验与 8 类探针 62 份原始 Trace 0 泄露审计）、真实 CPU/内存采集、合成文件名查找/按需正文检索与受控正文摘录、可恢复错误自纠、多轮上下文原子裁剪与跨轮隐私隔离、本机 HTTP 4 种协议/流式组合 SDK 一致性与断流/取消处理，以及内置只读演示 MCP 子进程握手、故障 fail-closed 回收与三次原生审批；没有调用外部真实模型、付费 API 或第三方线上 MCP 服务，分发包为可复现未签名目录结构，不是已签名 `.exe` 安装器。

## 本地运行

需要 Node.js 22.18 或以上。在仓库根目录运行：

```powershell
npm --prefix source ci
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
npm --prefix source start
```

先使用“状态采集”或选择练习目录后“本地查找”，无需模型凭据。模型与开关配置（含 `ASSISTANT_API_MODE=chat|responses`、`ASSISTANT_STREAM=false|true` 与默认关闭的 `ASSISTANT_MCP_DEMO=false|true`）、发送的数据及可能费用见[源码说明](source/README.md)。文件名查找只枚举名称与元数据，按需正文检索仅扫描有限 UTF-8 文本文件（深度 <= 6、最多 50 文件、单文件 <= 256 KiB、最多 10 条命中、2,400 字符载荷、5 秒截止），正文摘录只读本任务搜索或正文检索已命中的有限 UTF-8 行区间（单文件 <= 1 MiB，单次 <= 80 行且 <= 8 KiB），不修改文件；内置演示 MCP 服务仅提供只读 `runtime_info` 工具且默认关闭；敏感名过滤是有限防线，结果达到限制会标记不完整或已截断。

## 项目结构

```text
ai-computer-assistant/
    README.md
    docs/
        index.html
        01-computer-status.html
        02-file-search.html
        03-file-excerpt.html
        04-trace-eval.html
        05-context-memory.html
        06-protocol-streaming.html
        07-mcp-and-ops.html
        08-retrieval-packaging.html
        assets/
        code/
    source/
        README.md
        package.json
        src/
        scripts/
        tests/
```

`docs/` 是直接维护的 HTML 阅读站，`source/` 保存应用代码及测试。当前不维护文章的 Markdown 副本，也不需要文档构建。

## 预览与 GitHub Pages

本地直接在浏览器打开 [系列首页](docs/index.html)，无需安装文档依赖或启动服务器。

发布到 GitHub 后，在仓库 **Settings → Pages** 中选择 **Deploy from a branch**，选择实际发布分支和 **/docs** 目录。页面和图片使用相对链接，可用于项目站点路径；不需要 Markdown 转换或自定义 Actions 构建。

是否可以启用 Pages、站点的访问范围，取决于账号方案和组织设置；仓库私有不等于站点私有。这里仅提供可发布的站点文件，不代表已经部署上线。

静态站点只展示教程，不运行 Electron，也不会查询访问者的电脑状态。