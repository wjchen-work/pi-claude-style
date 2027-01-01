/**
 * Formatting helpers shared by the Claude Code style tool renderers.
 */

import { homedir } from "node:os";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { getCapabilities, hyperlink } from "@earendil-works/pi-tui";
import {
  getLanguageFromPath,
  highlightCode,
  keyText,
  type Theme,
  type ThemeColor,
} from "@earendil-works/pi-coding-agent";
import type { RenderContext, RenderOptions, RenderResult } from "./types.ts";
import { getCallComponent, type CollapseSpec, type ToolCallLine, type ToolResultBlock } from "./components.ts";

/** Claude Code's bullet glyph (`BLACK_CIRCLE` in `figures.ts`). */
export const TOOL_BULLET = process.platform === "darwin" ? "⏺" : "●";

/** Claude Code's result gutter (`MessageResponse`): 2 spaces, `⎿`, 2 spaces. */
export const RESULT_GUTTER = "  ⎿  ";

/** pi's default expand keybinding, used when it cannot be read. */
const FALLBACK_EXPAND_KEY = "ctrl+e";

/** Maximum collapsed output lines, matching Claude Code's `MAX_LINES_TO_SHOW`. */
export const COLLAPSED_OUTPUT_LINES = 3;

/** Maximum collapsed lines for error results (`MAX_RENDERED_LINES`). */
export const COLLAPSED_ERROR_LINES = 10;

export function str(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return "";
  return null;
}

/** Cached home directory; used to shorten paths on every render. */
const HOME_DIR = homedir();

// eslint-disable-next-line no-control-regex
const ANSI_PATTERN = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b\[[0-9;?]*[ -/]*[@-~]/g;

/** Strip terminal escape sequences so tool output cannot corrupt the TUI. */
export function stripAnsi(text: string): string {
  if (!text.includes("\u001b")) return text;
  return text.replace(ANSI_PATTERN, "");
}

/** Text blocks of a tool result, joined the way pi joins them. */
export function extractText(result: RenderResult): string {
  let out = "";
  let first = true;
  for (const block of result.content) {
    if (block.type !== "text") continue;
    if (!first) out += "\n";
    first = false;
    const text = stripAnsi(block.text ?? "");
    out += text.includes("\r") ? text.replace(/\r/g, "") : text;
  }
  return out;
}

/**
 * Cache a derived value on the tool row's renderer state, keyed by inputs
 * compared with `===`. pi hands out one `state` object per tool call, so the
 * cache survives across streaming re-renders.
 */
export function memoBy<T>(
  state: Record<string, unknown>,
  slot: string,
  inputs: readonly unknown[],
  compute: () => T,
): T {
  const entry = state[slot] as { inputs: readonly unknown[]; value: T } | undefined;
  if (entry && sameInputs(entry.inputs, inputs)) return entry.value;
  const value = compute();
  state[slot] = { inputs, value };
  return value;
}

function sameInputs(a: readonly unknown[], b: readonly unknown[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Identity of the active theme's ANSI output, so memoized styled lines are
 * recomputed after a theme switch.
 */
export function themeKey(theme: Theme): string {
  return (
    `${theme.getColorMode()}|${theme.getFgAnsi("toolOutput")}|${theme.getFgAnsi("error")}` +
    `|${theme.getFgAnsi("success")}|${theme.getFgAnsi("dim")}`
  );
}

/** `extractText` memoized per tool row, keyed on the result content. */
export function extractTextCached(result: RenderResult, context: RenderContext): string {
  const last = result.content[result.content.length - 1];
  const lastLength = last?.type === "text" ? (last.text?.length ?? 0) : -1;
  return memoBy(context.state, "text", [result.content, result.content.length, lastLength], () =>
    extractText(result),
  );
}

export function hasImage(result: RenderResult): boolean {
  return result.content.some((block) => block.type === "image");
}

export function plural(count: number, singular: string, pluralForm = `${singular}s`): string {
  return count === 1 ? singular : pluralForm;
}

/** Dim gutter that prefixes Claude Code result blocks. */
export function resultGutter(theme: Theme): string {
  return theme.fg("dim", RESULT_GUTTER);
}

/** Read the configured expand keybinding, falling back to pi's default. */
export function expandKey(): string {
  try {
    return keyText("app.tools.expand") || FALLBACK_EXPAND_KEY;
  } catch {
    return FALLBACK_EXPAND_KEY;
  }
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
 * Style every line of a text block, memoized per tool row on the raw text and
 * theme so streaming re-renders and expand toggles skip redundant work.
 */
export function styledBlock(
  context: RenderContext,
  slot: string,
  text: string,
  theme: Theme,
  style: (line: string) => string,
): string[] {
  return memoBy(context.state, slot, [text, themeKey(theme)], () => {
    const lines = text.split("\n");
    const out: string[] = new Array(lines.length);
    for (let i = 0; i < lines.length; i++) out[i] = style(lines[i] ?? "");
    return out;
  });
}

/**
 * Shorten a path the way Claude Code's `getDisplayPath` does: relative to the
 * working directory when inside it, `~`-prefixed when inside the home
 * directory, otherwise as typed.
 */
export function displayPath(rawPath: string, cwd: string): string {
  if (!rawPath) return rawPath;
  const absolute = isAbsolute(rawPath) ? rawPath : resolve(cwd, rawPath);
  const rel = relative(cwd, absolute);
  if (rel === "") return ".";
  if (!rel.startsWith("..") && !isAbsolute(rel)) return rel;
  const home = HOME_DIR;
  if (absolute === home) return "~";
  if (absolute.startsWith(home + sep)) return `~${absolute.slice(home.length)}`;
  return rawPath;
}

/** Wrap styled path text in an OSC 8 file link when the terminal supports it. */
export function linkPath(styledText: string, rawPath: string, cwd: string): string {
  if (!getCapabilities().hyperlinks) return styledText;
  const absolute = isAbsolute(rawPath) ? rawPath : resolve(cwd, rawPath);
  return hyperlink(styledText, pathToFileURL(absolute).href);
}

/** Render a path argument, handling invalid and missing values like pi does. */
export function pathArg(
  rawPath: string | null,
  theme: Theme,
  cwd: string,
  fallback = "...",
): string {
  if (rawPath === null) return theme.fg("error", "[invalid arg]");
  if (!rawPath) return theme.fg("toolOutput", fallback);
  return linkPath(displayPath(rawPath, cwd), rawPath, cwd);
}

/**
 * Skill name when a path points at a `SKILL.md`, using the same rule as pi's
 * read classification: the parent directory name.
 */
export function skillNameFromPath(rawPath: string | null, cwd: string): string | undefined {
  if (!rawPath) return undefined;
  const absolute = isAbsolute(rawPath) ? rawPath : resolve(cwd, rawPath);
  if (basename(absolute) !== "SKILL.md") return undefined;
  return basename(dirname(absolute)) || "SKILL.md";
}

/** Skill name when a `read`-style args object points at a `SKILL.md`. */
export function skillNameFromArgs(args: unknown, cwd: string): string | undefined {
  if (args === null || typeof args !== "object" || Array.isArray(args)) return undefined;
  const record = args as { file_path?: unknown; path?: unknown };
  return skillNameFromPath(str(record.file_path ?? record.path), cwd);
}

/** Syntax highlight file content for expanded previews. */
export function highlightContent(content: string, rawPath: string | null, theme: Theme): string[] {
  const normalized = content.replace(/\r/g, "").replace(/\t/g, "   ");
  const lang = rawPath ? getLanguageFromPath(rawPath) : undefined;
  if (lang) return highlightCode(normalized, lang);
  return normalized.split("\n").map((line) => (line ? theme.fg("toolOutput", line) : ""));
}

export function trimTrailingEmptyLines(lines: string[]): string[] {
  let end = lines.length;
  while (end > 0 && lines[end - 1] === "") end--;
  return lines.slice(0, end);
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

/**
 * Truncate a long multi-line snippet to `maxLines` lines and `maxChars` chars
 * for collapsed call headers; expanded mode keeps the full text.
 */
export function truncatePreview(
  text: string,
  maxLines: number,
  maxChars: number,
  expanded: boolean,
): string {
  if (expanded) return text;
  const lines = text.split("\n");
  const needsLineTruncation = lines.length > maxLines;
  const needsCharTruncation = text.length > maxChars;
  if (!needsLineTruncation && !needsCharTruncation) return text;

  let truncated = text;
  if (needsLineTruncation) {
    truncated = lines.slice(0, maxLines).join("\n");
  }
  if (truncated.length > maxChars) {
    truncated = truncated.slice(0, maxChars);
  }
  return `${truncated.trim()}…`;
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

/** Split pi's trailing `\n\n[...]` tool notice from the result body. */
export function splitNotice(text: string): { body: string; notice: string | null } {
  if (!text.endsWith("]")) {
    return { body: text, notice: null };
  }
  let index = text.indexOf("\n\n[");
  while (index !== -1) {
    const notice = text.slice(index + 3, -1);
    if (notice.length > 0) {
      return { body: text.slice(0, index).trimEnd(), notice };
    }
    index = text.indexOf("\n\n[", index + 1);
  }
  return { body: text, notice: null };
}
