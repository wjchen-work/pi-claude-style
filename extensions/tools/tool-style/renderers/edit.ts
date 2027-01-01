/**
 * Claude Code style renderers for pi's built-in `edit` (shown as `Update`)
 * tool.
 */

import type { Component } from "@earendil-works/pi-tui";
import { renderDiff, type EditToolDetails, type Theme } from "@earendil-works/pi-coding-agent";
import { plural } from "../../../shared/text.ts";
import { getResultComponent } from "../components.ts";
import { memoBy, themeKey } from "../memo.ts";
import { pathArg } from "../paths.ts";
import { collapseSpec, pendingOrError, resultGutter, setCallLines } from "../render-kit.ts";
import { str } from "../text.ts";
import type { EditArgs, RenderContext, RenderOptions, RenderResult } from "../types.ts";

const EDIT_DIFF_PREVIEW_LINES = 20;

function countDiffChanges(diff: string): { additions: number; removals: number } {
  let additions = 0;
  let removals = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) additions++;
    else if (line.startsWith("-") && !line.startsWith("---")) removals++;
  }
  return { additions, removals };
}

function formatEditSummary(additions: number, removals: number, theme: Theme): string {
  const parts: string[] = [];
  if (additions > 0) {
    parts.push(`Added ${theme.bold(String(additions))} ${plural(additions, "line")}`);
  }
  if (removals > 0) {
    const verb = additions === 0 ? "Removed" : "removed";
    parts.push(`${verb} ${theme.bold(String(removals))} ${plural(removals, "line")}`);
  }
  return parts.length > 0 ? parts.join(", ") : theme.fg("dim", "No changes");
}

export const editRenderers = {
  renderCall(rawArgs: unknown, theme: Theme, context: RenderContext): Component {
    const args = (rawArgs ?? {}) as EditArgs;
    const rawPath = str(args?.file_path ?? args?.path);
    const argsText = pathArg(rawPath, theme, context.cwd, "...");
    return setCallLines(context, theme, "Update", argsText);
  },

  renderResult(
    result: RenderResult,
    options: RenderOptions,
    theme: Theme,
    context: RenderContext,
  ): Component {
    const component = getResultComponent(context);
    const gutter = resultGutter(theme);
    const pending = pendingOrError(component, result, options, theme, context, gutter, "Editing…");
    if (pending) return pending;

    const details = result.details as EditToolDetails | undefined;
    const diff = details?.diff ?? "";
    const lines: string[] = [];

    if (diff) {
      const analyzed = memoBy(context.state, "editDiff", [diff, themeKey(theme)], () => {
        const { additions, removals } = countDiffChanges(diff);
        return {
          summary: formatEditSummary(additions, removals, theme),
          renderedDiff: renderDiff(diff).split("\n"),
        };
      });
      lines.push(analyzed.summary, ...analyzed.renderedDiff);
      component.setLines(
        lines,
        gutter,
        options.expanded
          ? undefined
          : collapseSpec(theme, 1, 0, EDIT_DIFF_PREVIEW_LINES, "line"),
      );
    } else {
      lines.push(theme.fg("dim", "No changes"));
      component.setLines(lines, gutter);
    }
    return component;
  },
};
