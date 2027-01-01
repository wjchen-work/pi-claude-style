/**
 * Claude Code style renderers for pi's built-in `read` tool, including the
 * `SKILL.md` -> `Skill` call/result presentation.
 */

import type { Component } from "@earendil-works/pi-tui";
import type { ReadToolDetails, Theme } from "@earendil-works/pi-coding-agent";
import { plural } from "../../../shared/text.ts";
import { getResultComponent } from "../components.ts";
import { extractTextCached, memoBy, themeKey } from "../memo.ts";
import { pathArg, skillNameFromArgs } from "../paths.ts";
import { pendingOrError, resultGutter, setCallLines } from "../render-kit.ts";
import { hasImage, highlightContent, str, trimTrailingEmptyLines } from "../text.ts";
import type { ReadArgs, RenderContext, RenderOptions, RenderResult } from "../types.ts";

/** Read details in newer pi versions report a model without image support. */
interface ReadDetails extends ReadToolDetails {
  imageUnsupportedByModel?: string;
}

export function renderReadCall(rawArgs: unknown, theme: Theme, context: RenderContext): Component {
  const args = (rawArgs ?? {}) as ReadArgs;
  const skillName = skillNameFromArgs(args, context.cwd);
  if (skillName) {
    return setCallLines(context, theme, "Skill", skillName);
  }

  const rawPath = str(args?.file_path ?? args?.path);
  let argsText = pathArg(rawPath, theme, context.cwd, "...");
  const offset = args?.offset;
  const limit = args?.limit;

  // Claude Code shows the line range only in verbose/expanded mode.
  if (context.expanded && (offset !== undefined || limit !== undefined)) {
    const start = offset ?? 1;
    const range =
      limit !== undefined ? `lines ${start}-${start + limit - 1}` : `from line ${start}`;
    argsText += ` · ${range}`;
  }

  return setCallLines(context, theme, "Read", argsText);
}

export function renderReadResult(
  result: RenderResult,
  options: RenderOptions,
  theme: Theme,
  context: RenderContext,
): Component {
  const component = getResultComponent(context);
  const gutter = resultGutter(theme);
  const skillName = skillNameFromArgs(context.args, context.cwd);
  const pending = pendingOrError(
    component,
    result,
    options,
    theme,
    context,
    gutter,
    skillName ? "Initializing…" : "Reading…",
  );
  if (pending) return pending;

  if (skillName) {
    component.setLines(["Successfully loaded skill"], gutter);
    return component;
  }

  const details = result.details as ReadDetails | undefined;
  const output = extractTextCached(result, context);
  const lines: string[] = [];

  if (hasImage(result)) {
    lines.push("Read image");
  } else {
    const body = output.trimEnd();
    const contentLines = body ? body.split("\n") : [];
    const count = details?.truncation?.truncated
      ? details.truncation.outputLines
      : contentLines.length;
    lines.push(`Read ${theme.bold(String(count))} ${plural(count, "line")}`);

    if (options.expanded && contentLines.length > 0) {
      const args = (context.args ?? {}) as ReadArgs;
      const rawPath = str(args?.file_path ?? args?.path);
      const rendered = memoBy(
        context.state,
        "readHighlight",
        [output, rawPath, themeKey(theme)],
        () => trimTrailingEmptyLines(highlightContent(output, rawPath, theme)),
      );
      lines.push(...rendered);
    }
  }

  if (details?.imageUnsupportedByModel) {
    lines.push(
      theme.fg(
        "warning",
        `[${details.imageUnsupportedByModel} does not support images; it saw a placeholder instead]`,
      ),
    );
  }

  component.setLines(lines, gutter);
  return component;
}
