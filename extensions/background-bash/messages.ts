/**
 * Task notifications for the background-capable bash tool.
 *
 * Mirrors Claude Code's `<task_notification>` message: the model receives
 * task id, output file, status and a one-line summary, then reads the output
 * with `bash_output` or by reading the file directly. A second kind of
 * notification fires when a background command looks stuck on an interactive
 * prompt (the stall watchdog). The TUI renderer shows compact Claude Code
 * style lines instead of the raw XML.
 */

import { Text } from "@earendil-works/pi-tui";
import type { MessageRenderer } from "@earendil-works/pi-coding-agent";
import type { BashTaskStatus } from "./manager.ts";

export const TASK_NOTIFICATION_TYPE = "claude-bash-task-notification";

export interface TaskNotificationDetails {
  kind?: "completion" | "stall";
  taskId: string;
  description: string;
  command: string;
  /** Terminal status; absent for stall notifications. */
  status?: Exclude<BashTaskStatus, "running">;
  exitCode?: number | null;
  outputPath: string;
  toolUseId?: string;
  lastOutput?: string;
}

/** One-line human summary, also used as the notification's `<summary>`. */
export function notificationSummary(details: TaskNotificationDetails): string {
  const label = `Background command "${details.description}"`;
  if (details.kind === "stall") return `${label} appears to be waiting for interactive input`;
  switch (details.status) {
    case "completed":
      return details.exitCode !== null && details.exitCode !== undefined
        ? `${label} completed (exit code ${details.exitCode})`
        : `${label} completed`;
    case "failed":
      return details.exitCode !== null && details.exitCode !== undefined
        ? `${label} failed with exit code ${details.exitCode}`
        : `${label} failed`;
    case "killed":
      return `${label} was stopped`;
    default:
      return `${label} is running`;
  }
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** The model-facing notification text. */
export function buildTaskNotification(details: TaskNotificationDetails): string {
  const lines = ["<task_notification>", `<task_id>${details.taskId}</task_id>`];
  if (details.toolUseId) lines.push(`<tool_use_id>${escapeXml(details.toolUseId)}</tool_use_id>`);
  lines.push(
    "<task_type>local_bash</task_type>",
    `<output_file>${escapeXml(details.outputPath)}</output_file>`,
  );
  if (details.kind === "stall") {
    lines.push(`<summary>${escapeXml(notificationSummary(details))}</summary>`, "</task_notification>");
    const lastOutput = details.lastOutput?.trimEnd() ?? "";
    if (lastOutput) lines.push(`Last output:\n${lastOutput}`);
    lines.push(
      "The command is likely blocked on an interactive prompt. Kill this task and re-run with piped input (e.g., `echo y | command`) or a non-interactive flag if one exists.",
    );
    return lines.join("\n");
  }
  lines.push(
    `<status>${details.status ?? "completed"}</status>`,
    `<summary>${escapeXml(notificationSummary(details))}</summary>`,
    "</task_notification>",
  );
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
  const lines = [theme.fg(color, `● ${notificationSummary(details)}`)];
  if (details.kind === "stall") {
    const lastLine = details.lastOutput?.trimEnd().split("\n").pop();
    if (lastLine) lines.push(theme.fg("dim", `  ⎿  Last output: ${lastLine}`));
  } else {
    lines.push(theme.fg("dim", `  ⎿  Output: ${details.outputPath}`));
  }
  if (options.expanded) {
    lines.push(theme.fg("dim", `     $ ${details.command}`));
  }
  return new Text(lines.join("\n"), options.outputPad, 0);
};
