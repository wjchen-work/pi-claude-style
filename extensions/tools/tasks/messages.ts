/**
 * Task notifications for background tasks.
 *
 * Sends a plain-text custom message (pi style) when a task finishes or looks
 * stuck on an interactive prompt. Structured fields stay in `details`; the
 * TUI renderer shows compact Claude Code style lines instead of raw text.
 * Task types supply the summary/guidance wording; the manager owns delivery.
 */

import { Text } from "@earendil-works/pi-tui";
import type { MessageRenderer } from "@earendil-works/pi-coding-agent";
import { BULLET, RESULT_GUTTER } from "../../shared/claude-code.ts";
import type { TaskType, TerminalTaskStatus } from "./types.ts";

export const TASK_NOTIFICATION_TYPE = "claude-task-notification";
/** Notification type used by the earlier bash-only implementation; kept so old transcripts still render. */
export const LEGACY_TASK_NOTIFICATION_TYPE = "claude-bash-task-notification";

export interface TaskNotificationDetails {
  kind: "completion" | "stall";
  taskId: string;
  taskType: TaskType;
  /** One-line summary, also the first model-facing line and the TUI bullet text. */
  summary: string;
  description: string;
  command?: string;
  /** Terminal status; absent for stall notifications. */
  status?: TerminalTaskStatus;
  exitCode?: number | null;
  outputFile: string;
  toolUseId?: string;
  lastOutput?: string;
  /** Trailing guidance for the model (how to read output / recover from a stall). */
  guidance: string;
}

/** One-line completion summary shared by notifications and logs. */
export function completionSummary(
  label: string,
  description: string,
  status: TerminalTaskStatus,
  exitCode: number | null | undefined,
  interpretation?: string,
): string {
  const subject = `${label} "${description}"`;
  const hasCode = exitCode !== null && exitCode !== undefined;
  switch (status) {
    case "completed": {
      if (!hasCode) return `${subject} completed`;
      const meaning = interpretation ? `: ${interpretation}` : "";
      return `${subject} completed (exit code ${exitCode}${meaning})`;
    }
    case "failed":
      return hasCode ? `${subject} failed with exit code ${exitCode}` : `${subject} failed`;
    case "killed":
      return `${subject} was stopped`;
  }
}

/** The model-facing notification text: plain pi-style lines, no XML wrappers. */
export function buildTaskNotification(details: TaskNotificationDetails): string {
  const lines = [
    details.summary,
    `Task: ${details.taskId} (${details.taskType})`,
    `Output: ${details.outputFile}`,
  ];
  if (details.kind === "stall") {
    const lastOutput = details.lastOutput?.trimEnd() ?? "";
    if (lastOutput) lines.push("", `Last output:\n${lastOutput}`);
  }
  lines.push("", details.guidance);
  return lines.join("\n");
}

/** Compact TUI rendering for the notification message. */
export const renderTaskNotification: MessageRenderer<TaskNotificationDetails> = (
  message,
  options,
  theme,
) => {
  const details = message.details;
  if (!details) {
    const text = typeof message.content === "string" ? message.content : "";
    return new Text(text, options.outputPad, 0);
  }

  const color =
    details.kind === "stall"
      ? "warning"
      : details.status === "completed"
        ? "success"
        : details.status === "failed"
          ? "error"
          : "warning";
  const lines = [theme.fg(color, `${BULLET} ${details.summary}`)];
  if (details.kind === "stall") {
    const lastLine = details.lastOutput?.trimEnd().split("\n").pop();
    if (lastLine) lines.push(theme.fg("dim", `${RESULT_GUTTER}Last output: ${lastLine}`));
  } else {
    lines.push(theme.fg("dim", `${RESULT_GUTTER}Output: ${details.outputFile}`));
  }
  if (options.expanded && details.command) {
    lines.push(theme.fg("dim", `     $ ${details.command}`));
  }
  return new Text(lines.join("\n"), options.outputPad, 0);
};
