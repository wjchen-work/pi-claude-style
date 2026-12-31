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
  displayPath,
  errorResultLines,
  extractText,
  hasImage,
  highlightContent,
  linkPath,
  pathArg,
  plural,
  previewLines,
  previewRawLines,
  previewRenderedLines,
  outputLines,
  resultGutter,
  runningResult,
  setCallLines,
  splitNotice,
  str,
  trimTrailingEmptyLines,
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

  if (options.isPartial) {
    component.setLines(runningResult(theme, "Reading…"), gutter);
    return component;
  }
  if (context.isError) {
    component.setLines(errorResultLines(result, options, theme), gutter);
    return component;
  }

  const details = result.details as ReadDetails | undefined;
  const output = extractText(result);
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
      const rendered = trimTrailingEmptyLines(highlightContent(output, rawPath, theme));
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

function formatShellCommand(command: string, expanded: boolean): string {
  if (expanded) return command;
  const lines = command.split("\n");
  const needsLineTruncation = lines.length > MAX_COMMAND_DISPLAY_LINES;
  const needsCharTruncation = command.length > MAX_COMMAND_DISPLAY_CHARS;
  if (!needsLineTruncation && !needsCharTruncation) return command;

  let truncated = command;
  if (needsLineTruncation) {
    truncated = lines.slice(0, MAX_COMMAND_DISPLAY_LINES).join("\n");
  }
  if (truncated.length > MAX_COMMAND_DISPLAY_CHARS) {
    truncated = truncated.slice(0, MAX_COMMAND_DISPLAY_CHARS);
  }
  return `${truncated.trim()}…`;
}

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
        argsText = formatShellCommand(command, context.expanded);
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
      const output = extractText(result).trim();

      if (options.isPartial) {
        if (!output) {
          component.setLines(runningResult(theme), gutter);
          return component;
        }
        const tail = output.split("\n").slice(-COLLAPSED_OUTPUT_LINES);
        component.setLines(outputLines(tail.join("\n"), theme), gutter);
        return component;
      }

      if (context.isError) {
        component.setLines(errorResultLines(result, options, theme), gutter);
        return component;
      }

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

      const lines: string[] = [];
      if (!body) {
        lines.push(theme.fg("dim", "(No output)"));
      } else {
        lines.push(
          ...previewRawLines(
            body.split("\n"),
            options,
            theme,
            COLLAPSED_OUTPUT_LINES,
            "line",
            (line) => (line ? theme.fg("toolOutput", line) : ""),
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
      const warning = warningLine(theme, warnings);
      if (warning) lines.push(warning);

      component.setLines(lines, gutter);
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

    if (options.isPartial) {
      component.setLines(runningResult(theme, "Editing…"), gutter);
      return component;
    }
    if (context.isError) {
      component.setLines(errorResultLines(result, options, theme), gutter);
      return component;
    }

    const details = result.details as EditToolDetails | undefined;
    const diff = details?.diff ?? "";
    const lines: string[] = [];

    if (diff) {
      const { additions, removals } = countDiffChanges(diff);
      lines.push(formatEditSummary(additions, removals, theme));
      const renderedDiff = renderDiff(diff).split("\n");
      lines.push(...previewLines(renderedDiff, options, theme, EDIT_DIFF_PREVIEW_LINES, "line"));
    } else {
      lines.push(theme.fg("dim", "No changes"));
    }

    component.setLines(lines, gutter);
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

    if (options.isPartial) {
      component.setLines(runningResult(theme, "Writing…"), gutter);
      return component;
    }
    if (context.isError) {
      component.setLines(errorResultLines(result, options, theme), gutter);
      return component;
    }

    const args = (context.args ?? {}) as WriteArgs;
    const rawPath = str(args?.file_path ?? args?.path) ?? "";
    const content = str(args?.content) ?? "";
    const numLines = countLines(content);

    const pathDisplay = rawPath
      ? linkPath(theme.bold(displayPath(rawPath, context.cwd)), rawPath, context.cwd)
      : theme.bold("(unknown file)");
    const lines: string[] = [
      `Wrote ${theme.bold(String(numLines))} ${plural(numLines, "line")} to ${pathDisplay}`,
    ];

    if (!content) {
      lines.push(theme.fg("dim", "(No content)"));
    } else {
      const rawLines = content.replace(/\r/g, "").replace(/\t/g, "   ").split("\n");
      let totalLines = rawLines.length;
      while (totalLines > 0 && rawLines[totalLines - 1] === "") totalLines--;
      if (totalLines > 0) {
        lines.push(
          ...previewRenderedLines(
            totalLines,
            options,
            theme,
            WRITE_PREVIEW_LINES,
            "line",
            (count) =>
              highlightContent(rawLines.slice(0, count).join("\n"), rawPath || null, theme),
          ),
        );
      }
    }

    component.setLines(lines, gutter);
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
  const component = getResultComponent(context);
  const gutter = resultGutter(theme);

  if (options.isPartial) {
    component.setLines(runningResult(theme), gutter);
    return component;
  }
  if (context.isError) {
    component.setLines(errorResultLines(result, options, theme), gutter);
    return component;
  }

  const details = result.details as GrepToolDetails | undefined;
  const { body, notice } = splitNotice(extractText(result).trim());
  const lines: string[] = [];

  if (!body || body === "No matches found") {
    lines.push(theme.fg("dim", "No matches found"));
  } else {
    const matches = body.split("\n").filter((line) => line.trim() !== "");
    lines.push(`Found ${theme.bold(String(matches.length))} ${plural(matches.length, "line")}`);
    lines.push(
      ...previewRawLines(matches, options, theme, SEARCH_PREVIEW_LINES, "line", (line) =>
        theme.fg("toolOutput", line),
      ),
    );
  }

  const warnings: string[] = [];
  if (notice) {
    warnings.push(notice);
  } else {
    if (details?.matchLimitReached) warnings.push(`${details.matchLimitReached} matches limit`);
    if (details?.truncation?.truncated) {
      warnings.push(`${formatSize(details.truncation.maxBytes ?? DEFAULT_MAX_BYTES)} limit`);
    }
    if (details?.linesTruncated) warnings.push("some lines truncated");
  }
  const warning = warningLine(theme, warnings);
  if (warning) lines.push(warning);

  component.setLines(lines, gutter);
  return component;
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
  const component = getResultComponent(context);
  const gutter = resultGutter(theme);

  if (options.isPartial) {
    component.setLines(runningResult(theme), gutter);
    return component;
  }
  if (context.isError) {
    component.setLines(errorResultLines(result, options, theme), gutter);
    return component;
  }

  const details = result.details as FindToolDetails | undefined;
  const { body, notice } = splitNotice(extractText(result).trim());
  const lines: string[] = [];

  if (!body || body === "No files found matching pattern") {
    lines.push(theme.fg("dim", "No files found"));
  } else {
    const files = body.split("\n").filter((line) => line.trim() !== "");
    lines.push(`Found ${theme.bold(String(files.length))} ${plural(files.length, "file")}`);
    lines.push(
      ...previewRawLines(files, options, theme, SEARCH_PREVIEW_LINES, "file", (line) =>
        theme.fg("toolOutput", line),
      ),
    );
  }

  const warnings: string[] = [];
  if (notice) {
    warnings.push(notice);
  } else {
    if (details?.resultLimitReached) warnings.push(`${details.resultLimitReached} results limit`);
    if (details?.truncation?.truncated) {
      warnings.push(`${formatSize(details.truncation.maxBytes ?? DEFAULT_MAX_BYTES)} limit`);
    }
  }
  const warning = warningLine(theme, warnings);
  if (warning) lines.push(warning);

  component.setLines(lines, gutter);
  return component;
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
  const component = getResultComponent(context);
  const gutter = resultGutter(theme);

  if (options.isPartial) {
    component.setLines(runningResult(theme), gutter);
    return component;
  }
  if (context.isError) {
    component.setLines(errorResultLines(result, options, theme), gutter);
    return component;
  }

  const details = result.details as LsToolDetails | undefined;
  const { body, notice } = splitNotice(extractText(result).trim());
  const lines: string[] = [];

  if (!body || body === "(empty directory)") {
    lines.push(theme.fg("dim", "(empty directory)"));
  } else {
    const entries = body.split("\n").filter((line) => line.trim() !== "");
    lines.push(
      `Listed ${theme.bold(String(entries.length))} ${plural(entries.length, "entry", "entries")}`,
    );
    lines.push(
      ...previewRawLines(entries, options, theme, LIST_PREVIEW_LINES, "line", (line) =>
        theme.fg("toolOutput", line),
      ),
    );
  }

  const warnings: string[] = [];
  if (notice) {
    warnings.push(notice);
  } else {
    if (details?.entryLimitReached) warnings.push(`${details.entryLimitReached} entries limit`);
    if (details?.truncation?.truncated) {
      warnings.push(`${formatSize(details.truncation.maxBytes ?? DEFAULT_MAX_BYTES)} limit`);
    }
  }
  const warning = warningLine(theme, warnings);
  if (warning) lines.push(warning);

  component.setLines(lines, gutter);
  return component;
}
