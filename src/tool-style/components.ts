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
 * Result block: the first visual line carries Claude Code's `  ⎿  ` gutter,
 * every continuation line is indented to align with the content column.
 */
export class ToolResultBlock implements Component {
  private lines: string[] = [];
  private prefix = "";
  private indent = "";
  private prefixWidth = 0;
  private cachedWidth: number | undefined;
  private cachedLines: string[] | undefined;

  setLines(lines: string[], prefix: string): void {
    // Streaming re-renders often produce identical lines; keep the render cache.
    if (this.prefix === prefix && sameLines(this.lines, lines)) return;
    this.lines = lines;
    this.prefix = prefix;
    this.prefixWidth = visibleWidth(prefix);
    this.indent = " ".repeat(this.prefixWidth);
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
    const prefixWidth = this.prefixWidth;
    const indent = this.indent;
    const bodyWidth = Math.max(1, safeWidth - prefixWidth);
    const out: string[] = [];

    for (let i = 0; i < this.lines.length; i++) {
      const line = this.lines[i] ?? "";
      const wrapped = line === "" ? [""] : wrapTextWithAnsi(line, bodyWidth);
      for (let j = 0; j < wrapped.length; j++) {
        const gutter = i === 0 && j === 0 ? this.prefix : indent;
        out.push(gutter + (wrapped[j] ?? ""));
      }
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
