/**
 * Claude Code style thinking display.
 *
 * Replicates the thinking-block presentation from Claude Code
 * (`AssistantThinkingMessage.tsx` / `Messages.tsx` / `REPL.tsx`):
 *
 * - Only the latest thinking run is shown; earlier runs stay hidden.
 * - Expanded thinking shows a `∴ Thinking…` header followed by the thinking
 *   Markdown, indented by two spaces. Long thinking chains roll to the last
 *   five terminal rows, wrapping long lines at the current viewport width.
 * - Once the assistant message containing the thinking run ends, the block
 *   stays visible for 30 seconds, then hides.
 * - pi's `hideThinkingBlock` setting (`Ctrl+T`) switches the run between the
 *   expanded content and pi's collapsed placeholder label. Both forms follow
 *   the same latest-run / 30 second rules, so `AssistantMessageComponent` is
 *   wrapped to always route thinking through this extension's transformer
 *   and only remember whether the placeholder was requested.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import * as piCodingAgent from "@earendil-works/pi-coding-agent";
import { wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { resolveKeybinding } from "../shared/keys.ts";

/** Base label used by Claude Code's `AssistantThinkingMessage`. */
const THINKING_LABEL = "∴ Thinking";

/** Header shown above expanded thinking content. */
export const THINKING_HEADER = `${THINKING_LABEL}…`;

/** Claude Code indents thinking content two columns under the header. */
const THINKING_INDENT = "  ";

/** Keep finished thinking on screen for 30 seconds, like Claude Code. */
const THINKING_LINGER_MS = 30_000;

/** Rolling thinking preview shows only the last five terminal rows. */
const MAX_THINKING_ROWS = 5;

/** pi's default binding for `app.thinking.toggle`, used if it cannot be read. */
const FALLBACK_TOGGLE_KEY = "ctrl+t";

/**
 * Resolve the current expand/collapse keybinding so the hint matches the
 * user's keybindings, mirroring Claude Code's `CtrlOToExpand` which reads
 * `app:toggleTranscript`.
 */
function getToggleKey(): string {
  return resolveKeybinding("app.thinking.toggle", FALLBACK_TOGGLE_KEY);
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

/** Whether a newly started thinking block begins a separate run. */
function startsNewThinkingRun(content: readonly unknown[]): boolean {
  const last = content.length - 1;
  if (last < 0 || !isThinkingPart(content[last])) {
    return true;
  }
  return last === 0 || !isThinkingPart(content[last - 1]);
}

/**
 * Thinking run currently on screen. pi's transformer API only receives the
 * Markdown text, so we track the latest run ourselves and match rendered
 * Markdown against it: everything else is hidden.
 */
let visibleThinkingMarkdown: string | null = null;

/**
 * Cross-reload state shared with the persistent prototype patch.
 *
 * `/reload` re-imports this module (resetting module-scoped bindings) while
 * `AssistantMessageComponent.prototype.updateContent` keeps the wrapper that
 * was installed first. The wrapper records pi's `hideThinkingBlock` state and
 * the current module's transformer reads it, so this state must live outside
 * the module instance, next to the patch marker itself.
 */
interface ThinkingSharedState {
  /** Whether pi's `hideThinkingBlock` setting asks for the placeholder label. */
  thinkingCollapsed: boolean;
}

const THINKING_STATE_KEY = Symbol.for("pi-claude-style.thinking-state");

function getThinkingSharedState(): ThinkingSharedState {
  const globalStore = globalThis as unknown as Record<symbol, unknown>;
  const existing = globalStore[THINKING_STATE_KEY] as ThinkingSharedState | undefined;
  if (existing) return existing;
  const state: ThinkingSharedState = { thinkingCollapsed: false };
  globalStore[THINKING_STATE_KEY] = state;
  return state;
}

const sharedThinkingState = getThinkingSharedState();

/** Timer that hides the finished thinking run after the 30 second linger. */
let hideTimer: ReturnType<typeof setTimeout> | null = null;

/** Latest extension context, used to refresh components from the timer. */
let latestContext: ExtensionContext | null = null;

/** One-shot refresh after `/reload`, once pi has finished reloading keybindings. */
let labelRefreshTimer: ReturnType<typeof setTimeout> | null = null;

function clearHideTimer(): void {
  if (hideTimer !== null) {
    clearTimeout(hideTimer);
    hideTimer = null;
  }
}

function clearLabelRefreshTimer(): void {
  if (labelRefreshTimer !== null) {
    clearTimeout(labelRefreshTimer);
    labelRefreshTimer = null;
  }
}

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

/** Hide the visible thinking run immediately. */
function hideVisibleThinking(ctx: ExtensionContext | null): void {
  clearHideTimer();
  if (visibleThinkingMarkdown === null) {
    return;
  }
  visibleThinkingMarkdown = null;
  if (ctx) {
    refreshAssistantMessages(ctx);
  }
}

/** Start the 30 second hide timer for the finished thinking run. */
function scheduleHide(ctx: ExtensionContext): void {
  latestContext = ctx;
  clearHideTimer();
  hideTimer = setTimeout(() => {
    hideTimer = null;
    if (visibleThinkingMarkdown === null) {
      return;
    }
    visibleThinkingMarkdown = null;
    const target = latestContext ?? ctx;
    refreshAssistantMessages(target);
  }, THINKING_LINGER_MS);
}

/** Track the latest thinking run of the live assistant message. */
function observeAssistantContent(content: readonly unknown[]): void {
  const run = getLastThinkingRun(content);
  if (!run) {
    return;
  }
  if (run.markdown !== visibleThinkingMarkdown) {
    clearHideTimer();
    visibleThinkingMarkdown = run.markdown;
  }
}

/** Whether a rendered thinking run is the latest one and should stay visible. */
function isVisibleThinkingMarkdown(markdown: string): boolean {
  if (visibleThinkingMarkdown === null) {
    return false;
  }
  return markdown.trim() === visibleThinkingMarkdown;
}

/**
 * Add Claude Code's expanded thinking header and indentation to the latest
 * thinking run, showing only its last five terminal rows; all other runs
 * are hidden entirely.
 */
let cachedInput: string | null = null;
let cachedVisible: string | null = null;
let cachedCollapsedLabel: string | null = null;
let cachedWidth = -1;
let cachedOutput = "";

export function formatThinkingMarkdown(markdown: string, availableWidth: number): string {
  const collapsedLabel = sharedThinkingState.thinkingCollapsed ? getHiddenThinkingLabel() : "";
  // The same Markdown is transformed on every render; memoize the last result.
  if (
    markdown === cachedInput &&
    visibleThinkingMarkdown === cachedVisible &&
    collapsedLabel === cachedCollapsedLabel &&
    availableWidth === cachedWidth
  ) {
    return cachedOutput;
  }
  const output = renderThinkingMarkdown(markdown, availableWidth, collapsedLabel);
  cachedInput = markdown;
  cachedVisible = visibleThinkingMarkdown;
  cachedCollapsedLabel = collapsedLabel;
  cachedWidth = availableWidth;
  cachedOutput = output;
  return output;
}

/**
 * Trailing non-empty rows of the thinking run, wrapping long lines to the
 * terminal width before capping so tall wrapped lines cannot push the
 * preview past the row budget.
 */
function tailRows(markdown: string, availableWidth: number): string[] {
  const lines = markdown
    .split("\n")
    .map((line) => line.replace(/\s+$/, ""))
    .filter((line) => line.trim().length > 0);
  const bodyWidth = Math.max(1, availableWidth - THINKING_INDENT.length);
  const rows: string[] = [];
  for (const line of lines) {
    rows.push(...wrapTextWithAnsi(line, bodyWidth));
  }
  return rows.slice(-MAX_THINKING_ROWS);
}

function renderThinkingMarkdown(
  markdown: string,
  availableWidth: number,
  collapsedLabel: string,
): string {
  if (!markdown.trim()) {
    return markdown;
  }

  if (!isVisibleThinkingMarkdown(markdown)) {
    return "";
  }

  // With pi's toggle on, show the same placeholder that pi would render, but
  // only for the run this extension currently keeps visible.
  if (collapsedLabel) {
    return collapsedLabel;
  }

  const rows = tailRows(markdown, availableWidth);
  if (rows.length === 0) {
    return "";
  }

  const indented = rows.map((row) => `${THINKING_INDENT}${row}`).join("\n");

  return `${THINKING_HEADER}\n\n${indented}`;
}

function applyHiddenThinkingLabel(ctx: ExtensionContext): void {
  ctx.ui.setHiddenThinkingLabel(getHiddenThinkingLabel());
}

/**
 * Refresh the label after `/reload`: interactive mode reloads keybindings after
 * `session_start`, so reading the toggle key inside `session_start` still sees
 * the previous binding. Defer one macrotask so the refreshed keybindings win.
 */
function scheduleHiddenLabelRefresh(ctx: ExtensionContext): void {
  clearLabelRefreshTimer();
  labelRefreshTimer = setTimeout(() => {
    labelRefreshTimer = null;
    try {
      applyHiddenThinkingLabel(ctx);
    } catch {
      // Session replaced during the tick, or no interactive UI.
    }
  }, 0);
}

/**
 * pi skips the Markdown transformer when `hideThinkingBlock` is enabled and
 * renders every run as a plain label instead. Force the Markdown path while
 * updating content and remember the setting, so the transformer can render
 * either the placeholder or the expanded content under this extension's
 * latest-run / linger rules.
 */
interface ThinkingMessageComponent {
  hideThinkingBlock?: boolean;
  thinkingVisibilityOverrides?: Map<number, boolean>;
  updateContent?: (message: unknown, isStreaming?: boolean) => void;
}

/**
 * Cross-reload markers for the prototype patch.
 *
 * Extension modules are re-imported on `/reload`, so module-scoped bindings
 * reset while the host's `AssistantMessageComponent.prototype` keeps the
 * previous patched function. Marking the wrapper (and storing the method it
 * wrapped) with process-wide symbols makes repeated loads idempotent and lets
 * the module that installed the patch restore the original method on reload or
 * quit.
 */
const THINKING_PATCH_MARKER = Symbol.for("pi-claude-style.thinking-component-patch");
const THINKING_PATCH_ORIGINAL = Symbol.for("pi-claude-style.thinking-component-original");

/**
 * Version of the patched `updateContent`. Wrappers from older loads (including
 * the pre-shared-state wrapper that stored `true` as its marker) are wrapped
 * once more so the current module owns the behavior and shared state.
 */
const THINKING_PATCH_VERSION = 2;

function isThinkingUpdateContentPatched(fn: unknown): boolean {
  return (
    (fn as Record<symbol, unknown> | undefined)?.[THINKING_PATCH_MARKER] === THINKING_PATCH_VERSION
  );
}

function thinkingComponentPrototype(): ThinkingMessageComponent | undefined {
  const ctor = (piCodingAgent as { AssistantMessageComponent?: unknown }).AssistantMessageComponent as
    | { prototype?: ThinkingMessageComponent }
    | undefined;
  return ctor?.prototype;
}

function ensureThinkingComponentUsesTransformer(): void {
  const proto = thinkingComponentPrototype();
  const original = proto?.updateContent;
  if (!proto || typeof original !== "function") {
    return;
  }
  if (isThinkingUpdateContentPatched(original)) {
    return;
  }

  const patched = function patchedUpdateContent(
    this: ThinkingMessageComponent,
    message: unknown,
    isStreaming?: boolean,
  ): void {
    const hidden = Boolean(this.hideThinkingBlock);
    sharedThinkingState.thinkingCollapsed = hidden;
    // Per-run click overrides would render pi's label for stale runs, bypassing
    // the latest-run / linger rules, so drop them on every content update.
    this.thinkingVisibilityOverrides?.clear();
    if (hidden) {
      this.hideThinkingBlock = false;
    }
    try {
      original.call(this, message, isStreaming);
    } finally {
      this.hideThinkingBlock = hidden;
    }
  };
  const record = patched as unknown as Record<symbol, unknown>;
  record[THINKING_PATCH_MARKER] = THINKING_PATCH_VERSION;
  record[THINKING_PATCH_ORIGINAL] = original;
  proto.updateContent = patched;
}

/**
 * Undo the prototype patch when this module instance is replaced (`/reload`)
 * or the process is quitting, so the extension leaves no host mutation behind
 * and the next module load can install a fresh wrapper bound to its own state.
 * Only unwraps our own wrapper; a method wrapped later by another extension is
 * left untouched.
 */
function restoreThinkingComponentPatch(): void {
  const proto = thinkingComponentPrototype();
  const current = proto?.updateContent;
  if (!proto || typeof current !== "function") {
    return;
  }
  const original = (current as unknown as Record<symbol, unknown>)[THINKING_PATCH_ORIGINAL];
  if (!isThinkingUpdateContentPatched(current) || typeof original !== "function") {
    return;
  }
  proto.updateContent = original as (message: unknown, isStreaming?: boolean) => void;
}

export function registerThinkingDisplay(pi: ExtensionAPI): void {
  ensureThinkingComponentUsesTransformer();

  pi.on("session_start", async (event, ctx) => {
    // Re-ensure defensively: the patch survives `/new`/`/resume`/`/fork` and is
    // re-installed by the new module after `/reload`.
    ensureThinkingComponentUsesTransformer();
    latestContext = ctx;
    hideVisibleThinking(ctx);
    applyHiddenThinkingLabel(ctx);
    if (event.reason === "reload") {
      scheduleHiddenLabelRefresh(ctx);
    }
  });

  pi.on("session_shutdown", (event) => {
    clearHideTimer();
    clearLabelRefreshTimer();
    latestContext = null;
    visibleThinkingMarkdown = null;
    sharedThinkingState.thinkingCollapsed = false;
    // `/new`, `/resume` and `/fork` keep this module loaded and continue using
    // the patch; `/reload` and quit replace/unload it, so restore the host method.
    if (event.reason === "reload" || event.reason === "quit") {
      restoreThinkingComponentPatch();
    }
  });

  pi.on("session_tree", async (_event, ctx) => {
    latestContext = ctx;
    hideVisibleThinking(ctx);
  });

  pi.on("session_compact", async (_event, ctx) => {
    latestContext = ctx;
    hideVisibleThinking(ctx);
  });

  pi.on("message_update", (event, ctx) => {
    if (event.message.role !== "assistant") {
      return;
    }
    latestContext = ctx;

    const update = event.assistantMessageEvent;
    if (update.type === "thinking_start") {
      if (startsNewThinkingRun(event.message.content)) {
        hideVisibleThinking(ctx);
      }
    } else if (update.type === "thinking_delta") {
      observeAssistantContent(event.message.content);
    } else if (update.type === "thinking_end") {
      observeAssistantContent(event.message.content);
    }
  });

  pi.on("message_end", (event, ctx) => {
    if (event.message.role !== "assistant") {
      return;
    }
    latestContext = ctx;
    const run = getLastThinkingRun(event.message.content);
    if (!run) {
      return;
    }
    visibleThinkingMarkdown = run.markdown;
    scheduleHide(ctx);
  });
}
