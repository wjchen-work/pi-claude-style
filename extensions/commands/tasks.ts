/**
 * Claude Code style `/tasks` (alias `/bashes`) command to list and stop
 * background tasks.
 *
 * The command itself only renders task state and delegates stopping; the task
 * manager and task types live with the task tools under `extensions/tools/tasks/`.
 */

import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { BULLET } from "../shared/claude-code.ts";
import { getTaskRuntime } from "../tools/tasks/runtime.ts";
import type { TaskStateBase } from "../tools/tasks/types.ts";

function formatTaskOption(task: TaskStateBase): string {
  const icon =
    task.status === "running" ? BULLET : task.status === "completed" ? "✓" : task.status === "failed" ? "✗" : "⊘";
  const exit =
    task.status !== "running" && task.exitCode !== undefined && task.exitCode !== null
      ? ` (exit ${task.exitCode})`
      : "";
  return `${icon} ${task.id} · ${task.status}${exit} · [${task.type}] ${task.description}`;
}

function formatTaskDetail(task: TaskStateBase): string {
  const lines = [
    `${task.id} [${task.status}] ${task.description}`,
    `Type: ${task.type}`,
    `Output: ${task.outputFile}`,
  ];
  if (task.command) lines.push(`Command: ${task.command}`);
  if (task.exitCode !== undefined && task.exitCode !== null) lines.push(`Exit code: ${task.exitCode}`);
  if (task.error) lines.push(`Error: ${task.error}`);
  return lines.join("\n");
}

export function registerTasksCommand(pi: ExtensionAPI): void {
  const { manager } = getTaskRuntime(pi);

  const handler = async (args: string, ctx: ExtensionCommandContext): Promise<void> => {
    manager.setUiContext(ctx);
    const parts = args.trim().split(/\s+/).filter(Boolean);
    if (parts.length > 0) {
      const [subcommand, taskId] = parts;
      if (subcommand === "stop" || subcommand === "kill") {
        if (!taskId) {
          ctx.ui.notify("Usage: /tasks stop <task_id>", "warning");
          return;
        }
        const state = manager.getTask(taskId);
        if (!state) {
          ctx.ui.notify(`No background task found with ID: ${taskId}`, "error");
          return;
        }
        if (state.status !== "running") {
          ctx.ui.notify(`Task ${taskId} is not running (status: ${state.status})`, "warning");
          return;
        }
        await manager.stopTask(taskId);
        ctx.ui.notify(`Stopped task ${taskId} (${state.description})`, "info");
        return;
      }
      ctx.ui.notify("Usage: /tasks [stop <task_id>]", "warning");
      return;
    }

    const tasks = manager.listTasks();
    if (tasks.length === 0) {
      ctx.ui.notify("No background tasks", "info");
      return;
    }

    if (!ctx.hasUI) {
      ctx.ui.notify(
        tasks
          .map((task) => `${task.id} ${task.status} ${task.description}\n  ${task.outputFile}`)
          .join("\n"),
        "info",
      );
      return;
    }

    const labels = tasks.map(formatTaskOption);
    const choice = await ctx.ui.select("Background tasks", labels);
    if (!choice) return;
    const task = tasks[labels.indexOf(choice)];
    if (!task) return;
    ctx.ui.notify(formatTaskDetail(task), "info");
    if (task.status === "running") {
      const action = await ctx.ui.select(`Task ${task.id}`, ["Stop task", "Close"]);
      if (action === "Stop task") {
        await manager.stopTask(task.id);
        ctx.ui.notify(`Stopped task ${task.id} (${task.description})`, "info");
      }
    }
  };

  pi.registerCommand("tasks", {
    description: "List and manage background tasks",
    handler,
  });
  pi.registerCommand("bashes", {
    description: "List and manage background tasks (alias for /tasks)",
    handler,
  });
}
