/**
 * Claude Code style renderers for pi's built-in shell tools (`bash` and
 * `powershell`); only the call label differs between them.
 */

import type { Component } from "@earendil-works/pi-tui";
import {
  DEFAULT_MAX_BYTES,
  formatSize,
  type BashToolDetails,
  type Theme,
} from "@earendil-works/pi-coding-agent";
import { getResultComponent } from "../components.ts";
import { extractTextCached, styledBlock } from "../memo.ts";
import {
  COLLAPSED_OUTPUT_LINES,
  collapseSpec,
  outputLines,
  pendingOrError,
  resultGutter,
  runningResult,
  setCallLines,
  warningTail,
} from "../render-kit.ts";
import { str, truncatePreview } from "../text.ts";
import type { RenderContext, RenderOptions, RenderResult, ShellArgs } from "../types.ts";

/** Bash details in newer pi versions also report a full-output error. */
interface ShellDetails extends BashToolDetails {
  fullOutputError?: string;
}

const MAX_COMMAND_DISPLAY_LINES = 2;
const MAX_COMMAND_DISPLAY_CHARS = 160;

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
      const tail = warningTail(theme, warnings);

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
