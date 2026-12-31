/**
 * Claude Code style thinking display.
 *
 * Replicates the thinking-block presentation from Claude Code
 * (`AssistantThinkingMessage.tsx`):
 *
 * - Collapsed (thinking hidden): `∴ Thinking (ctrl+t to expand)`
 * - Expanded (thinking visible): `∴ Thinking…` header followed by the
 *   thinking Markdown, indented by two spaces.
 * - Thinking content is shown only while it is being streamed; as soon as
 *   the thinking block ends it is hidden entirely, mirroring Claude Code's
 *   transcript-mode `hideInTranscript` behavior.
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
 *
 * Scans from the end so the streaming run (usually the trailing blocks) is
 * found without walking the whole message on every delta.
 */
function getLastThinkingRun(content: readonly unknown[]): ThinkingRun | null {
  // Fast path: streaming usually leaves a single trailing thinking block.
  let last = content.length - 1;
  while (last >= 0 && !isThinkingPart(content[last])) last--;
  if (last < 0) return null;
  const lastPart = content[last];
  if (isThinkingPart(lastPart)) {
    const single = lastPart.thinking?.trim();
    if (single && (last === 0 || !isThinkingPart(content[last - 1]))) {
      return { markdown: single };
    }
  }

  let i = content.length - 1;

  while (i >= 0) {
    if (!isThinkingPart(content[i])) {
      i--;
      continue;
    }

    const blocks: string[] = [];
    while (i >= 0) {
      const part = content[i];
      if (!isThinkingPart(part)) {
        break;
      }
      const thinking = part.thinking?.trim();
      if (thinking) {
        blocks.push(thinking);
      }
      i--;
    }

    if (blocks.length > 0) {
      return { markdown: blocks.reverse().join("\n\n") };
    }
  }

  return null;
}

/**
 * Thinking run currently on screen. pi's transformer API only receives the
 * Markdown text, so we track the streaming run ourselves and match rendered
 * Markdown against it: everything else is hidden.
 */
let visibleThinkingMarkdown: string | null = null;

/**
 * Force pi to re-run the Markdown transformer for already rendered assistant
 * messages. pi caches rendered Markdown per component, so without this the
 * block that was visible while streaming would stay on screen after it ends.
 * Re-applying the hidden-thinking label makes pi rebuild every assistant
 * message's content components.
 */
function refreshAssistantMessages(ctx: ExtensionContext): void {
  try {
    ctx.ui.setHiddenThinkingLabel(getHiddenThinkingLabel());
  } catch {
    // No interactive UI (print/RPC mode): nothing to refresh.
  }
}

/** Show the streaming thinking run of a live assistant message. */
function observeAssistantContent(content: readonly unknown[]): void {
  const run = getLastThinkingRun(content);
  if (run) {
    visibleThinkingMarkdown = run.markdown;
  }
}

/** Hide the thinking run on screen as soon as it ends. */
function hideVisibleThinking(ctx: ExtensionContext): void {
  if (visibleThinkingMarkdown === null) {
    return;
  }
  visibleThinkingMarkdown = null;
  refreshAssistantMessages(ctx);
}

/** Whether a rendered thinking run is the streaming one and should stay visible. */
function isVisibleThinkingMarkdown(markdown: string): boolean {
  if (visibleThinkingMarkdown === null) {
    return false;
  }
  return markdown.trim() === visibleThinkingMarkdown;
}

/**
 * Add Claude Code's expanded thinking header and indentation to the
 * thinking run that is still streaming; finished runs are hidden entirely.
 * Idempotent: pi may call the transformer on every render with the original
 * Markdown, but never double-prefix if it already ran.
 */
let cachedInput: string | null = null;
let cachedVisible: string | null = null;
let cachedOutput = "";

export function formatThinkingMarkdown(markdown: string): string {
  // The same Markdown is transformed on every render; memoize the last result.
  if (markdown === cachedInput && visibleThinkingMarkdown === cachedVisible) {
    return cachedOutput;
  }
  const output = renderThinkingMarkdown(markdown);
  cachedInput = markdown;
  cachedVisible = visibleThinkingMarkdown;
  cachedOutput = output;
  return output;
}

function renderThinkingMarkdown(markdown: string): string {
  if (!markdown.trim()) {
    return markdown;
  }

  if (markdown.startsWith(THINKING_HEADER)) {
    return markdown;
  }

  if (!isVisibleThinkingMarkdown(markdown)) {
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
    visibleThinkingMarkdown = null;
  });

  pi.on("session_tree", async () => {
    visibleThinkingMarkdown = null;
  });

  pi.on("session_compact", async () => {
    visibleThinkingMarkdown = null;
  });

  pi.on("message_update", (event, ctx) => {
    if (event.message.role !== "assistant") {
      return;
    }

    const update = event.assistantMessageEvent;
    if (update.type === "thinking_start" || update.type === "thinking_delta") {
      observeAssistantContent(event.message.content);
    } else if (update.type === "thinking_end") {
      hideVisibleThinking(ctx);
    }
  });

  pi.on("message_end", (event, ctx) => {
    if (event.message.role === "assistant") {
      hideVisibleThinking(ctx);
    }
  });
}
