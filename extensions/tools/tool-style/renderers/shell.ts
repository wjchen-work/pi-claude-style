/**
 * Claude Code style renderers for pi's built-in shell tools (`bash` and
 * `powershell`); only the call label differs between them.
 *
 * Follows Claude Code's Bash tool display: the first-line `# comment` label or
 * `description` as the collapsed call label, `sed -i` edits shown like file
 * edits, `(No output)` / `Done` / exit-code interpretations for empty results,
 * image results summarized instead of dumping base64, and compact summaries
 * for read/search/list commands. Classification, `noOutputExpected` and
 * `exitCodeInterpretation` come from result details computed once when the
 * command finished, so rendering never re-parses historical commands.
 */

import type { Component } from "@earendil-works/pi-tui";
import {
  DEFAULT_MAX_BYTES,
  formatSize,
  type BashToolDetails,
  type Theme,
} from "@earendil-works/pi-coding-agent";
import { plural } from "../../../shared/text.ts";
import {
  extractBashCommentLabel,
  parseSedEditTarget,
} from "../../tasks/local-shell/command-classify.ts";
import { getResultComponent } from "../components.ts";
import { extractTextCached, memoBy, styledBlock, themeKey } from "../memo.ts";
import { pathArg } from "../paths.ts";
import {
  COLLAPSED_OUTPUT_LINES,
  collapseSpec,
  expandHint,
  outputLines,
  pendingOrError,
  resultGutter,
  runningResult,
  setCallLines,
  warningTail,
} from "../render-kit.ts";
import { hasImage, str, truncatePreview } from "../text.ts";
import type { RenderContext, RenderOptions, RenderResult, ShellArgs } from "../types.ts";

/** Bash tool details extended with the fields our bash tool reports. */
interface ShellDetails extends BashToolDetails {
  backgrounded?: boolean;
  backgroundedByUser?: boolean;
  exitCodeInterpretation?: string;
  noOutputExpected?: boolean;
  isImage?: boolean;
  search?: boolean;
  read?: boolean;
  list?: boolean;
  elapsedSeconds?: number;
  timeoutSeconds?: number;
}

type ShellKind = "list" | "search" | "read";

const MAX_COMMAND_DISPLAY_LINES = 2;
const MAX_COMMAND_DISPLAY_CHARS = 160;

function shellKind(details: ShellDetails | undefined): ShellKind | undefined {
  if (!details) return undefined;
  if (details.list) return "list";
  if (details.search) return "search";
  if (details.read) return "read";
  return undefined;
}

function formatRunningLabel(details: ShellDetails | undefined): string {
  const elapsed = details?.elapsedSeconds;
  if (typeof elapsed !== "number") return "Running…";
  const timeoutSeconds = details?.timeoutSeconds;
  return typeof timeoutSeconds === "number"
    ? `Running… ${elapsed}s (timeout ${timeoutSeconds}s)`
    : `Running… ${elapsed}s`;
}

/** One-line dim summary replacing read/search/list output while collapsed. */
function collapsedSummary(
  context: RenderContext,
  kind: ShellKind,
  body: string,
  theme: Theme,
): string {
  return memoBy(context.state, "shellSummary", [kind, body, themeKey(theme)], () => {
    const count = body
      .split("\n")
      .filter((line) => line.trim() !== "" && line.trim() !== "--").length;
    switch (kind) {
      case "list":
        return theme.fg("dim", `Listed ${count} ${plural(count, "entry", "entries")}`);
      case "search":
        return theme.fg("dim", `Searched ${count} ${plural(count, "line")}`);
      case "read":
        return theme.fg("dim", `Read ${count} ${plural(count, "line")}`);
    }
  });
}

/** Shell renderers shared by bash and powershell (only the label differs). */
export function createShellRenderers(toolName: string) {
  return {
    renderCall(rawArgs: unknown, theme: Theme, context: RenderContext): Component {
      const args = (rawArgs ?? {}) as ShellArgs;
      const command = str(args?.command);
      if (command === null) {
        return setCallLines(context, theme, toolName, theme.fg("error", "[invalid arg]"));
      }
      if (!command) {
        return setCallLines(context, theme, toolName, theme.fg("toolOutput", "..."));
      }

      // `sed -i` edits are file edits: render them like the edit tool does.
      const sedTarget = parseSedEditTarget(command);
      if (sedTarget) {
        return setCallLines(context, theme, "Update", pathArg(sedTarget, theme, context.cwd, "..."));
      }

      // Collapsed calls show the human-readable label the model wrote
      // (description or first-line # comment); expanded calls show the command.
      const description = str(args?.description)?.trim() ?? "";
      const label = context.expanded
        ? undefined
        : description || extractBashCommentLabel(command);
      const argsText = truncatePreview(
        label ?? command,
        MAX_COMMAND_DISPLAY_LINES,
        MAX_COMMAND_DISPLAY_CHARS,
        context.expanded,
      );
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
      const details = result.details as ShellDetails | undefined;

      if (options.isPartial) {
        if (!output) {
          component.setLines(runningResult(theme, formatRunningLabel(details)), gutter);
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

      if (details?.isImage || hasImage(result)) {
        component.setLines(
          [theme.fg("dim", "[Image data detected and sent to the model]")],
          gutter,
        );
        return component;
      }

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
        const emptyLabel =
          details?.exitCodeInterpretation ?? (details?.noOutputExpected ? "Done" : "(No output)");
        head.push(theme.fg("dim", emptyLabel));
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
      const tail = warningTail(theme, warnings);

      const kind = options.expanded ? undefined : shellKind(details);
      if (kind && bodyLines.length > 0) {
        const summary = collapsedSummary(context, kind, body, theme);
        component.setLines(
          [summary, expandHint(theme, bodyLines.length, "line"), ...tail],
          gutter,
        );
        return component;
      }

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
