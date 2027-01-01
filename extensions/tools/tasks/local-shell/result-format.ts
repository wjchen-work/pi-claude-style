/**
 * Shared text formatting for bash and background-task results.
 *
 * Matches pi's native bash footer wording for truncated output and exit
 * statuses so the model sees the same conventions with or without
 * backgrounding.
 */

import {
  DEFAULT_MAX_BYTES,
  formatSize,
  type TruncationResult,
} from "@earendil-works/pi-coding-agent";

/** Where the full output went, or why saving it failed. */
export function fullOutputLabel(
  outputPath: string | undefined,
  outputError: string | undefined,
): string | undefined {
  if (outputError) return `Could not save the full output: ${outputError}`;
  if (outputPath) return `Full output: ${outputPath}`;
  return undefined;
}

/** pi's `[Showing lines ...]` footer for a truncated tail snapshot. */
export function truncationNotice(
  truncation: TruncationResult,
  lastLineBytes: number | undefined,
  outputPath: string | undefined,
  outputError: string | undefined,
): string {
  const label = fullOutputLabel(outputPath, outputError) ?? "Output truncated";
  const startLine = truncation.totalLines - truncation.outputLines + 1;
  const endLine = truncation.totalLines;
  if (truncation.lastLinePartial) {
    const lastLineSize = formatSize(lastLineBytes ?? 0);
    return `\n\n[Showing last ${formatSize(truncation.outputBytes)} of line ${startLine} (line is ${lastLineSize}). ${label}]`;
  }
  if (truncation.truncatedBy === "lines") {
    return `\n\n[Showing lines ${startLine}-${endLine} of ${truncation.totalLines}. ${label}]`;
  }
  return `\n\n[Showing lines ${startLine}-${endLine} of ${truncation.totalLines} (${formatSize(DEFAULT_MAX_BYTES)} limit). ${label}]`;
}

/** Append a status line below existing output (pi's `appendStatus`). */
export function appendStatus(text: string, status: string): string {
  return `${text ? `${text}\n\n` : ""}${status}`;
}

/**
 * Strip leading and trailing lines that contain only whitespace, preserving
 * whitespace inside content lines (Claude Code's `stripEmptyLines`). Keeps
 * outputs that are only newlines from looking like non-empty output.
 */
export function stripEmptyLines(content: string): string {
  const lines = content.split("\n");
  let start = 0;
  while (start < lines.length && lines[start]!.trim() === "") start++;
  let end = lines.length - 1;
  while (end >= start && lines[end]!.trim() === "") end--;
  if (start > end) return "";
  return lines.slice(start, end + 1).join("\n");
}
