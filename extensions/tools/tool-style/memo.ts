/**
 * Per-tool-row memoization helpers for the Claude Code style renderers.
 *
 * pi hands out one `state` object per tool call, so caches stored there
 * survive streaming re-renders and expand toggles without leaking across rows.
 */

import type { Theme } from "@earendil-works/pi-coding-agent";
import type { RenderContext, RenderResult } from "./types.ts";
import { extractText } from "./text.ts";

/** Element-wise identity comparison used by line and input caches. */
export function sameItems<T>(a: readonly T[], b: readonly T[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Cache a derived value on the tool row's renderer state, keyed by inputs
 * compared with `===`.
 */
export function memoBy<T>(
  state: Record<string, unknown>,
  slot: string,
  inputs: readonly unknown[],
  compute: () => T,
): T {
  const entry = state[slot] as { inputs: readonly unknown[]; value: T } | undefined;
  if (entry && sameItems(entry.inputs, inputs)) return entry.value;
  const value = compute();
  state[slot] = { inputs, value };
  return value;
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
