/**
 * Formatting helpers shared by the Claude Code style tool renderers.
 */

import { homedir } from "node:os";
import { isAbsolute, relative, resolve, sep } from "node:path";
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
import { ToolCallLine } from "./components.ts";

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

// eslint-disable-next-line no-control-regex
const ANSI_PATTERN = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b\[[0-9;?]*[ -/]*[@-~]/g;

/** Strip terminal escape sequences so tool output cannot corrupt the TUI. */
export function stripAnsi(text: string): string {
  return text.replace(ANSI_PATTERN, "");
}

/** Text blocks of a tool result, joined the way pi joins them. */
export function extractText(result: RenderResult): string {
  return result.content
    .filter((block) => block.type === "text")
    .map((block) => stripAnsi(block.text ?? "").replace(/\r/g, ""))
    .join("\n");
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
 * Show at most `max` lines in collapsed mode. Claude Code shows one extra line
 * instead of a `+1 line` hint, so mirror that.
 *
 * `renderVisible` is only asked for the lines that end up on screen, so
 * callers can skip styling/highlighting lines hidden by the collapse.
 */
export function previewRenderedLines(
  total: number,
  options: RenderOptions,
  theme: Theme,
  max: number,
  singular: string,
  renderVisible: (count: number) => string[],
  pluralForm?: string,
): string[] {
  if (options.expanded || total <= max || total === max + 1) {
    return renderVisible(total);
  }
  const hidden = total - max;
  return [...renderVisible(max), expandHint(theme, hidden, plural(hidden, singular, pluralForm))];
}

/** `previewRenderedLines` for already-styled lines. */
export function previewLines(
  lines: string[],
  options: RenderOptions,
  theme: Theme,
  max: number,
  singular: string,
  pluralForm?: string,
): string[] {
  return previewRenderedLines(
    lines.length,
    options,
    theme,
    max,
    singular,
    (count) => lines.slice(0, count),
    pluralForm,
  );
}

/** `previewRenderedLines` for raw lines styled on demand. */
export function previewRawLines(
  lines: string[],
  options: RenderOptions,
  theme: Theme,
  max: number,
  singular: string,
  style: (line: string) => string,
  pluralForm?: string,
): string[] {
  return previewRenderedLines(
    lines.length,
    options,
    theme,
    max,
    singular,
    (count) => lines.slice(0, count).map(style),
    pluralForm,
  );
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
  const home = homedir();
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

/** Reuse/update the call component with a fresh header. */
export function setCallLines(
  context: RenderContext,
  theme: Theme,
  toolName: string,
  argsText: string,
): ToolCallLine {
  const component =
    context.lastComponent instanceof ToolCallLine ? context.lastComponent : new ToolCallLine();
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

/** Claude Code's fallback error rendering: red text, truncated to 10 lines. */
export function errorResultLines(
  result: RenderResult,
  options: RenderOptions,
  theme: Theme,
): string[] {
  const raw = extractText(result).trim();
  let message = raw;
  if (!message) {
    message = "Tool execution failed";
  } else if (!/^(?:Error|Cancelled)\b/.test(message)) {
    message = `Error: ${message}`;
  }
  const lines = message.split("\n");
  const max = options.expanded ? lines.length : COLLAPSED_ERROR_LINES;
  const shown = lines.slice(0, max).map((line) => theme.fg("error", line));
  const remaining = lines.length - max;
  if (remaining > 0) {
    shown.push(expandHint(theme, remaining, plural(remaining, "line"), "to see all"));
  }
  return shown;
}

/** Split pi's trailing `\n\n[...]` tool notice from the result body. */
export function splitNotice(text: string): { body: string; notice: string | null } {
  const match = text.match(/\n\n\[([\s\S]+)\]$/);
  if (!match || match.index === undefined) {
    return { body: text, notice: null };
  }
  return { body: text.slice(0, match.index).trimEnd(), notice: match[1] ?? null };
}
