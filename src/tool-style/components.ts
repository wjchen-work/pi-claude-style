/**
 * TUI components for the Claude Code style tool rows.
 *
 * Pi's default tool shell wraps every row in a colored background (`Box` with
 * `toolPendingBg` / `toolSuccessBg` / `toolErrorBg`). Claude Code instead uses
 * plain text: a `●` bullet whose color signals the tool state, and a `  ⎿  `
 * gutter for the result block. These components draw exactly that.
 */

import type { Component } from "@earendil-works/pi-tui";
import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { RenderContext } from "./types.ts";

/**
 * Tool call header: `● Tool(args)`.
 *
 * Each line is truncated to the viewport width (Claude Code keeps the tool
 * call on one line and truncates long arguments instead of wrapping them).
 */
function sameLines(a: readonly string[], b: readonly string[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export class ToolCallLine implements Component {
  private lines: string[] = [];
  private cachedWidth: number | undefined;
  private cachedLines: string[] | undefined;

  setLines(lines: string[]): void {
    // Streaming re-renders often produce identical lines; keep the render cache.
    if (sameLines(this.lines, lines)) return;
    this.lines = lines;
    this.cachedWidth = undefined;
    this.cachedLines = undefined;
  }

  invalidate(): void {
    this.cachedWidth = undefined;
    this.cachedLines = undefined;
  }

  render(width: number): string[] {
    if (this.cachedLines && this.cachedWidth === width) {
      return this.cachedLines;
    }
    const maxWidth = Math.max(1, width);
    const rendered = this.lines.map((line) => truncateToWidth(line, maxWidth, "…"));
    this.cachedWidth = width;
    this.cachedLines = rendered;
    return rendered;
  }
}

/**
 * How a result block collapses its middle region when it does not fit.
 *
 * The region between the leading `prefixLines` (summaries) and trailing
 * `suffixLines` (warnings) is limited to `maxVisualLines` **visual** lines, so
 * a single long line (minified JSON, long diff line, ...) wraps within the
 * budget instead of filling the whole screen.
 */
export interface CollapseSpec {
  /** Leading logical lines that are always shown. */
  prefixLines: number;
  /** Trailing logical lines that are always shown. */
  suffixLines: number;
  /** Maximum visual lines kept from the region between prefix and suffix. */
  maxVisualLines: number;
  /** Styled hint appended when visual lines are hidden. */
  hint: (hidden: number) => string;
  /** Identity of the hint text, so cached renders refresh when it changes. */
  key: string;
}

function wrapResultLine(line: string, width: number): string[] {
  return line === "" ? [""] : wrapTextWithAnsi(line, width);
}

/**
 * Result block: the first visual line carries Claude Code's `  ⎿  ` gutter,
 * every continuation line is indented to align with the content column.
 */
export class ToolResultBlock implements Component {
  private lines: string[] = [];
  private prefix = "";
  private indent = "";
  private prefixWidth = 0;
  private collapse: CollapseSpec | undefined;
  private collapseKey = "";
  private cachedWidth: number | undefined;
  private cachedLines: string[] | undefined;

  setLines(lines: string[], prefix: string, collapse?: CollapseSpec): void {
    const collapseKey = collapse
      ? `${collapse.prefixLines}|${collapse.suffixLines}|${collapse.maxVisualLines}|${collapse.key}`
      : "";
    // Streaming re-renders often produce identical lines; keep the render cache.
    if (this.prefix === prefix && this.collapseKey === collapseKey && sameLines(this.lines, lines)) {
      return;
    }
    this.lines = lines;
    this.prefix = prefix;
    this.prefixWidth = visibleWidth(prefix);
    this.indent = " ".repeat(this.prefixWidth);
    this.collapse = collapse;
    this.collapseKey = collapseKey;
    this.cachedWidth = undefined;
    this.cachedLines = undefined;
  }

  invalidate(): void {
    this.cachedWidth = undefined;
    this.cachedLines = undefined;
  }

  render(width: number): string[] {
    if (this.cachedLines && this.cachedWidth === width) {
      return this.cachedLines;
    }
    const safeWidth = Math.max(1, width);
    const bodyWidth = Math.max(1, safeWidth - this.prefixWidth);
    const rows: string[] = [];
    const lines = this.lines;
    const collapse = this.collapse;

    if (!collapse) {
      for (const line of lines) rows.push(...wrapResultLine(line, bodyWidth));
    } else {
      const total = lines.length;
      const prefixEnd = Math.min(collapse.prefixLines, total);
      const suffixStart = Math.max(prefixEnd, total - collapse.suffixLines);

      for (let i = 0; i < prefixEnd; i++) {
        rows.push(...wrapResultLine(lines[i] ?? "", bodyWidth));
      }

      const maxVisualLines = Math.max(0, collapse.maxVisualLines);
      let shown = 0;
      let hidden = 0;
      let overflow: string | undefined;
      for (let i = prefixEnd; i < suffixStart; i++) {
        for (const row of wrapResultLine(lines[i] ?? "", bodyWidth)) {
          if (shown < maxVisualLines) {
            rows.push(row);
            shown++;
          } else {
            if (hidden === 0) overflow = row;
            hidden++;
          }
        }
      }

      if (hidden === 1 && overflow !== undefined) {
        // Claude Code shows one extra line instead of a `+1 line` hint.
        rows.push(overflow);
      } else if (hidden > 0) {
        rows.push(truncateToWidth(collapse.hint(hidden), bodyWidth, "…"));
      }

      for (let i = suffixStart; i < total; i++) {
        rows.push(...wrapResultLine(lines[i] ?? "", bodyWidth));
      }
    }

    const prefix = this.prefix;
    const indent = this.indent;
    const out: string[] = new Array(rows.length);
    for (let i = 0; i < rows.length; i++) {
      out[i] = (i === 0 ? prefix : indent) + (rows[i] ?? "");
    }

    this.cachedWidth = width;
    this.cachedLines = out;
    return out;
  }
}

/** Reuse the previous call component when pi renders an update in place. */
export function getCallComponent(context: RenderContext): ToolCallLine {
  return context.lastComponent instanceof ToolCallLine ? context.lastComponent : new ToolCallLine();
}

/** Reuse the previous result component when pi renders an update in place. */
export function getResultComponent(context: RenderContext): ToolResultBlock {
  return context.lastComponent instanceof ToolResultBlock ? context.lastComponent : new ToolResultBlock();
}
