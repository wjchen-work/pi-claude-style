/**
 * Claude Code style thinking display.
 *
 * Replicates the thinking-block presentation from Claude Code
 * (`AssistantThinkingMessage.tsx`):
 *
 * - Collapsed (thinking hidden): `∴ Thinking (ctrl+t to expand)`
 * - Expanded (thinking visible): `∴ Thinking…` header followed by the
 *   thinking Markdown, indented by two spaces.
 *
 * Visibility itself stays under pi's built-in `hideThinkingBlock` setting
 * (`Ctrl+T` / `/settings`): when hidden, pi renders only the label (which we
 * customize via `ctx.ui.setHiddenThinkingLabel`); when visible, pi renders
 * the thinking Markdown (which we decorate via `registerMarkdownTransformer`).
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { keyText } from "@earendil-works/pi-coding-agent";

/** Base label used by Claude Code's `AssistantThinkingMessage`. */
const THINKING_LABEL = "∴ Thinking";

/** Header shown above expanded thinking content. */
export const THINKING_HEADER = `${THINKING_LABEL}…`;

/** Claude Code indents thinking content two columns under the header. */
const THINKING_INDENT = "  ";

/** pi's default binding for `app.thinking.toggle`, used if it cannot be read. */
const FALLBACK_TOGGLE_KEY = "ctrl+t";

/**
 * Resolve the current expand/collapse keybinding so the hint matches the
 * user's keybindings, mirroring Claude Code's `CtrlOToExpand` which reads
 * `app:toggleTranscript`.
 */
function getToggleKey(): string {
  try {
    return keyText("app.thinking.toggle") || FALLBACK_TOGGLE_KEY;
  } catch {
    return FALLBACK_TOGGLE_KEY;
  }
}

/** Label rendered by pi while thinking blocks are hidden. */
export function getHiddenThinkingLabel(): string {
  return `${THINKING_LABEL} (${getToggleKey()} to expand)`;
}

/**
 * Add Claude Code's expanded thinking header and indentation to a run of
 * thinking blocks. Idempotent: pi may call the transformer on every render
 * with the original Markdown, but never double-prefix if it already ran.
 */
export function formatThinkingMarkdown(markdown: string): string {
  if (!markdown.trim()) {
    return markdown;
  }

  if (markdown.startsWith(THINKING_HEADER)) {
    return markdown;
  }

  const indented = markdown
    .split("\n")
    .map((line) => (line.length > 0 ? `${THINKING_INDENT}${line}` : line))
    .join("\n");

  return `${THINKING_HEADER}\n\n${indented}`;
}

function applyHiddenThinkingLabel(ctx: ExtensionContext): void {
  ctx.ui.setHiddenThinkingLabel(getHiddenThinkingLabel());
}

export function registerThinkingDisplay(pi: ExtensionAPI): void {
  pi.registerMarkdownTransformer((markdown, { messageType }) => {
    if (messageType !== "assistant-thinking") {
      return markdown;
    }
    return formatThinkingMarkdown(markdown);
  });

  pi.on("session_start", async (_event, ctx) => {
    applyHiddenThinkingLabel(ctx);
  });
}
