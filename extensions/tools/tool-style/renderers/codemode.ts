/**
 * Claude Code style renderers for pi's `codemode` tool.
 *
 * Nested tool calls are summarized as Claude Code style rows (status glyph,
 * tool label, compact arguments, duration/cost) inside the `  ⎿  ` result
 * block, mirroring the built-in renderers' summaries and collapse hints.
 */

import type { Component } from "@earendil-works/pi-tui";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { plural } from "../../../shared/text.ts";
import { getResultComponent } from "../components.ts";
import { extractTextCached, styledBlock } from "../memo.ts";
import { skillNameFromArgs, skillNameFromPath } from "../paths.ts";
import {
  COLLAPSED_OUTPUT_LINES,
  collapseSpec,
  expandKey,
  outputWarnings,
  resultGutter,
  runningResult,
  setCallLines,
  warningTail,
} from "../render-kit.ts";
import { splitNotice, str, truncatePreview } from "../text.ts";
import type {
  CodemodeCall,
  CodemodeDetails,
  RenderContext,
  RenderOptions,
  RenderResult,
} from "../types.ts";
import { displayToolName, formatToolArgs } from "./generic.ts";

const SCRIPT_PREVIEW_LINES = 2;
const NESTED_ARGS_PREVIEW_CHARS = 80;
const CALL_PREVIEW_COUNT = 8;
const SCRIPT_PREVIEW_CHARS = 160;
const CODEMODE_HEADER = /^Script (completed|failed)\nWall time ([\d.]+) seconds\nOutput:\n/;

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

function nestedSkillName(call: CodemodeCall, parsed: unknown, cwd: string): string | undefined {
  if (call.name !== "read") return undefined;
  const direct = skillNameFromArgs(parsed, cwd);
  if (direct) return direct;
  if (!call.args) return undefined;
  // codemode truncates `call.args` to 200 chars, so JSON.parse can fail even
  // when the path itself is complete; recover it from the raw preview.
  const match = /"(?:file_path|path)"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(call.args);
  if (!match) return undefined;
  try {
    return skillNameFromPath(JSON.parse(`"${match[1]}"`), cwd);
  } catch {
    return undefined;
  }
}

function formatNestedCall(
  call: CodemodeCall,
  theme: Theme,
  expanded: boolean,
  parsed: unknown,
  cwd: string,
): string[] {
  const skillName = nestedSkillName(call, parsed, cwd);
  const title = skillName
    ? `${theme.bold("Skill")}(${skillName})`
    : theme.bold(nestedToolName(call.name));
  const parts = [callStatusGlyph(call.status, theme), title];
  if (!skillName) {
    const args = formatNestedArgs(parsed, call.args, expanded);
    if (args) parts.push(theme.fg("dim", args));
  }
  if (call.durationMs !== undefined) parts.push(theme.fg("dim", formatDuration(call.durationMs)));
  if (call.cost) parts.push(theme.fg("dim", formatCost(call.cost)));
  const lines = [parts.join(" ")];
  if (skillName && call.status === "ok") {
    lines.push("  Successfully loaded skill");
  }
  if (expanded && call.error) {
    lines.push(...call.error.split("\n").map((line) => `  ${theme.fg("error", line)}`));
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
  cwd: string,
): string[] {
  if (calls.length === 0) return [];
  const shown = options.expanded ? calls : calls.slice(-CALL_PREVIEW_COUNT);
  const hidden = calls.length - shown.length;
  const lines: string[] = [];
  if (hidden > 0) {
    lines.push(theme.fg("dim", `… +${hidden} ${plural(hidden, "earlier call")} (${expandKey()} to expand)`));
  }
  for (const call of shown) {
    lines.push(...formatNestedCall(call, theme, options.expanded, parsedFor(call), cwd));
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
          ...nestedCallLines(calls, options, theme, parsedFor, context.cwd),
        ],
        gutter,
        options.expanded
          ? undefined
          : collapseSpec(theme, 1, 0, CALL_PREVIEW_COUNT, "line"),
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
    head.push(...nestedCallLines(calls, options, theme, parsedFor, context.cwd));

    if (body) {
      const styleLine = failed
        ? (line: string) => (line ? theme.fg("error", line) : "")
        : (line: string) => (line ? theme.fg("toolOutput", line) : "");
      bodyLines.push(...styledBlock(context, "codemodeBody", body, theme, styleLine));
    } else if (!failed) {
      head.push(theme.fg("dim", "(No output)"));
    }

    const tail = warningTail(theme, outputWarnings(notice, details?.fullOutputPath));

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
