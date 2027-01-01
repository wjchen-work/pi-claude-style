# AGENTS.md

本文件为在本仓库中工作的编码代理提供指引。除非用户明确要求例外，**所有后续代码实现都必须符合 Pi 的设计哲学与本文约束**。

## 项目概述

`pi-claude-style` 是一个 Pi（`@earendil-works/pi-coding-agent`）扩展包，为 Pi 带来 Claude Code 风格的交互体验。本包是纯 TypeScript，由 Pi 通过 [jiti](https://github.com/unjs/jiti) 直接加载，**没有构建步骤**。

当前功能模块：

| 模块 | 位置 | 说明 |
|---|---|---|
| 斜杠指令 | `extensions/commands/` | `registerCommand` 入口：`/btw`、`/exit`、`/tasks`（`/bashes`） |
| 任务与工具 | `extensions/tools/tasks/` | 通用 TaskManager + TaskImplementation 分层、`local_bash` 任务类型（替换内置 `bash` 工具）与 `TaskOutput` / `TaskStop` |
| 询问工具 | `extensions/tools/ask-user-question/` | `AskUserQuestion` 工具：选择题对话框、多选、Markdown 预览/备注与 RPC 降级 |
| 待办工具 | `extensions/tools/todo-write/` | `TodoWrite` 工具：分支状态重建、任务列表渲染与编辑器上方待办小组件 |
| 工具调用/结果渲染 | `extensions/tools/tool-style/` | 通过 `pi.registerToolRenderer()` 全局接管工具行渲染 |
| 思考内容展示 | `extensions/rendering/thinking.ts` | 仅显示最后一次思考链，`∴ Thinking…` 标题，尾部 5 行滚动，结束后停留 30 秒 |
| Markdown 转换分发 | `extensions/rendering/markdown.ts` | 扩展只有一个 Markdown transformer，按 `messageType` 分发 |
| 公共能力 | `extensions/shared/` | 跨功能符号、键位、文本与 UI 安全操作 |
| 主题 | `themes/*.json` | Claude Code 风格深/浅色与 ANSI 16 色主题 |

## 常用命令

```bash
npm install
npm run check      # tsc --noEmit && eslint .（提交前必须通过）
npm run lint       # eslint .
npm run lint:fix   # eslint . --fix
```

本地加载/验证：`pi --extension ./index.ts`，或在 Pi 内 `/reload`（注意观察 reload 后是否出现重复注册、定时器泄漏或原型链重复包裹）。

## 代码结构与编码约定

- `index.ts` 必须保持“薄入口”：只按角色调用 `registerCommands(pi)` / `registerTools(pi)` / `registerRendering(pi)`，不写功能逻辑。
- 代码按**角色（注册方式/功能定位）**归目录，新增功能先判断它属于哪类：
  - `extensions/commands/`：所有 `pi.registerCommand` 指令，指令专属逻辑与 UI 跟随指令目录（如 `btw/`）。
  - `extensions/tools/`：所有 `pi.registerTool` 工具与工具渲染（`tool-style/`）；任务框架与任务类型在 `tools/tasks/`（`local-shell/` 为 `local_bash` 任务类型）。
  - `extensions/rendering/`：非工具渲染（思考内容展示、Markdown 转换分发）。
  - `extensions/shared/`：跨功能公共能力（符号、键位、文本、UI 安全操作）。
  - 跨角色共用的领域逻辑跟随主角色目录并导出给另一角色复用（参考 `tools/tasks/runtime.ts` 供 `/tasks` 与任务工具共用）。
- 各角色目录导出自己的入口（`commands/index.ts`、`tools/index.ts`、`rendering/index.ts`），新功能在对应角色入口登记。
- 相对导入显式带 `.ts` 扩展名（`allowImportingTsExtensions`）；仅类型导入使用 `import type`。
- TypeScript `strict: true`；ESLint 规则：2 空格缩进、必须有分号、`{ foo }` 花括号内侧空格、`const`/`let`/`var` 前后空格、最多连续 2 个空行、允许未使用的函数参数（`args: "none"`）。以 `npm run check` 为准。
- 注释解释 **为什么**（尤其是兼容 Pi 行为的 workaround），不要复述代码。
- 文件头用块注释概括该模块的职责与对应的 Claude Code 行为来源（沿用现有模块风格）。

## Pi 设计哲学（硬性要求）

Pi 是“最小化、可扩展的 agent harness”——**适配 Pi，而不是改造 Pi**。实现扩展时遵循以下原则：

### 1. 优先使用 Pi 的公开扩展点，不修改/复制 Pi 核心

- 通过 `ExtensionAPI` 注册能力：`registerTool()`、`registerCommand()`、`registerShortcut()`、`registerToolRenderer()`、`registerMarkdownTransformer()`、`registerMessageRenderer()`、`pi.on(...)` 生命周期事件等。
- 纯渲染需求优先用 `pi.registerToolRenderer()`（参考 `tools/tool-style/`），不要为了换外观而重新注册内置工具、丢弃 Pi 原有的执行逻辑。
- 只有确实无法通过公开 API 达成时才允许 patch 宿主原型（如 `rendering/thinking.ts` 对 `AssistantMessageComponent.prototype` 的处理），并且必须：
  - 使用 `Symbol.for("pi-claude-style.<name>")` 作为跨 `/reload` 的幂等标记，避免重复包裹；
  - 保存并恢复/转发原有行为；
  - 写明为什么必须 patch、为什么不能用公开 API。
- 不要维护 Pi 核心代码的副本，也不要假设 Pi 内部实现细节会稳定（除已明确记录原因的 patch 点）。

### 2. 遵循 Pi 的扩展加载与打包模型

- **无构建步骤**：源码直接以 `.ts` 被加载，不要引入需要编译产物的流程；`package.json` 的 `pi.extensions` / `pi.themes` 保持有效。
- Pi 宿主提供的包（`@earendil-works/pi-*`、`typebox`）只能出现在 `peerDependencies`（`"*"`），**禁止**放进 `dependencies` 或打包副本，否则会产生重复类/注册表。
- 新增运行时第三方依赖才放入 `dependencies`；工具参数 schema 使用 `typebox` 的 JSON Schema 子集，超出部分在 `execute()` 内校验。
- `/reload` 会重新导入扩展模块但保留宿主进程状态：模块级变量会重置，因此涉及宿主角色的状态/补丁必须可重复初始化、可清理（参考 `rendering/thinking.ts`、`tools/tasks/manager.ts`）。

### 3. 入口与功能解耦

- 每个功能模块自包含注册逻辑；跨功能共享的转换器集中分发（如 `markdown.ts`），避免多个扩展各自争抢同一扩展点。
- 模块间共享的类型/工具放到对应角色目录（如 `tools/tool-style/types.ts`、`tools/tasks/types.ts`、`shared/`），不要制造全局杂项文件。

### 4. TUI 必须使用 Pi 的组件、主题和键位系统

- 优先使用 `ctx.ui`（`select` / `confirm` / `input` / `editor` / `notify` / `setStatus` / `setWidget` / `custom`）和 `@earendil-works/pi-tui` 的内置组件，不要自建第二套终端渲染器。
- 自定义组件的 `render(width)` 返回的每一行必须适配 `width`；宽度计算一律用 `visibleWidth()` / `truncateToWidth()` / `sliceByColumn()` / `wrapTextWithAnsi()`，不要用 `string.length`。
- `render()` 返回的数组视为只读，不要原地修改；按 width/内容缓存，状态变化或主题变化时在 `invalidate()` 清缓存并调用 `tui.requestRender()`。
- 颜色一律使用注入的 `theme` 语义 token（`theme.fg` / `theme.bg` / `theme.style` / `theme.colors` / `getMarkdownTheme()`），禁止硬编码 ANSI 颜色；确保在深色、浅色、256 色、16 色（`*-ansi`）主题下都可用。
- 键盘处理使用 `matchesKey()` / `Key` 及注入的 `KeybindingsManager`，不要硬编码或绕过用户键位配置；所有交互必须提供键盘路径。
- 包含输入框且有光标的组件必须实现 `Focusable` 并向子组件传播 `focused`（保证 IME 候选框位置正确）。
- 默认视图保持紧凑，通过展开/独立界面展示细节；流式渲染时复用组件并缓存（参考 `ToolCallLine`、`ToolResultBlock`）。

### 5. 尊重 Pi 的会话树模型与生命周期

- Pi 会话是树：状态必须从当前活动分支重建（`ctx.sessionManager.getBranch()`），不要假设线性对话历史；分支切换（`session_tree`）、压缩（`session_compact`）、会话开始/关闭都要正确响应。
- 持久化只使用 Pi 的机制：`pi.appendEntry()` 写自定义条目（不进入模型上下文）、`pi.sendMessage()` 发送消息；读取状态时不要写日志。
- 所有会话级资源（进程、定时器、监听器、等待队列）必须在 `session_shutdown`（覆盖 `quit` / `new` / `resume` / `fork` / `reload`）时清理；后台任务属于会话，关闭时杀掉进程树并落盘终态（参考 `tools/tasks/manager.ts`）。
- 定时器使用后清理；后台定时器考虑 `unref()` 避免阻止退出。
- 状态更新涉及 UI 时捕获上下文失效异常（会话切换后旧 `ctx` 可能失效）。

### 6. 遵循 Pi 的工具与消息约定

- 模型可见输出遵循 Pi 约定：尾部截断（2000 行 / 50KB）、超限时写临时文件并给出路径、必要时提供匹配的 `structuredContent`。
- 工具结果尽量提供结构化 `details` 以便渲染器使用，不要把仅供 UI 使用的状态塞进模型文本。
- 生成 Markdown/文本输出时保持与 Pi 一致的语义与格式，不要破坏 Pi 的提示缓存或消息结构（如 `/btw` 需裁掉末尾未完成的工具调用）。
- 工具参数 schema 使用 TypeBox 并写清 `description`；模式支持的字段与实际执行逻辑一致。

### 7. 兼容所有运行模式

- 交互 UI 功能在 `ctx.mode !== "tui"`（print / JSON / RPC）时给出明确提示或优雅降级，不要假设总有终端 UI。
- `ctx.ui.*` 在非交互模式下可能不可用或抛错，需要 `try/catch` 或模式判断；功能的核心逻辑不应依赖 UI。

### 8. 错误处理与稳健性

- 面向用户的错误用 `ctx.ui.notify(..., "error" | "warning")`；面向模型的错误返回带错误信息的 tool result，不要抛未捕获异常导致会话中断。
- 进程/文件等资源操作失败时保证状态一致（参考 `tools/tasks/manager.ts` 的 `settleTask` / `persist` 容错）。
- 不要静默吞掉可能影响状态一致性的错误；对预期内的关闭/上下文失效场景可加注释说明为何忽略。

### 9. 性能与渲染

- 渲染运行在交互主路径上：按内容与宽度记忆化计算结果（参考 `memoBy`、`formatThinkingMarkdown` 缓存），并在 `invalidate()` 清理。
- 高频流式更新避免重复构建组件和重复解析；扫描大数组时优先从尾部快速路径开始（参考 `getLastThinkingRun`）。

## 提交前检查清单

1. `npm run check` 通过（TypeScript 严格检查 + ESLint）。
2. 新增/修改功能经 `pi --extension ./index.ts` 或 `/reload` 手动验证；重复 `/reload` 不产生重复注册、重复渲染、定时器/进程泄漏。
3. 检查所有新增 UI 在窄终端、宽字符、深/浅色及 ANSI 主题下的表现；非 TUI 模式不崩溃。
4. 检查 `session_start` / `session_tree` / `session_compact` / `session_shutdown` 的生命周期处理是否完整。
5. 更新 `README.md` 与 `README.zh-CN.md`（功能描述与目录结构保持一致）。

## 搜索与文件操作规范

- 文本搜索一律使用 `rg`，禁止 `grep` / `find` / `ls -R` / `tree`。
- 列文件用 `rg --files`，列目录用 `fd . -t d`；按文件名查找用 `rg --files | rg "pattern"`。
- 仅在 `rg` / `fd` 不可用时才回退，并在命令中注明原因。
