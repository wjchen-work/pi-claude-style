/**
 * Claude Code style renderers for tools without a dedicated built-in shape:
 * the `codemode` tool, MCP tools, pi's tool-search/resource tools, and any
 * tool registered by another extension.
 *
 * They follow the same layout as the built-in renderers: `● Tool(args)` call
 * headers and `  ⎿  ` result blocks with Claude Code summaries, collapsed
 * previews and dim `… +N lines (ctrl+e to expand)` hints.
 */

import type { Component } from "@earendil-works/pi-tui";
import type { Theme } from "@earendil-works/pi-coding-agent";
import type {
  CodemodeCall,
  CodemodeDetails,
  GenericDetails,
  RenderContext,
  RenderOptions,
  RenderResult,
} from "./types.ts";
import { getResultComponent } from "./components.ts";
import {
  COLLAPSED_OUTPUT_LINES,
  collapseSpec,
  expandKey,
  extractTextCached,
  hasImage,
  memoBy,
  pendingOrError,
  plural,
  resultGutter,
  runningResult,
  setCallLines,
  splitNotice,
  str,
  styledBlock,
  truncatePreview,
  warningLine,
} from "./format.ts";

const ARG_PREVIEW_CHARS = 160;
const ARG_VALUE_PREVIEW_CHARS = 60;
const SCRIPT_PREVIEW_LINES = 2;
const NESTED_ARGS_PREVIEW_CHARS = 80;
const CALL_PREVIEW_COUNT = 8;
const SCRIPT_PREVIEW_CHARS = 160;
const CODEMODE_HEADER = /^Script (completed|failed)\nWall time ([\d.]+) seconds\nOutput:\n/;

/**
 * Claude Code names built-in tools in PascalCase (`Read`, `Bash`, `Search`).
 * MCP tools show as `server/tool`; snake_case names from other extensions
 * become `PascalCase`, and names that are already mixed-case stay as written.
 */
export function displayToolName(toolName: string): string {
  const mcp = /^mcp__(.+?)__(.+)$/.exec(toolName);
  if (mcp) return `${mcp[1]}/${mcp[2]}`;
  if (/^[a-z][a-z0-9_]*$/.test(toolName) && toolName.includes("_")) {
    return toolName
      .split("_")
      .filter(Boolean)
      .map((part) => `${part[0]!.toUpperCase()}${part.slice(1)}`)
      .join("");
  }
  return toolName;
}

function previewValue(value: unknown, limit: number): string {
  let text: string;
  if (typeof value === "string") {
    text = JSON.stringify(value);
  } else {
    try {
      text = JSON.stringify(value) ?? String(value);
    } catch {
      text = String(value);
    }
  }
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

function expandedValue(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

/**
 * Compact `key: value, key: value` argument summary; expanded mode lists one
 * `key: value` per line with pretty-printed JSON for non-string values.
 */
export function formatToolArgs(args: unknown, expanded: boolean): string {
  if (args === null || args === undefined) return "";
  const entries =
    typeof args === "object" && !Array.isArray(args)
      ? Object.entries(args as Record<string, unknown>)
      : ([["args", args]] as Array<[string, unknown]>);
  const visible = entries.filter(([, value]) => value !== undefined);
  if (visible.length === 0) return "";

  if (expanded) {
    return visible.map(([key, value]) => `${key}: ${expandedValue(value)}`).join("\n");
  }
  const joined = visible
    .map(([key, value]) => `${key}: ${previewValue(value, ARG_VALUE_PREVIEW_CHARS)}`)
    .join(", ");
  return joined.length > ARG_PREVIEW_CHARS ? `${joined.slice(0, ARG_PREVIEW_CHARS - 1)}…` : joined;
}

/** Generic renderers for any tool: `● Name(args)` and a `⎿` output block. */
export function createGenericRenderers(displayName: string) {
  return {
    renderCall(rawArgs: unknown, theme: Theme, context: RenderContext): Component {
      const argsText = memoBy(context.state, "genericCallArgs", [rawArgs, context.expanded], () =>
        formatToolArgs(rawArgs, context.expanded),
      );
      return setCallLines(context, theme, displayName, argsText);
    },

    renderResult(
      result: RenderResult,
      options: RenderOptions,
      theme: Theme,
      context: RenderContext,
    ): Component {
      const component = getResultComponent(context);
      const gutter = resultGutter(theme);
      const pending = pendingOrError(component, result, options, theme, context, gutter);
      if (pending) return pending;

      const details = result.details as GenericDetails | undefined;
      const { body, notice } = splitNotice(extractTextCached(result, context).trim());
      const head: string[] = [];
      const bodyLines: string[] = [];

      if (body) {
        bodyLines.push(
          ...styledBlock(context, "genericBody", body, theme, (line) =>
            line ? theme.fg("toolOutput", line) : "",
          ),
        );
      } else if (hasImage(result)) {
        head.push("Returned image");
      } else {
        head.push(theme.fg("dim", "(No output)"));
      }

      const warnings: string[] = [];
      if (notice) warnings.push(notice);
      else if (details?.fullOutputPath) warnings.push(`Full output: ${details.fullOutputPath}`);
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
// Codemode
// =========================================================================

function formatScript(code: string, expanded: boolean): string {
  return truncatePreview(code, SCRIPT_PREVIEW_LINES, SCRIPT_PREVIEW_CHARS, expanded);
}

function formatDuration(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
}

function callStatusGlyph(status: CodemodeCall["status"], theme: Theme): string {
  switch (status) {
    case "running":
      return theme.fg("dim", "…");
    case "ok":
      return theme.fg("success", "✓");
    case "error":
      return theme.fg("error", "✗");
    case "cancelled":
      return theme.fg("dim", "⊘");
  }
}

/** Built-in tools use the same Claude Code labels as their dedicated renderers. */
const NESTED_TOOL_LABELS: Record<string, string> = {
  read: "Read",
  bash: "Bash",
  powershell: "PowerShell",
  edit: "Update",
  write: "Write",
  grep: "Search",
  find: "Search",
  ls: "List",
  codemode: "Codemode",
};

function nestedToolName(toolName: string): string {
  return NESTED_TOOL_LABELS[toolName] ?? displayToolName(toolName);
}

function parseCallArgs(raw: string | undefined): unknown {
  if (!raw) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

/** Compact nested-call arguments: a single string value shows as-is, otherwise `key: value`. */
function formatNestedArgs(parsed: unknown, raw: string | undefined, expanded: boolean): string {
  if (!raw) return "";
  let text: string;
  if (parsed === undefined) {
    text = raw.replace(/\s+/g, " ").trim();
  } else if (typeof parsed === "string") {
    text = parsed.replace(/\s+/g, " ").trim();
  } else if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
    const entries = Object.entries(parsed as Record<string, unknown>).filter(
      ([, value]) => value !== undefined,
    );
    if (entries.length === 1 && typeof entries[0]![1] === "string") {
      text = (entries[0]![1] as string).replace(/\s+/g, " ").trim();
    } else {
      text = formatToolArgs(parsed, false);
    }
  } else {
    text = formatToolArgs(parsed, false);
  }
  if (expanded || text.length <= NESTED_ARGS_PREVIEW_CHARS) return text;
  return `${text.slice(0, NESTED_ARGS_PREVIEW_CHARS - 1)}…`;
}

/** Cents for larger amounts, two significant digits for the fractions of a cent. */
function formatCost(cost: number): string {
  return `$${cost >= 0.01 ? cost.toFixed(2) : cost.toPrecision(2)}`;
}

function formatNestedCall(
  call: CodemodeCall,
  theme: Theme,
  expanded: boolean,
  parsed: unknown,
): string[] {
  const parts = [
    callStatusGlyph(call.status, theme),
    theme.bold(nestedToolName(call.name)),
  ];
  const args = formatNestedArgs(parsed, call.args, expanded);
  if (args) parts.push(theme.fg("dim", args));
  if (call.durationMs !== undefined) parts.push(theme.fg("dim", formatDuration(call.durationMs)));
  if (call.cost) parts.push(theme.fg("dim", formatCost(call.cost)));
  const lines = [parts.join(" ")];
  if (expanded && call.error) {
    lines.push(...call.error.split("\n").map((line) => `  ${theme.fg("error", line)}`));
  }
  return lines;
}

/** Skill name when a nested `read` loads a `SKILL.md`, mirroring pi's read classification. */
function skillNameForCall(call: CodemodeCall, parsed: unknown): string | undefined {
  if (call.name !== "read") return undefined;
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
  const args = parsed as { file_path?: unknown; path?: unknown };
  const rawPath = str(args.file_path ?? args.path);
  if (!rawPath) return undefined;
  const parts = rawPath.split(/[\\/]/).filter(Boolean);
  if (parts[parts.length - 1] !== "SKILL.md") return undefined;
  return parts.length >= 2 ? parts[parts.length - 2]! : "SKILL.md";
}

/** `[skill] name` lines for skills loaded by the script, deduplicated in call order. */
function skillLines(calls: CodemodeCall[], theme: Theme, parsedFor: (call: CodemodeCall) => unknown): string[] {
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const call of calls) {
    const name = skillNameForCall(call, parsedFor(call));
    if (!name || seen.has(name)) continue;
    seen.add(name);
    lines.push(
      theme.fg("customMessageLabel", "\x1b[1m[skill]\x1b[22m ") +
        theme.fg("customMessageText", name),
    );
  }
  return lines;
}

/**
 * Nested call rows: all calls when expanded, the latest few when collapsed,
 * with a dim hint for the earlier calls that were hidden.
 */
function nestedCallLines(
  calls: CodemodeCall[],
  options: RenderOptions,
  theme: Theme,
  parsedFor: (call: CodemodeCall) => unknown,
): string[] {
  if (calls.length === 0) return [];
  const shown = options.expanded ? calls : calls.slice(-CALL_PREVIEW_COUNT);
  const hidden = calls.length - shown.length;
  const lines: string[] = [];
  if (hidden > 0) {
    lines.push(theme.fg("dim", `… +${hidden} ${plural(hidden, "earlier call")} (${expandKey()} to expand)`));
  }
  for (const call of shown) {
    lines.push(...formatNestedCall(call, theme, options.expanded, parsedFor(call)));
  }
  return lines;
}

export const codemodeRenderers = {
  renderCall(rawArgs: unknown, theme: Theme, context: RenderContext): Component {
    const args = (rawArgs ?? {}) as { code?: unknown };
    const code = str(args?.code);
    let argsText: string;
    if (code === null) {
      argsText = theme.fg("error", "[invalid arg]");
    } else if (!code) {
      argsText = theme.fg("toolOutput", "...");
    } else {
      argsText = formatScript(code, context.expanded);
    }
    return setCallLines(context, theme, "Codemode", argsText);
  },

  renderResult(
    result: RenderResult,
    options: RenderOptions,
    theme: Theme,
    context: RenderContext,
  ): Component {
    const component = getResultComponent(context);
    const gutter = resultGutter(theme);
    const details = result.details as CodemodeDetails | undefined;
    const calls = details?.calls ?? [];
    // Parse each nested call's arguments once per render (used by skill and call rows).
    const parsedArgs = new Map<CodemodeCall, unknown>();
    const parsedFor = (call: CodemodeCall): unknown => {
      if (parsedArgs.has(call)) return parsedArgs.get(call);
      const parsed = parseCallArgs(call.args);
      parsedArgs.set(call, parsed);
      return parsed;
    };

    if (options.isPartial) {
      const label =
        calls.length > 0
          ? `Running… (${calls.length} ${plural(calls.length, "tool call")})`
          : "Running…";
      component.setLines(
        [
          ...runningResult(theme, label),
          ...skillLines(calls, theme, parsedFor),
          ...nestedCallLines(calls, options, theme, parsedFor),
        ],
        gutter,
      );
      return component;
    }

    const raw = extractTextCached(result, context);
    const header = CODEMODE_HEADER.exec(raw);
    const failed = header?.[1] === "failed" || context.isError;
    const wallTime = header?.[2];
    const { body, notice } = splitNotice((header ? raw.slice(header[0].length) : raw).trim());
    const head: string[] = [];
    const bodyLines: string[] = [];
    const tail: string[] = [];

    const summary: string[] = [];
    if (wallTime !== undefined) {
      const duration = theme.bold(`${wallTime}s`);
      summary.push(failed ? `Failed in ${duration}` : `Completed in ${duration}`);
    } else {
      summary.push(failed ? theme.fg("error", "Failed") : "Completed");
    }
    if (calls.length > 0) {
      summary.push(`${theme.bold(String(calls.length))} ${plural(calls.length, "tool call")}`);
    }
    const failedCalls = calls.filter((call) => call.status === "error").length;
    if (failedCalls > 0) {
      summary.push(theme.fg("error", `${failedCalls} failed`));
    }
    head.push(summary.join(" · "));
    head.push(...skillLines(calls, theme, parsedFor));
    head.push(...nestedCallLines(calls, options, theme, parsedFor));

    if (body) {
      const styleLine = failed
        ? (line: string) => (line ? theme.fg("error", line) : "")
        : (line: string) => (line ? theme.fg("toolOutput", line) : "");
      bodyLines.push(...styledBlock(context, "codemodeBody", body, theme, styleLine));
    } else if (!failed) {
      head.push(theme.fg("dim", "(No output)"));
    }

    const warnings: string[] = [];
    if (notice) warnings.push(notice);
    else if (details?.fullOutputPath) warnings.push(`Full output: ${details.fullOutputPath}`);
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
