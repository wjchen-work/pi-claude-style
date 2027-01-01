/**
 * Claude Code style renderers for pi's built-in tools.
 *
 * Each renderer mirrors the corresponding Claude Code UI:
 * - the call header is `● Tool(args)` with the bullet colored by tool state
 *   (dim while running, green on success, red on error) instead of pi's
 *   background-colored shell;
 * - the result is a `  ⎿  ` block whose summary reads like Claude Code
 *   (`Read 42 lines`, `Added 2 lines, removed 1 line`, `Wrote 10 lines to
 *   foo.ts`, `Found 3 files`, `(No output)`);
 * - long output collapses to a few lines with a dim
 *   `… +N lines (ctrl+e to expand)` hint, and expands with ctrl+e.
 */

import type { Component } from "@earendil-works/pi-tui";
import {
  DEFAULT_MAX_BYTES,
  formatSize,
  renderDiff,
  type BashToolDetails,
  type EditToolDetails,
  type FindToolDetails,
  type GrepToolDetails,
  type LsToolDetails,
  type ReadToolDetails,
  type Theme,
} from "@earendil-works/pi-coding-agent";
import type {
  EditArgs,
  FindArgs,
  GrepArgs,
  LsArgs,
  ReadArgs,
  RenderContext,
  RenderOptions,
  RenderResult,
  ShellArgs,
  WriteArgs,
} from "./types.ts";
import { getResultComponent } from "./components.ts";
import {
  COLLAPSED_OUTPUT_LINES,
  collapseSpec,
  displayPath,
  extractTextCached,
  hasImage,
  highlightContent,
  linkPath,
  memoBy,
  pathArg,
  pendingOrError,
  plural,
  outputLines,
  resultGutter,
  runningResult,
  setCallLines,
  skillNameFromArgs,
  splitNotice,
  str,
  styledBlock,
  themeKey,
  trimTrailingEmptyLines,
  truncatePreview,
  warningLine,
} from "./format.ts";

/** Bash details in newer pi versions also report a full-output error. */
interface ShellDetails extends BashToolDetails {
  fullOutputError?: string;
}

/** Read details in newer pi versions report a model without image support. */
interface ReadDetails extends ReadToolDetails {
  imageUnsupportedByModel?: string;
}

const MAX_COMMAND_DISPLAY_LINES = 2;
const MAX_COMMAND_DISPLAY_CHARS = 160;
const EDIT_DIFF_PREVIEW_LINES = 20;
const SEARCH_PREVIEW_LINES = 5;
const WRITE_PREVIEW_LINES = 10;
const LIST_PREVIEW_LINES = 10;

// =========================================================================
// Read
// =========================================================================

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

// =========================================================================
// Shell (bash / powershell)
// =========================================================================

/** Shell renderers shared by bash and powershell (only the label differs). */
export function createShellRenderers(toolName: string) {
  return {
    renderCall(rawArgs: unknown, theme: Theme, context: RenderContext): Component {
      const args = (rawArgs ?? {}) as ShellArgs;
      const command = str(args?.command);
      let argsText: string;
      if (command === null) {
        argsText = theme.fg("error", "[invalid arg]");
      } else if (!command) {
        argsText = theme.fg("toolOutput", "...");
      } else {
        argsText = truncatePreview(
          command,
          MAX_COMMAND_DISPLAY_LINES,
          MAX_COMMAND_DISPLAY_CHARS,
          context.expanded,
        );
      }
      return setCallLines(context, theme, toolName, argsText);
    },

    renderResult(
      result: RenderResult,
      options: RenderOptions,
      theme: Theme,
      context: RenderContext,
    ): Component {
      const component = getResultComponent(context);
      const gutter = resultGutter(theme);
      const output = extractTextCached(result, context).trim();

      if (options.isPartial) {
        if (!output) {
          component.setLines(runningResult(theme), gutter);
          return component;
        }
        const tail = output.split("\n").slice(-COLLAPSED_OUTPUT_LINES);
        component.setLines(
          outputLines(tail.join("\n"), theme),
          gutter,
          options.expanded
            ? undefined
            : collapseSpec(theme, 0, 0, COLLAPSED_OUTPUT_LINES, "line"),
        );
        return component;
      }

      const pending = pendingOrError(component, result, options, theme, context, gutter);
      if (pending) return pending;

      const details = result.details as ShellDetails | undefined;
      const truncation = details?.truncation;
      const fullOutputPath = details?.fullOutputPath;
      const fullOutputError = details?.fullOutputError;
      let body = output;

      // The model-facing footer names the file or why it could not be saved;
      // the warning line below reports the same thing.
      const footerMarker = fullOutputPath ?? fullOutputError;
      if (truncation?.truncated && footerMarker && body.endsWith("]")) {
        const footerStart = body.lastIndexOf("\n\n[");
        if (footerStart !== -1 && body.slice(footerStart).includes(footerMarker)) {
          body = body.slice(0, footerStart).trimEnd();
        }
      }

      const head: string[] = [];
      const bodyLines: string[] = [];
      if (!body) {
        head.push(theme.fg("dim", "(No output)"));
      } else {
        bodyLines.push(
          ...styledBlock(context, "shellBody", body, theme, (line) =>
            line ? theme.fg("toolOutput", line) : "",
          ),
        );
      }

      const warnings: string[] = [];
      if (fullOutputPath) {
        warnings.push(`Full output: ${fullOutputPath}`);
      } else if (fullOutputError) {
        warnings.push(`Could not save the full output: ${fullOutputError}`);
      }
      if (truncation?.truncated) {
        if (truncation.truncatedBy === "lines") {
          warnings.push(
            `Truncated: showing ${truncation.outputLines} of ${truncation.totalLines} lines`,
          );
        } else {
          warnings.push(
            `Truncated: ${truncation.outputLines} lines shown (${formatSize(truncation.maxBytes ?? DEFAULT_MAX_BYTES)} limit)`,
          );
        }
      }
      const tail: string[] = [];
      const warning = warningLine(theme, warnings);
      if (warning) tail.push(warning);

      component.setLines(
        [...head, ...bodyLines, ...tail],
        gutter,
        options.expanded
          ? undefined
          : collapseSpec(theme, head.length, tail.length, COLLAPSED_OUTPUT_LINES, "line"),
      );
      return component;
    },
  };
}

// =========================================================================
// Edit
// =========================================================================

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

// =========================================================================
// Write
// =========================================================================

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

// =========================================================================
// Grep
// =========================================================================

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
  const tail: string[] = [];
  const warning = warningLine(theme, warnings);
  if (warning) tail.push(warning);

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

// =========================================================================
// Find
// =========================================================================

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

// =========================================================================
// Ls
// =========================================================================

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
