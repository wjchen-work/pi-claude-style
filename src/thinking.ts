/**
 * Claude Code style thinking display.
 *
 * Replicates the thinking-block presentation from Claude Code
 * (`AssistantThinkingMessage.tsx`):
 *
 * - Collapsed (thinking hidden): `∴ Thinking (ctrl+t to expand)`
 * - Expanded (thinking visible): `∴ Thinking…` header followed by the
 *   thinking Markdown, indented by two spaces.
 * - Only the latest thinking block is shown; earlier blocks are hidden
 *   entirely, mirroring Claude Code's transcript-mode `hideInTranscript`
 *   behavior.
 *
 * Visibility itself stays under pi's built-in `hideThinkingBlock` setting
 * (`Ctrl+T` / `/settings`): when hidden, pi renders only the label (which we
 * customize via `ctx.ui.setHiddenThinkingLabel`); when visible, pi renders
 * the thinking Markdown (decorated by the shared transformer in
 * `markdown.ts`, since pi allows one transformer per extension).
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

/** A run of consecutive thinking blocks as pi renders it. */
interface ThinkingRun {
  /** Index of the run's first block within the message content. */
  index: number;
  /** Exact Markdown pi hands to the `assistant-thinking` transformer. */
  markdown: string;
}

function isThinkingPart(part: unknown): part is { type: "thinking"; thinking?: string } {
  return typeof part === "object" && part !== null && (part as { type?: unknown }).type === "thinking";
}

/**
 * Find the last run of consecutive thinking blocks in a message's content,
 * mirroring how pi groups them for rendering: each block is trimmed, empty
 * blocks are skipped, and the run is joined with a blank line.
 */
function getLastThinkingRun(content: readonly unknown[]): ThinkingRun | null {
  let last: ThinkingRun | null = null;
  let i = 0;

  while (i < content.length) {
    if (!isThinkingPart(content[i])) {
      i++;
      continue;
    }

    const start = i;
    const blocks: string[] = [];
    while (i < content.length) {
      const part = content[i];
      if (!isThinkingPart(part)) {
        break;
      }
      const thinking = part.thinking?.trim();
      if (thinking) {
        blocks.push(thinking);
      }
      i++;
    }

    if (blocks.length > 0) {
      last = { index: start, markdown: blocks.join("\n\n") };
    }
  }

  return last;
}

/**
 * Latest thinking run rendered in the transcript. pi's transformer API only
 * receives the Markdown text, so we track the newest run ourselves and match
 * rendered Markdown against it to hide older blocks.
 */
let lastThinkingMarkdown: string | null = null;
let lastThinkingKey: string | null = null;
let assistantMessageSeq = 0;

/**
 * Force pi to re-run the Markdown transformer for already rendered assistant
 * messages. pi caches rendered Markdown per component, so without this the
 * block that was visible until a new thinking run arrived would stay on
 * screen. Re-applying the hidden-thinking label makes pi rebuild every
 * assistant message's content components.
 */
function refreshAssistantMessages(ctx: ExtensionContext): void {
  try {
    ctx.ui.setHiddenThinkingLabel(getHiddenThinkingLabel());
  } catch {
    // No interactive UI (print/RPC mode): nothing to refresh.
  }
}

/** Track the newest thinking run of a live assistant message. */
function observeAssistantContent(content: readonly unknown[], ctx: ExtensionContext): void {
  const run = getLastThinkingRun(content);
  if (!run) {
    return;
  }

  const key = `${assistantMessageSeq}:${run.index}`;
  const isNewRun = key !== lastThinkingKey;
  const hidesPrevious = lastThinkingMarkdown !== null && lastThinkingMarkdown !== run.markdown;

  lastThinkingKey = key;
  lastThinkingMarkdown = run.markdown;

  if (isNewRun && hidesPrevious) {
    refreshAssistantMessages(ctx);
  }
}

/** Rebuild the visibility state from the session branch (restore, tree, compaction). */
function scanSessionForLastThinking(ctx: ExtensionContext): void {
  let latest: string | null = null;

  try {
    for (const entry of ctx.sessionManager.buildContextEntries()) {
      if (entry.type !== "message" || entry.message.role !== "assistant") {
        continue;
      }
      const content: unknown = entry.message.content;
      if (!Array.isArray(content)) {
        continue;
      }
      const run = getLastThinkingRun(content);
      if (run) {
        latest = run.markdown;
      }
    }
  } catch {
    // Session entries are unavailable in some modes; keep the current state.
    return;
  }

  lastThinkingMarkdown = latest;
  lastThinkingKey = null;
}

/** Whether a rendered thinking run is the newest one and should stay visible. */
function isLatestThinkingMarkdown(markdown: string): boolean {
  if (lastThinkingMarkdown === null) {
    return true;
  }
  return markdown.trim() === lastThinkingMarkdown;
}

/**
 * Add Claude Code's expanded thinking header and indentation to the latest
 * run of thinking blocks; older runs are hidden entirely. Idempotent: pi may
 * call the transformer on every render with the original Markdown, but never
 * double-prefix if it already ran.
 */
export function formatThinkingMarkdown(markdown: string): string {
  if (!markdown.trim()) {
    return markdown;
  }

  if (markdown.startsWith(THINKING_HEADER)) {
    return markdown;
  }

  if (!isLatestThinkingMarkdown(markdown)) {
    return "";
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
  pi.on("session_start", async (_event, ctx) => {
    applyHiddenThinkingLabel(ctx);
    scanSessionForLastThinking(ctx);
  });

  pi.on("session_tree", async (_event, ctx) => {
    scanSessionForLastThinking(ctx);
  });

  pi.on("session_compact", async (_event, ctx) => {
    scanSessionForLastThinking(ctx);
  });

  pi.on("message_start", (event) => {
    if (event.message.role === "assistant") {
      assistantMessageSeq++;
    }
  });

  pi.on("message_update", (event, ctx) => {
    if (event.message.role === "assistant") {
      observeAssistantContent(event.message.content, ctx);
    }
  });

  pi.on("message_end", (event, ctx) => {
    if (event.message.role === "assistant") {
      observeAssistantContent(event.message.content, ctx);
    }
  });
}
