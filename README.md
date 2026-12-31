# pi-claude-style

A [pi](https://github.com/earendil-works/pi-coding-agent) extension that brings
Claude Code style behaviors to pi.

> 🚧 Work in progress.

## Features

- **Claude Code style thinking display** — expanded thinking blocks show a
  `∴ Thinking…` header with indented content; hidden blocks show
  `∴ Thinking (<key> to expand)` using pi's current toggle keybinding.
  Visibility remains controlled by pi's built-in `hideThinkingBlock`
  setting (`Ctrl+T`).

## Install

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
```

## License

MIT
