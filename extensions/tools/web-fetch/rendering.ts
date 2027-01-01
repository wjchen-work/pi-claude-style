/**
 * Claude Code style renderers for `WebFetch`.
 *
 * Mirrors Claude Code's `WebFetchTool/UI.tsx`: the call row shows the URL, the
 * result summary is `Received <size> (<code> <codeText>)`, and the extracted
 * result text is available when expanded (with a dim line-count hint when
 * collapsed).
 */

import type { Component } from "@earendil-works/pi-tui";
import { formatSize, type Theme } from "@earendil-works/pi-coding-agent";
import { getResultComponent } from "../tool-style/components.ts";
import {
  collapseSpec,
  outputLines,
  pendingOrError,
  resultGutter,
  setCallLines,
} from "../tool-style/render-kit.ts";
import type { RenderContext, RenderOptions, RenderResult } from "../tool-style/types.ts";
import { str } from "../tool-style/text.ts";
import type { WebFetchDetails } from "./tool.ts";

function renderWebFetchCall(
  rawArgs: unknown,
  theme: Theme,
  context: RenderContext,
): Component {
  const url = str((rawArgs as { url?: unknown } | undefined)?.url)?.trim() ?? "";
  return setCallLines(
    context,
    theme,
    "WebFetch",
    url || theme.fg("error", "[invalid arg]"),
  );
}

function renderWebFetchResult(
  result: RenderResult,
  options: RenderOptions,
  theme: Theme,
  context: RenderContext,
): Component {
  const component = getResultComponent(context);
  const gutter = resultGutter(theme);
  const pending = pendingOrError(
    component,
    result,
    options,
    theme,
    context,
    gutter,
    "Fetching…",
  );
  if (pending) return pending;

  const details = result.details as Partial<WebFetchDetails> | undefined;
  const bytes = typeof details?.bytes === "number" ? details.bytes : 0;
  const code = typeof details?.code === "number" ? details.code : 0;
  const codeText = typeof details?.codeText === "string" ? details.codeText : "";
  const status = codeText ? `${code} ${codeText}` : `${code}`;
  const summary =
    theme.fg("toolOutput", "Received ") +
    theme.bold(formatSize(bytes)) +
    theme.fg("toolOutput", ` (${status})`);

  const body =
    typeof result.content[0]?.text === "string" ? result.content[0].text : "";
  const lines: string[] = [summary, ...outputLines(body.trim(), theme)];
  component.setLines(
    lines,
    gutter,
    options.expanded
      ? undefined
      : collapseSpec(theme, 1, 0, 3, "line"),
  );
  return component;
}

export { renderWebFetchCall, renderWebFetchResult };
