# pi-claude-style

A [pi](https://github.com/earendil-works/pi-coding-agent) extension that brings
Claude Code style behaviors to pi.

> 🚧 Work in progress.

## Features

- **Claude Code style thinking display** — expanded thinking blocks show a
  `∴ Thinking…` header with indented content; hidden blocks show
  `∴ Thinking (<key> to expand)` using pi's current toggle keybinding.
  Thinking content is shown only while it is being streamed and disappears
  as soon as the thinking block ends, mirroring Claude Code's transcript-mode
  `hideInTranscript` behavior.
  Visibility remains controlled by pi's built-in `hideThinkingBlock`
  setting (`Ctrl+T`).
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
  `  ⎿  Successfully loaded skill` (or `Initializing…` while running). MCP
  tools are labeled `server/tool`, `codemode` shows the script preview, its
  nested tool calls (the latest calls stay visible while collapsed, and a
  nested `read` of a `SKILL.md` renders as `Skill(name)` with
  `Successfully loaded skill`), and the timing summary, and generic tools show
  `key: value` argument summaries. Tools from other extensions that draw
  themselves keep their own renderers.
- **Claude Code style user messages** — user prompts are prefixed with a dim
  `❯ ` pointer, the `ultrathink` keyword is rainbow-highlighted character by
  character, and prompts longer than 10,000 characters collapse to a
  head/tail preview with an `… +N lines …` notice, matching Claude Code's
  `UserPromptMessage`.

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
├── index.ts          # extension entry point (registerTool / registerCommand / pi.on)
└── src/              # feature implementation (add as needed)
    ├── markdown.ts    # shared Markdown transformer dispatch
    ├── thinking.ts   # Claude Code style thinking display
    ├── user-style.ts # Claude Code style user message display
    └── tool-style/   # Claude Code style tool call/result rendering
```

## License

MIT
