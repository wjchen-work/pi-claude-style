/**
 * Claude Code style renderers for pi's built-in `write` tool.
 */

import type { Component } from "@earendil-works/pi-tui";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { plural } from "../../../shared/text.ts";
import { getResultComponent } from "../components.ts";
import { memoBy, themeKey } from "../memo.ts";
import { displayPath, linkPath, pathArg } from "../paths.ts";
import { collapseSpec, pendingOrError, resultGutter, setCallLines } from "../render-kit.ts";
import { highlightContent, str } from "../text.ts";
import type { RenderContext, RenderOptions, RenderResult, WriteArgs } from "../types.ts";

const WRITE_PREVIEW_LINES = 10;

function countLines(content: string): number {
  if (!content) return 0;
  const parts = content.split("\n");
  return content.endsWith("\n") ? parts.length - 1 : parts.length;
}

export const writeRenderers = {
  renderCall(rawArgs: unknown, theme: Theme, context: RenderContext): Component {
    const args = (rawArgs ?? {}) as WriteArgs;
    const rawPath = str(args?.file_path ?? args?.path);
    const argsText = pathArg(rawPath, theme, context.cwd, "...");
    return setCallLines(context, theme, "Write", argsText);
  },

  renderResult(
    result: RenderResult,
    options: RenderOptions,
    theme: Theme,
    context: RenderContext,
  ): Component {
    const component = getResultComponent(context);
    const gutter = resultGutter(theme);
    const pending = pendingOrError(component, result, options, theme, context, gutter, "Writing…");
    if (pending) return pending;

    const args = (context.args ?? {}) as WriteArgs;
    const rawPath = str(args?.file_path ?? args?.path) ?? "";
    const content = str(args?.content) ?? "";
    const prepared = memoBy(context.state, "writeContent", [content], () => {
      const rawLines = content.replace(/\r/g, "").replace(/\t/g, "   ").split("\n");
      let totalLines = rawLines.length;
      while (totalLines > 0 && rawLines[totalLines - 1] === "") totalLines--;
      return { rawLines, totalLines, numLines: countLines(content) };
    });
    const { rawLines, totalLines, numLines } = prepared;

    const pathDisplay = rawPath
      ? linkPath(theme.bold(displayPath(rawPath, context.cwd)), rawPath, context.cwd)
      : theme.bold("(unknown file)");
    const head: string[] = [
      `Wrote ${theme.bold(String(numLines))} ${plural(numLines, "line")} to ${pathDisplay}`,
    ];
    const bodyLines: string[] = [];

    if (!content) {
      head.push(theme.fg("dim", "(No content)"));
    } else if (totalLines > 0) {
      // Collapsed, at most `WRITE_PREVIEW_LINES` logical lines can be visible
      // (each line wraps to at least one row); highlight only those and leave
      // the rest raw so a huge file is not highlighted just for row counting.
      const highlightCount = options.expanded
        ? totalLines
        : Math.min(totalLines, WRITE_PREVIEW_LINES);
      bodyLines.push(
        ...memoBy(
          context.state,
          "writeHighlight",
          [rawLines, rawPath, themeKey(theme), highlightCount],
          () =>
            highlightContent(
              rawLines.slice(0, highlightCount).join("\n"),
              rawPath || null,
              theme,
            ),
        ),
      );
      if (highlightCount < totalLines) {
        bodyLines.push(...rawLines.slice(highlightCount, totalLines));
      }
    }

    component.setLines(
      [...head, ...bodyLines],
      gutter,
      options.expanded
        ? undefined
        : collapseSpec(theme, head.length, 0, WRITE_PREVIEW_LINES, "line"),
    );
    return component;
  },
};
