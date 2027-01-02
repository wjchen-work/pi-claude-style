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

- **Claude Code 风格思考内容展示** —— 只显示最后一次思考：`∴ Thinking…` 标题下
  缩进两格展示思考内容，并滚动保留最后 5 行，避免长思考链撑满屏幕；助手消息结束后
  再保留 30 秒后隐藏。pi 的 `hideThinkingBlock` 配置（`Ctrl+T`）用于在展开内容与折叠占位
  之间切换；两种形态都只显示最后一次思考，并同样在结束后 30 秒隐藏。
- **Claude Code 风格工具展示** —— 所有工具都不再使用 pi 用背景色标识成功/失败的外壳：
  内置工具（`read`、`bash`、`powershell`、`edit`、`write`、`grep`、`find`、`ls`）、
  `codemode`、MCP 工具、pi 的工具搜索与 MCP 资源工具，以及其他没有自定义渲染的工具。
  工具调用显示 `●` 圆点（执行中为暗色、成功为绿色、失败为红色）加
  `● Tool(args)`；结果使用 `  ⎿  ` 前缀，并复刻 Claude Code 的摘要文案
  （`Read 42 lines`、`Added 2 lines, removed 1 line`、
  `Wrote 10 lines to foo.ts`、`Found 3 files`、`(No output)`）、彩色 diff，
  折叠输出时以暗色 `… +N lines (ctrl+e to expand)` 提示展开。读取 `SKILL.md` 时
  按 Claude Code 的 Skill 工具样式显示 `● Skill(名称)` 和
  `  ⎿  Successfully loaded skill`（执行中显示 `Initializing…`）。Bash 调用折叠时
  优先显示模型给出的 `description` 或命令首行 `# 注释`（展开显示完整命令），
  `sed -i` 编辑按 `Update(路径)` 显示；空输出区分 `Done`、`(No output)` 与退出码
  语义（如 `No matches found`），图片输出显示
  `[Image data detected and sent to the model]`，read/search/list 命令折叠为一行摘要
  （`Read 42 lines`、`Searched 12 lines`、`Listed 8 entries`）。MCP 工具显示为
  `server/tool`；`codemode` 显示脚本预览、嵌套工具调用（折叠时也列出最近几次调用，
  嵌套 `read` 读取 `SKILL.md` 时显示为 `Skill(名称)` 并追加
  `Successfully loaded skill`）与耗时摘要；通用工具以 `key: value` 摘要参数。
  其他扩展自带渲染器的工具保持其原有样式。
- **Claude Code 风格后台任务** —— 参照 Claude Code 的任务分层拆分为公共任务框架
  （任务 ID、状态持久化与分支重建、完成/停滞通知、等待与停止）和按类型接入的任务实现
  （`TaskImplementation`），目前内置 `local_bash` 任务类型：替换内置 `bash` 工具，支持
  `run_in_background` 与 `description` 参数，后台命令立即返回任务 ID 和输出文件路径，
  完成时以纯文本消息通知模型。`bash` 工具沿用 Claude Code 的命令语义：
  `grep`/`rg`、`diff`、`find`、`test` 的退出码 1 不算错误并在 details 中给出解释，
  成功且本应无输出的命令标记为 `Done`，data-URI 图片输出作为图片内容块返回，
  前导 `sleep N`（N ≥ 2）会被拒绝并提示使用后台运行，后台结果文案区分显式后台、
  超时转入后台与用户手动转入后台。新增通用 `TaskOutput`（读取任意后台任务输出，可选阻塞
  等待完成）、`TaskStop`（终止后台任务；兼容已弃用的 `shell_id` 参数）与 `/tasks`
  （别名 `/bashes`，列出并管理任务）命令。
  运行中的命令遵循 Pi 的生命周期：前台命令超时后转入后台继续运行，
  而中断工具调用（Esc 或 steering）会停止命令并杀掉其进程树；
  `Ctrl+Shift+B` 可把运行中的前台命令转入后台（通过 pi 注册快捷键，运行 2 秒后显示提示）。
  流式进度每 500ms 更新一次并携带已运行时间与超时；命令在转入后台的瞬间结束时
  由工具调用直接返回结果并抑制重复的完成通知。
  进程树只会被 `TaskStop`、`/tasks stop` 或会话关闭（`quit`、`new`、`resume`、`fork`、
  `reload`）终止；任务属于当前会话，状态从当前会话分支重建。
  后台命令超过 45 秒无输出且尾部疑似交互式提示时会发送停滞提醒；模型可见输出遵循 Pi
  的约定（2000 行 / 50KB 尾部截断、临时文件路径、匹配的 `structuredContent`），
  日志文件上限 5GB（超出后停止落盘而不杀进程）。
- **Claude Code 风格 `AskUserQuestion` 工具** —— 注册 `AskUserQuestion` 工具，让模型在
  执行过程中向用户询问 1-4 个选择题（每题 2-4 个选项，支持可选 `multiSelect`
  与 Markdown `preview`）。TUI 对话框复刻 Claude Code 的提问界面：顶部问题标签与
  Submit 确认页、选项描述、始终提供的 “Other” 自定义输入、多选切换、并排 Markdown
  预览与备注，Esc 取消。非 TUI 但支持对话框的模式（RPC）降级为依次调用
  `select` / `input`，print/JSON 模式返回明确错误。答案以
  `User has answered your questions: ...` 返回模型；对话记录中按 Claude Code 风格
  显示 `User answered Claude's questions:` 结果。
- **Claude Code 风格 `TodoWrite` 工具** —— 注册 `TodoWrite` 工具管理当前会话的结构化
  待办列表（`content`、`status` 的 pending/in_progress/completed、`activeForm`），
  完整沿用 Claude Code 的参数结构、提示词与“全部完成即清空”语义。状态从当前会话分支
  重建（工具 details 中保存 `oldTodos` / `newTodos`），支持 `/tree` 切换、恢复与
  reload。工具结果以带状态符号的紧凑任务列表渲染，编辑器上方的小组件在列表非空时
  显示当前待办。
- **Claude Code 风格 `/btw` 侧边提问** —— 通过 `/btw <问题>` 在当前对话基础上
  向当前模型提出一个快速问题，不打断主对话，也不会写入对话记录。答案显示在
  编辑器上方：`/btw <问题>` 标题、加载时的旋转动画与 `Answering...`、Markdown
  渲染；上下方向键滚动答案，空格、回车或 Esc 关闭。提问时会裁掉末尾未完成的
  工具调用，因此主代理执行任务期间也可以使用；请求复用当前会话的提示缓存参数。
- **Claude Code 风格 `WebFetch` 工具** —— 注册 `WebFetch` 工具（`url`、`prompt`），
  移植自 Claude Code 的 `WebFetchTool`：URL 校验与 HTTP→HTTPS 升级、手动同主机重定向
  （跨主机重定向返回给模型并提示重新请求）、HTML→Markdown 转换、二进制响应保存到临时
  文件、15 分钟自动清理缓存，以及用当前会话模型做一次隔离的补全调用以应用 `prompt`
  （无可用模型时回退为截断后的 Markdown）。结果按 `● WebFetch(url)` 与
  `Received 12.3KB (200 OK)` 渲染，展开时显示提取结果。为防 SSRF，拒绝环回/内网地址、
  带凭据 URL 与单标签主机名。
- **Claude Code 风格权限/只读保护** —— 通过 `tool_call` 钩子为 `bash`/`powershell`
  （含本包的 `local_bash` 替换工具）强制会话权限模式：`ask`（默认，确认所有非只读
  命令）、`read-only`（阻止非只读命令）、`accept-edits`（自动允许 Claude Code 的
  文件系统编辑命令：`mkdir`、`touch`、`rm`、`rmdir`、`mv`、`cp`、`sed`）、`bypass`。
  只读判定 fail-closed，移植自 Claude Code 的 `readOnlyValidation` /
  `readOnlyCommandValidation`（精选命令与参数白名单、`git`/`gh` 只读子命令，禁止 shell
  展开/通配符/命令替换/写文件重定向）。破坏性模式警告（`git reset --hard`、
  `git push --force`、`rm -rf`、`DROP TABLE`、`kubectl delete`、`terraform destroy` 等）、
  危险删除路径检查（根目录、家目录、根目录一级子目录、盘符根）、写入路径检查
  （git 内部路径、凭据路径、工作目录之外）与 Windows UNC 路径检测均取自 Claude Code 的
  Bash 校验器，在确认对话框中展示（即使在 `accept-edits` 下也会要求确认）。
  非预批准域名的 `WebFetch` 每会话确认一次；shell 命令在会话内确认一次后，相同命令
  （去除首尾空白后完全一致）不再重复询问；`read-only` 模式允许只读的 `WebFetch`。
  使用 `/permissions` 查看或切换模式（`/permissions ask`、`read-only`、`accept-edits`、
  `bypass`）；模式持久化在当前会话分支上并在非 `ask` 时显示于状态栏。print/JSON 等
  非交互模式下 `ask` 保持 pi 默认行为，显式限制模式在无法弹窗时失败关闭。
- **Claude Code 主题配色** —— 随包提供四套 pi 主题：`claude-code-dark`、
  `claude-code-light`、`claude-code-dark-ansi`、`claude-code-light-ansi`。
  真彩色与 256 色终端使用常规主题，16 色终端使用对应的 `*-ansi` 主题
  （对应 Claude Code 的 `dark-ansi` / `light-ansi`）。配色覆盖品牌橙、
  权限/建议蓝紫、成功/错误/警告语义色、用户消息背景、diff 颜色与语法高亮。

## 主题配色

在 pi 的 `/settings` → **Theme** 中选择主题。需要跟随终端明暗自动切换时，
可配置主题对 `claude-code-light/claude-code-dark`。

| 主题 | 明暗 | 终端 |
|---|---|---|
| `claude-code-dark` | 深色 | truecolor / 256 色 |
| `claude-code-light` | 浅色 | truecolor / 256 色 |
| `claude-code-dark-ansi` | 深色 | 16 色 |
| `claude-code-light-ansi` | 浅色 | 16 色 |

深色与浅色调色板取自 Claude Code 自身的主题定义（品牌 `claude` 橙、
`suggestion` / `permission` 蓝紫、`success`、`error`、`warning`、
用户消息与选区背景、diff 颜色及语法高亮角色）。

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
├── index.ts          # 扩展入口（按角色汇总各入口）
├── themes/           # Claude Code pi 主题（dark / light / *-ansi）
└── extensions/       # 功能实现（按角色归类）
    ├── commands/     # 斜杠指令（registerCommand）
    │   ├── btw/      # Claude Code 风格 /btw 侧边提问（注册 + 逻辑 + UI）
    │   ├── exit.ts   # /exit 别名
    │   ├── permissions.ts  # /permissions 权限模式命令
    │   └── tasks.ts  # /tasks 与 /bashes
    ├── permissions/  # tool_call 权限/只读保护
    │   ├── shell.ts  # shell 分词与分段解析（fail-closed）
    │   ├── readonly.ts  # 只读命令/参数白名单
    │   ├── danger.ts  # 破坏性模式、危险/写入路径、UNC 检测
    │   ├── classify.ts  # shell 分类汇总
    │   ├── guard.ts  # 权限模式决策与确认对话框
    │   └── runtime.ts  # 分支感知的模式状态与 /permissions 运行时
    ├── tools/        # 工具与工具渲染（registerTool / registerToolRenderer）
    │   ├── ask-user-question/  # AskUserQuestion 工具、交互对话框与结果渲染
    │   ├── todo-write/         # TodoWrite 工具、分支状态、任务列表渲染与编辑器上方小组件
    │   ├── web-fetch/  # WebFetch 工具：抓取/重定向/缓存、HTML→Markdown、渲染
    │   ├── tasks/    # 后台任务框架 + local_bash（bash / TaskOutput / TaskStop）
    │   │   └── local-shell/  # bash 工具、shell 进程任务、命令语义/分类与图片输出
    │   └── tool-style/  # Claude Code 风格工具调用/结果渲染
    │       ├── renderers/  # 按工具归类的渲染器（内置工具 / codemode / 通用）
    │       └── ...         # 类型、组件、文本/路径/缓存与公共渲染工具
    ├── rendering/    # 非工具渲染（thinking.ts、markdown.ts）
    └── shared/       # 跨功能公共能力（Claude Code 符号、键位、文本、UI 安全操作）
```

---

## 📄 许可

MIT
