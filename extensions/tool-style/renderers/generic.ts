/**
 * Claude Code style renderers for tools without a dedicated built-in shape:
 * MCP tools, pi's tool-search/resource tools, and tools registered by other
 * extensions. They follow the same layout as the built-in renderers:
 * `● Tool(args)` call headers and `  ⎿  ` result blocks with Claude Code
 * summaries, collapsed previews and dim `… +N lines (ctrl+e to expand)` hints.
 */

import type { Component } from "@earendil-works/pi-tui";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { getResultComponent } from "../components.ts";
import { extractTextCached, memoBy, styledBlock } from "../memo.ts";
import {
  COLLAPSED_OUTPUT_LINES,
  collapseSpec,
  outputWarnings,
  pendingOrError,
  resultGutter,
  setCallLines,
  warningTail,
} from "../render-kit.ts";
import { hasImage, splitNotice } from "../text.ts";
import type { GenericDetails, RenderContext, RenderOptions, RenderResult } from "../types.ts";

const ARG_PREVIEW_CHARS = 160;
const ARG_VALUE_PREVIEW_CHARS = 60;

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
}
