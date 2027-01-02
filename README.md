# pi-claude-style

[English](./README.md) · [简体中文](./README.zh-CN.md)

A [pi](https://github.com/earendil-works/pi-coding-agent) extension that brings
Claude Code style behaviors to pi.

> 🚧 Work in progress.

## Features

- **Claude Code style thinking display** — only the latest thinking run is
  shown; it renders a `∴ Thinking…` header with the content indented by two
  spaces, rolling to the last five lines so long thinking chains stay compact.
  After the assistant message ends the thinking block lingers for 30 seconds,
  then hides. pi's `hideThinkingBlock` setting (`Ctrl+T`) switches that run
  between the expanded content and the collapsed placeholder label; both
  forms follow the same latest-run and 30 second rules.
- **Claude Code style tool display** — every tool row renders without pi's
  background-colored shell: built-in tools (`read`, `bash`, `powershell`,
  `edit`, `write`, `grep`, `find`, `ls`), `codemode`, MCP tools, pi's tool
  search and MCP resource tools, and any other tool without its own renderer.
  Tool calls show a `●` bullet colored by state (dim while running, green on
  success, red on error) followed by `● Tool(args)`; results render as a
  `  ⎿  ` block with Claude Code style summaries (`Read 42 lines`,
  `Added 2 lines, removed 1 line`, `Wrote 10 lines to foo.ts`,
  `Found 3 files`, `(No output)`), colored diffs, and dim
  `… +N lines (ctrl+e to expand)` hints for collapsed output. Reading a
  `SKILL.md` renders like Claude Code's Skill tool: `● Skill(name)` with
  `  ⎿  Successfully loaded skill` (or `Initializing…` while running). Bash
  calls show the model's `description` or a first-line `# comment` while
  collapsed (the full command when expanded), `sed -i` edits render like
  `Update(path)`, empty results distinguish `Done` / `(No output)` /
  exit-code meanings (`No matches found`), image output renders as
  `[Image data detected and sent to the model]`, and read/search/list
  commands collapse to a one-line summary (`Read 42 lines`,
  `Searched 12 lines`, `Listed 8 entries`). MCP
  tools are labeled `server/tool`, `codemode` shows the script preview, its
  nested tool calls (the latest calls stay visible while collapsed, and a
  nested `read` of a `SKILL.md` renders as `Skill(name)` with
  `Successfully loaded skill`), and the timing summary, and generic tools show
  `key: value` argument summaries. Tools from other extensions that draw
  themselves keep their own renderers.
- **Claude Code style background tasks** — split like Claude Code's task layer into a
  shared task framework (task IDs, state persistence and branch rebuild,
  completion/stall notifications, waiting and stopping) plus per-type task
  implementations (`TaskImplementation`). The built-in `local_bash` type
  replaces the built-in `bash` tool with `run_in_background` and `description`
  parameters: background commands return a task ID and output file path
  immediately and notify the model with a plain-text message when they finish.
  The tool follows Claude Code's Bash semantics: command-specific exit codes
  (`grep`/`rg`, `diff`, `find`, `test` exit 1 is not an error and carries an
  interpretation in details), silent commands reported as `Done`, data-URI
  image output returned as an image content block, leading `sleep N` (N >= 2)
  rejected with backgrounding guidance, and background messages that
  distinguish explicit, timeout and manually backgrounded commands. Adds the
  generic `TaskOutput` (read any background task's output and
  optionally wait for completion), `TaskStop` (stop a background task; accepts
  the deprecated `shell_id` parameter) and `/tasks` (alias `/bashes`) to list
  and manage tasks.
  Running commands follow pi's lifecycle: a foreground command that exceeds
  its timeout moves to the background and keeps running, while interrupting
  the tool call (Esc or steering) stops the command and kills its process
  tree. `Ctrl+Shift+B` moves running foreground command(s) to the background
  (registered as a pi shortcut; a hint appears after 2s). Progress updates are
  throttled to 500ms and report elapsed time and the timeout; a command that
  finishes while being backgrounded reports its own result and suppresses the
  duplicate completion notification. Process trees are
  killed by `TaskStop`, `/tasks stop`, or session shutdown (`quit`, `new`,
  `resume`, `fork`, `reload`); tasks are session-scoped and state is rebuilt
  from the active session branch. Background commands that produce no output
  for 45s with a prompt-like tail trigger a stall notification; model-facing
  output follows pi's conventions (2000-line / 50KB tail truncation, temp-file
  pointer, matching `structuredContent`), and the log file caps at 5GB by
  dropping further output instead of killing the process.
- **Claude Code style `AskUserQuestion` tool** — registers the
  `AskUserQuestion` tool so the model can ask 1-4 multiple-choice questions
  (2-4 options each, optional `multiSelect` and Markdown `preview` fields)
  during execution. The TUI dialog mirrors Claude Code's question view:
  header chips and a Submit review tab, option descriptions, an
  always-available "Other" input, multi-select toggles, side-by-side Markdown
  previews with notes, and Esc to cancel. Non-TUI dialog-capable modes (RPC)
  degrade to sequential `select`/`input` dialogs, and print/JSON modes return
  an explicit error. Answers are returned to the model as
  `User has answered your questions: ...`; the transcript renders Claude
  Code's `User answered Claude's questions:` result.
- **Claude Code style `TodoWrite` tool** — registers the `TodoWrite` tool to
  manage a structured session task list (`content`, `status`,
  pending/in_progress/completed, `activeForm`), following Claude Code's
  schema, prompt and all-completed-clears semantics. State is rebuilt from the
  active session branch (`oldTodos` / `newTodos` in tool details) across
  `/tree`, resume and reload. Calls render as a compact task list with status
  glyphs, and a compact todo widget above the editor shows active tasks while
  the list is non-empty.
- **Claude Code style `/btw` side questions** — `/btw <question>` asks a
  quick side question about the current conversation on the active model
  without interrupting the main agent or adding anything to the transcript.
  The answer appears above the editor with a `/btw <question>` header, a
  spinner while `Answering...`, and Markdown rendering; Up/Down scroll the
  answer, and Space, Enter, or Escape dismiss it. Trailing incomplete tool
  activity is trimmed so the question can be asked while the main agent is
  working, and the request reuses the session prompt-cache parameters.
- **Claude Code style `WebFetch` tool** — registers the `WebFetch` tool
  (`url`, `prompt`), ported from Claude Code's `WebFetchTool`: URL validation
  and HTTP→HTTPS upgrade, manual same-host redirect handling (cross-host
  redirects are reported to the model with a follow-up request), HTML→Markdown
  conversion, binary responses saved to a temp file, a self-cleaning
  15-minute cache, and an isolated completion call on the session model to
  apply the prompt (falling back to the truncated Markdown when no model is
  available). Results render as `● WebFetch(url)` with
  `Received 12.3KB (200 OK)` and the extracted content when expanded.
  Loopback/private hosts, credential-bearing URLs and non-public hostnames
  are rejected to avoid SSRF.
- **Claude Code style permission / read-only guard** — hooks `tool_call` to
  enforce a session permission mode for `bash`/`powershell` (including the
  `local_bash` replacement): `ask` (default — confirm anything that is not
  read-only), `read-only` (block non-read-only commands), `accept-edits`
  (auto-allow Claude Code's filesystem edit commands: `mkdir`, `touch`, `rm`,
  `rmdir`, `mv`, `cp`, `sed`), and `bypass`. Read-only classification is
  fail-closed and adapted from Claude Code's `readOnlyValidation` /
  `readOnlyCommandValidation` (curated command and flag allowlists, `git`/`gh`
  read subcommands, no shell expansion/globs/substitution/output redirection).
  Destructive pattern warnings (`git reset --hard`, `git push --force`,
  `rm -rf`, `DROP TABLE`, `kubectl delete`, `terraform destroy`, ...),
  dangerous-removal path checks (root, home, root children, drive roots),
  write-path checks (git internals, credentials paths, outside the working
  directory) and Windows UNC path detection come from Claude Code's bash
  validators and are shown in the confirmation dialog (forcing confirmation
  even in `accept-edits`). Non-preapproved `WebFetch` domains are confirmed
  once per session; an approved shell command is remembered for the rest of the
  session, so the exact same command (trimmed) is not asked again. `read-only`
  mode allows the read-only `WebFetch` tool.
  Use `/permissions` to show or change the mode (`/permissions ask`,
  `read-only`, `accept-edits`, `bypass`); the mode is persisted on the active
  session branch and shown in the footer when not `ask`. Non-interactive
  (print/JSON) runs keep pi's default behavior in `ask` mode, while explicit
  restrictive modes fail closed when they need a dialog.
- **Claude Code themes** — the package ships four pi themes derived from
  Claude Code's palette: `claude-code-dark`, `claude-code-light`,
  `claude-code-dark-ansi`, and `claude-code-light-ansi`. Use the regular
  themes on truecolor and 256-color terminals; the `*-ansi` variants mirror
  Claude Code's 16-color themes (`dark-ansi` / `light-ansi`). Theme colors
  cover the brand orange, permission blue-purple, semantics (success / error /
  warning), user message background, diff colors, and syntax highlighting.

## Themes

Select a theme from `/settings` → **Theme**. To follow the terminal's
light/dark appearance, use the pair `claude-code-light/claude-code-dark`.

| Theme | Appearance | Terminal |
|---|---|---|
| `claude-code-dark` | dark | truecolor / 256-color |
| `claude-code-light` | light | truecolor / 256-color |
| `claude-code-dark-ansi` | dark | 16-color |
| `claude-code-light-ansi` | light | 16-color |

The light and dark palettes follow Claude Code's own theme definitions
(brand `claude` orange, `suggestion` / `permission` blue-purple, `success`,
`error`, `warning`, user message and selection backgrounds, diff colors, and
syntax roles).

## Install

Requires pi 1.0.1 or newer (`pi.registerToolRenderer()`).

```bash
# From a public git repository (recommended)
pi install https://github.com/wjchen-work/pi-claude-style

# Project-local (instead of user-global)
pi install -l https://github.com/wjchen-work/pi-claude-style

# From a local checkout (for development)
pi install /absolute/path/to/pi-claude-style
```

After installing, run `/reload` inside pi. This package is plain TypeScript
loaded directly by pi via [jiti](https://github.com/unjs/jiti) — **no build
step required**.

<details>
<summary><strong>Other ways to load</strong> (one-off, symlink)</summary>

<br>

**One-off, no install:**

```bash
pi --extension ./index.ts
```

**Project-local symlink (development):**

```bash
ln -s "$(pwd)" /path/to/your/project/.pi/extensions/pi-claude-style
```

**Global symlink:**

```bash
ln -s "$(pwd)" ~/.pi/agent/extensions/pi-claude-style
```

</details>

## Development

```bash
npm install
npm run check      # tsc --noEmit && eslint .
npm run lint       # eslint .
npm run lint:fix   # eslint . --fix
```

### Project layout

```
.
├── index.ts          # extension entry point (wires role-based entry points)
├── themes/           # Claude Code pi themes (dark / light / *-ansi)
└── extensions/       # implementation grouped by role
    ├── commands/     # slash commands (registerCommand)
    │   ├── btw/      # Claude Code style /btw side question (registration + core + UI)
    │   ├── exit.ts   # /exit alias
    │   ├── permissions.ts  # /permissions permission mode command
    │   └── tasks.ts  # /tasks and /bashes
    ├── permissions/  # tool_call permission / read-only guard
    │   ├── shell.ts  # shell tokenizer/segment parser (fail-closed)
    │   ├── readonly.ts  # read-only command/flag allowlists
    │   ├── danger.ts  # destructive patterns, dangerous/write paths, UNC
    │   ├── classify.ts  # combined shell classification
    │   ├── guard.ts  # permission mode decisions and confirmation dialog
    │   └── runtime.ts  # branch-aware mode state and /permissions runtime
    ├── tools/        # tools and tool rendering (registerTool / registerToolRenderer)
    │   ├── ask-user-question/  # AskUserQuestion tool, interactive dialog and renderers
    │   ├── todo-write/         # TodoWrite tool, branch state, task renderer and editor widget
    │   ├── web-fetch/  # WebFetch tool: fetch/redirect/cache, HTML->Markdown, renderers
    │   ├── tasks/    # background task framework + local_bash (bash / TaskOutput / TaskStop)
    │   │   └── local-shell/  # bash tool, shell jobs, command semantics/classification and image output
    │   └── tool-style/  # Claude Code style tool call/result rendering
    │       ├── renderers/  # per-tool renderers (built-ins / codemode / generic)
    │       └── ...         # types, components, text/path/cache and shared render kit
    ├── rendering/    # non-tool display (thinking.ts, markdown.ts)
    └── shared/       # cross-feature helpers (Claude Code glyphs, keys, text, safe UI)
```

## License

MIT
