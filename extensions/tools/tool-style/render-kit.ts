/**
 * Rendering kit shared by every Claude Code style tool renderer: constants,
 * call headers, result gutters, collapse hints and pending/error states.
 */

import type { Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import { RESULT_GUTTER, TOOL_BULLET } from "../../shared/claude-code.ts";
import { resolveKeybinding } from "../../shared/keys.ts";
import { plural } from "../../shared/text.ts";
import {
  getCallComponent,
  type CollapseSpec,
  type ToolCallLine,
  type ToolResultBlock,
} from "./components.ts";
import { themeKey } from "./memo.ts";
import { extractText } from "./text.ts";
import type { RenderContext, RenderOptions, RenderResult } from "./types.ts";

/** pi's default expand keybinding, used when it cannot be read. */
const FALLBACK_EXPAND_KEY = "ctrl+e";

/** Maximum collapsed output lines, matching Claude Code's `MAX_LINES_TO_SHOW`. */
export const COLLAPSED_OUTPUT_LINES = 3;

/** Maximum collapsed lines for error results (`MAX_RENDERED_LINES`). */
export const COLLAPSED_ERROR_LINES = 10;

/** Dim gutter that prefixes Claude Code result blocks. */
export function resultGutter(theme: Theme): string {
  return theme.fg("dim", RESULT_GUTTER);
}

/** Read the configured expand keybinding, falling back to pi's default. */
export function expandKey(): string {
  return resolveKeybinding("app.tools.expand", FALLBACK_EXPAND_KEY);
}

/** Claude Code's dim `… +N lines (ctrl+o to expand)` hint. */
export function expandHint(
  theme: Theme,
  hidden: number,
  noun: string,
  action = "to expand",
): string {
  return theme.fg("dim", `… +${hidden} ${noun} (${expandKey()} ${action})`);
}

/**
 * Collapse spec for a result block: `prefixLines` leading lines (summaries) and
 * `suffixLines` trailing lines (warnings) are always shown, while the region
 * between them is capped to `maxVisualLines` visual lines (wrapped rows
 * counted). Expanded mode passes no spec at all.
 */
export function collapseSpec(
  theme: Theme,
  prefixLines: number,
  suffixLines: number,
  maxVisualLines: number,
  singular: string,
  pluralForm?: string,
  action = "to expand",
): CollapseSpec {
  return {
    prefixLines,
    suffixLines,
    maxVisualLines,
    hint: (hidden) => expandHint(theme, hidden, plural(hidden, singular, pluralForm), action),
    key: `${expandKey()}|${themeKey(theme)}|${singular}|${pluralForm ?? ""}|${action}`,
  };
}

/**
 * Build the Claude Code tool call header lines:
 *   `● ToolName(args)` — bullet colored by state, tool name bold.
 */
export function buildCallLines(
  theme: Theme,
  context: RenderContext,
  toolName: string,
  argsText: string,
): string[] {
  const statusColor: ThemeColor = context.isPartial
    ? "dim"
    : context.isError
      ? "error"
      : "success";
  const bullet = theme.fg(statusColor, TOOL_BULLET);
  const name = theme.bold(toolName);

  if (!argsText) {
    return [`${bullet} ${name}`];
  }

  const [first = "", ...rest] = argsText.split("\n");
  if (rest.length === 0) {
    return [`${bullet} ${name}(${first})`];
  }

  const lines = [`${bullet} ${name}(${first}`];
  rest.forEach((line, index) => {
    lines.push(index === rest.length - 1 ? `${line})` : line);
  });
  return lines;
}

/** Reuse/update the call component with a fresh header. */
export function setCallLines(
  context: RenderContext,
  theme: Theme,
  toolName: string,
  argsText: string,
): ToolCallLine {
  const component = getCallComponent(context);
  component.setLines(buildCallLines(theme, context, toolName, argsText));
  return component;
}

/** Dim placeholder line shown while a tool is still running. */
export function runningResult(theme: Theme, label = "Running…"): string[] {
  return [theme.fg("dim", label)];
}

/** Tool output lines colored like pi's `toolOutput` theme color. */
export function outputLines(text: string, theme: Theme): string[] {
  return text.split("\n").map((line) => (line ? theme.fg("toolOutput", line) : ""));
}

/** Dim warning line for `[a. b]`-style notices, or null without warnings. */
export function warningLine(theme: Theme, warnings: string[]): string | null {
  return warnings.length > 0 ? theme.fg("warning", `[${warnings.join(". ")}]`) : null;
}

/** Warning lines for a result tail (empty when there are none). */
export function warningTail(theme: Theme, warnings: string[]): string[] {
  const line = warningLine(theme, warnings);
  return line ? [line] : [];
}

/** Notice line or full-output path for tools that append pi's `[Full output: ...]` notice. */
export function outputWarnings(
  notice: string | null,
  fullOutputPath: string | undefined,
): string[] {
  if (notice) return [notice];
  return fullOutputPath ? [`Full output: ${fullOutputPath}`] : [];
}

/**
 * Shared `isPartial` / `isError` handling for result renderers. Returns the
 * component when it handled the state, or `null` to continue normal rendering.
 */
export function pendingOrError(
  component: ToolResultBlock,
  result: RenderResult,
  options: RenderOptions,
  theme: Theme,
  context: RenderContext,
  gutter: string,
  runningLabel = "Running…",
): ToolResultBlock | null {
  if (options.isPartial) {
    component.setLines(runningResult(theme, runningLabel), gutter);
    return component;
  }
  if (context.isError) {
    component.setLines(
      errorResultLines(result, theme),
      gutter,
      options.expanded
        ? undefined
        : collapseSpec(theme, 0, 0, COLLAPSED_ERROR_LINES, "line", undefined, "to see all"),
    );
    return component;
  }
  return null;
}

/** Claude Code's fallback error rendering: red text, truncated to 10 lines. */
export function errorResultLines(result: RenderResult, theme: Theme): string[] {
  const raw = extractText(result).trim();
  let message = raw;
  if (!message) {
    message = "Tool execution failed";
  } else if (!/^(?:Error|Cancelled)\b/.test(message)) {
    message = `Error: ${message}`;
  }
  return message.split("\n").map((line) => theme.fg("error", line));
}
