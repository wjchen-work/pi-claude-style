/**
 * Text extraction and preview helpers shared by the Claude Code style tool
 * renderers.
 */

import { getLanguageFromPath, highlightCode, type Theme } from "@earendil-works/pi-coding-agent";
import type { RenderResult } from "./types.ts";

/** Coerce an unknown argument value to text, handling nullish values like pi does. */
export function str(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return "";
  return null;
}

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

export function hasImage(result: RenderResult): boolean {
  return result.content.some((block) => block.type === "image");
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
