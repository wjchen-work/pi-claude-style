<div align="center">

# pi-claude-style

[English](./README.md) · [简体中文](./README.zh-CN.md)

**为 pi 带来 Claude Code 风格的交互体验。**

[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)
[![pi-package](https://img.shields.io/badge/pi--package-pi--claude--style-7c3aed)](https://pi.dev/packages)
![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178c6?logo=typescript&logoColor=white)
![No build step](https://img.shields.io/badge/build-none-success)

</div>

---

> 🚧 开发中。

## 功能

- **Claude Code 风格思考内容展示** —— 展开时显示 `∴ Thinking…` 标题，内容缩进两格；
  隐藏时显示 `∴ Thinking（当前快捷键 to expand）`。思考内容只在流式输出时显示，
  思考块结束后立即隐藏（对应 Claude Code transcript 模式的
  `hideInTranscript` 行为）。显隐仍由 pi 自带的
  `hideThinkingBlock` 配置（`Ctrl+T`）控制。
- **Claude Code 风格工具展示** —— 所有工具都不再使用 pi 用背景色标识成功/失败的外壳：
  内置工具（`read`、`bash`、`powershell`、`edit`、`write`、`grep`、`find`、`ls`）、
  `codemode`、MCP 工具、pi 的工具搜索与 MCP 资源工具，以及其他没有自定义渲染的工具。
  工具调用显示 `●` 圆点（执行中为暗色、成功为绿色、失败为红色）加
  `● Tool(args)`；结果使用 `  ⎿  ` 前缀，并复刻 Claude Code 的摘要文案
  （`Read 42 lines`、`Added 2 lines, removed 1 line`、
  `Wrote 10 lines to foo.ts`、`Found 3 files`、`(No output)`）、彩色 diff，
  折叠输出时以暗色 `… +N lines (ctrl+e to expand)` 提示展开。读取 `SKILL.md` 时
  按 Claude Code 的 Skill 工具样式显示 `● Skill(名称)` 和
  `  ⎿  Successfully loaded skill`（执行中显示 `Initializing…`）。MCP 工具显示为
  `server/tool`；`codemode` 显示脚本预览、嵌套工具调用（折叠时也列出最近几次调用，
  嵌套 `read` 读取 `SKILL.md` 时显示为 `Skill(名称)` 并追加
  `Successfully loaded skill`）与耗时摘要；通用工具以 `key: value` 摘要参数。
  其他扩展自带渲染器的工具保持其原有样式。
- **Claude Code 风格用户消息展示** —— 用户发送的消息前显示暗色 `❯ ` 指针；
  `ultrathink` 关键字逐字符以彩虹色高亮；超过 10,000 字符的长消息折叠为
  首尾预览并显示 `… +N lines …` 提示，与 Claude Code 的 `UserPromptMessage`
  一致。

## 📦 安装

需要 pi 1.0.1 及以上版本（依赖 `pi.registerToolRenderer()`）。

```bash
# 通过 HTTPS 从公共仓库安装（推荐）
pi install https://github.com/wjchen-work/pi-claude-style

# 项目级配置（而非用户全局）
pi install -l https://github.com/wjchen-work/pi-claude-style

# 从本地 checkout 安装（开发时常用）
pi install /absolute/path/to/pi-claude-style
```

装好后，在 pi 里执行 `/reload`。本包是纯 TypeScript，pi 通过
[jiti](https://github.com/unjs/jiti) 直接加载，**不需要构建步骤**。

<details>
<summary><strong>其它加载方式</strong>（一次性、符号链接）</summary>

<br>

**一次性，不安装：**

```bash
pi --extension ./index.ts
```

**项目级符号链接（开发）：**

```bash
ln -s "$(pwd)" /path/to/your/project/.pi/extensions/pi-claude-style
```

**全局符号链接：**

```bash
ln -s "$(pwd)" ~/.pi/agent/extensions/pi-claude-style
```

</details>

---

## 🛠️ 开发

```bash
npm install
npm run check      # tsc --noEmit && eslint .
npm run lint       # eslint .
npm run lint:fix   # eslint . --fix
```

### 目录结构

```
.
├── index.ts          # 扩展入口（registerTool / registerCommand / pi.on）
└── src/              # 功能实现（按需添加）
    ├── markdown.ts   # 共享 Markdown 转换器分发
    ├── thinking.ts   # Claude Code 风格思考内容展示
    ├── user-style.ts # Claude Code 风格用户消息展示
    └── tool-style/   # Claude Code 风格工具调用/结果渲染
```

---

## 📄 许可

MIT
