# 用 AI 从零开发属于你自己的电脑助手

跟着编程 Agent，从查询一次内存开始，做出自己的桌面助手，再沿着实际代码理解工具调用与 Agent 优化。

可以先跟着做出功能，也可以停下来深挖原理。当前支持 CPU/内存只读采集，以及一次授权目录内的文件名查找。查找默认不调用模型；AI 文件任务分别确认首次发送与文件名回传。后续再讨论上下文、任务规划、评测和优化；每章交代自己的起点，可以单独阅读。

## 阅读入口

- [系列目录](docs/index.html)
- [第一章：先让助手查一次内存](docs/01-computer-status.html)
- [第二章：找文件，先把权限说清楚](docs/02-file-search.html)
- [源码说明](source/README.md)

两章包含分步需求、代码讲解和实际测试截图。第一章快照保持独立历史基线，当前源码已进入第二章。已验证真实 CPU/内存采集、合成文件查找、模拟模型调用与桌面授权流程；没有调用外部真实模型或付费 API，也没有正式安装包。

## 本地运行

需要 Node.js 22.18 或以上。在仓库根目录运行：

```powershell
npm --prefix source ci
npm --prefix source run typecheck
npm --prefix source test
npm --prefix source run test:desktop
node source/scripts/replay-chapter.ts
node source/scripts/snapshot-chapter-02.mjs --check
node source/tests/site.mjs
npm --prefix source start
```

先使用“状态采集”或选择练习目录后“本地查找”，无需模型凭据。模型配置、发送的数据及可能费用见[源码说明](source/README.md)。文件查找只枚举名称与元数据，不读取正文、不修改文件；敏感名过滤是有限防线，结果达到限制会标记不完整。

## 项目结构

```text
ai-computer-assistant/
    README.md
    docs/
        index.html
        01-computer-status.html
        02-file-search.html
        assets/
        code/
    source/
        README.md
        package.json
        src/
        tests/
```

`docs/` 是直接维护的 HTML 阅读站，`source/` 保存应用代码及测试。当前不维护文章的 Markdown 副本，也不需要文档构建。

## 预览与 GitHub Pages

本地直接在浏览器打开 [系列首页](docs/index.html)，无需安装文档依赖或启动服务器。

发布到 GitHub 后，在仓库 **Settings → Pages** 中选择 **Deploy from a branch**，选择实际发布分支和 **/docs** 目录。页面和图片使用相对链接，可用于项目站点路径；不需要 Markdown 转换或自定义 Actions 构建。

是否可以启用 Pages、站点的访问范围，取决于账号方案和组织设置；仓库私有不等于站点私有。这里仅提供可发布的站点文件，不代表已经部署上线。

静态站点只展示教程，不运行 Electron，也不会查询访问者的电脑状态。