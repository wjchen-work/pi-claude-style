/**
 * Claude Code style renderers for pi's built-in search/list tools
 * (`grep`, `find`, `ls`), which share one list-result block.
 */

import type { Component } from "@earendil-works/pi-tui";
import {
  DEFAULT_MAX_BYTES,
  formatSize,
  type FindToolDetails,
  type GrepToolDetails,
  type LsToolDetails,
  type Theme,
} from "@earendil-works/pi-coding-agent";
import { plural } from "../../../shared/text.ts";
import { getResultComponent } from "../components.ts";
import { extractTextCached, memoBy, themeKey } from "../memo.ts";
import { displayPath, pathArg } from "../paths.ts";
import {
  collapseSpec,
  pendingOrError,
  resultGutter,
  setCallLines,
  warningTail,
} from "../render-kit.ts";
import { splitNotice, str } from "../text.ts";
import type {
  FindArgs,
  GrepArgs,
  LsArgs,
  RenderContext,
  RenderOptions,
  RenderResult,
} from "../types.ts";

const SEARCH_PREVIEW_LINES = 5;
const LIST_PREVIEW_LINES = 10;

function patternArgs(pattern: string | null, rawPath: string | null, cwd: string, theme: Theme): string {
  const parts: string[] = [];
  parts.push(pattern === null ? theme.fg("error", "[invalid arg]") : `pattern: "${pattern}"`);
  if (rawPath) {
    parts.push(`path: "${displayPath(rawPath, cwd)}"`);
  }
  return parts.join(", ");
}

interface ListResultConfig {
  /** Body text that means "nothing found". */
  emptyBody: string;
  /** Dim line shown when nothing was found. */
  emptyText: string;
  /** Count summary line for the parsed items. */
  countLine: (count: number) => string;
  /** Noun used by the expand hint. */
  noun: string;
  maxLines: number;
  /** Warnings derived from details when the result has no trailing notice. */
  warnings: (details: unknown) => string[];
}

/** Shared result block for grep/find/ls style list output. */
function renderListResult(
  result: RenderResult,
  options: RenderOptions,
  theme: Theme,
  context: RenderContext,
  config: ListResultConfig,
): Component {
  const component = getResultComponent(context);
  const gutter = resultGutter(theme);
  const pending = pendingOrError(component, result, options, theme, context, gutter);
  if (pending) return pending;

  const { body, notice } = splitNotice(extractTextCached(result, context).trim());
  const head: string[] = [];
  const bodyLines: string[] = [];

  if (!body || body === config.emptyBody) {
    head.push(theme.fg("dim", config.emptyText));
  } else {
    const styledItems = memoBy(context.state, "listItems", [body, themeKey(theme)], () =>
      body
        .split("\n")
        .filter((line) => line.trim() !== "")
        .map((line) => theme.fg("toolOutput", line)),
    );
    head.push(config.countLine(styledItems.length));
    bodyLines.push(...styledItems);
  }

  const warnings: string[] = [];
  if (notice) warnings.push(notice);
  else warnings.push(...config.warnings(result.details));
  const tail = warningTail(theme, warnings);

  component.setLines(
    [...head, ...bodyLines, ...tail],
    gutter,
    options.expanded
      ? undefined
      : collapseSpec(theme, head.length, tail.length, config.maxLines, config.noun),
  );
  return component;
}

export function renderGrepCall(rawArgs: unknown, theme: Theme, context: RenderContext): Component {
  const args = (rawArgs ?? {}) as GrepArgs;
  const pattern = str(args?.pattern);
  const rawPath = str(args?.path);
  const argsText = patternArgs(pattern, rawPath, context.cwd, theme);
  return setCallLines(context, theme, "Search", argsText);
}

export function renderGrepResult(
  result: RenderResult,
  options: RenderOptions,
  theme: Theme,
  context: RenderContext,
): Component {
  return renderListResult(result, options, theme, context, {
    emptyBody: "No matches found",
    emptyText: "No matches found",
    countLine: (count) => `Found ${theme.bold(String(count))} ${plural(count, "line")}`,
    noun: "line",
    maxLines: SEARCH_PREVIEW_LINES,
    warnings: (rawDetails) => {
      const details = rawDetails as GrepToolDetails | undefined;
      const warnings: string[] = [];
      if (details?.matchLimitReached) warnings.push(`${details.matchLimitReached} matches limit`);
      if (details?.truncation?.truncated) {
        warnings.push(`${formatSize(details.truncation.maxBytes ?? DEFAULT_MAX_BYTES)} limit`);
      }
      if (details?.linesTruncated) warnings.push("some lines truncated");
      return warnings;
    },
  });
}

export function renderFindCall(rawArgs: unknown, theme: Theme, context: RenderContext): Component {
  const args = (rawArgs ?? {}) as FindArgs;
  const pattern = str(args?.pattern);
  const rawPath = str(args?.path);
  const argsText = patternArgs(pattern, rawPath, context.cwd, theme);
  return setCallLines(context, theme, "Search", argsText);
}

export function renderFindResult(
  result: RenderResult,
  options: RenderOptions,
  theme: Theme,
  context: RenderContext,
): Component {
  return renderListResult(result, options, theme, context, {
    emptyBody: "No files found matching pattern",
    emptyText: "No files found",
    countLine: (count) => `Found ${theme.bold(String(count))} ${plural(count, "file")}`,
    noun: "file",
    maxLines: SEARCH_PREVIEW_LINES,
    warnings: (rawDetails) => {
      const details = rawDetails as FindToolDetails | undefined;
      const warnings: string[] = [];
      if (details?.resultLimitReached) warnings.push(`${details.resultLimitReached} results limit`);
      if (details?.truncation?.truncated) {
        warnings.push(`${formatSize(details.truncation.maxBytes ?? DEFAULT_MAX_BYTES)} limit`);
      }
      return warnings;
    },
  });
}

export function renderLsCall(rawArgs: unknown, theme: Theme, context: RenderContext): Component {
  const args = (rawArgs ?? {}) as LsArgs;
  const rawPath = str(args?.path) ?? "";
  const argsText = pathArg(rawPath, theme, context.cwd, ".");
  return setCallLines(context, theme, "List", argsText);
}

export function renderLsResult(
  result: RenderResult,
  options: RenderOptions,
  theme: Theme,
  context: RenderContext,
): Component {
  return renderListResult(result, options, theme, context, {
    emptyBody: "(empty directory)",
    emptyText: "(empty directory)",
    countLine: (count) =>
      `Listed ${theme.bold(String(count))} ${plural(count, "entry", "entries")}`,
    noun: "line",
    maxLines: LIST_PREVIEW_LINES,
    warnings: (rawDetails) => {
      const details = rawDetails as LsToolDetails | undefined;
      const warnings: string[] = [];
      if (details?.entryLimitReached) warnings.push(`${details.entryLimitReached} entries limit`);
      if (details?.truncation?.truncated) {
        warnings.push(`${formatSize(details.truncation.maxBytes ?? DEFAULT_MAX_BYTES)} limit`);
      }
      return warnings;
    },
  });
}
