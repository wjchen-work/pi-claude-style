/**
 * Tools for interacting with background bash tasks:
 *
 * - `bash_output`: read a task's output and optionally wait for it to finish;
 * - `bash_kill`: stop a running task and its process tree.
 */

import { Type } from "typebox";
import type {
  AgentToolResult,
  ExtensionAPI,
  ExtensionCommandContext,
} from "@earendil-works/pi-coding-agent";
import type { BashTaskManager, BashTaskState, BashTaskStatus } from "./manager.ts";
import { readOutputFileSnapshot } from "./output.ts";

const DEFAULT_OUTPUT_WAIT_MS = 30_000;
const MAX_OUTPUT_WAIT_MS = 600_000;

const outputSchema = Type.Object({
  task_id: Type.String({
    description: "The ID of the background task to get output from (returned when bash runs with run_in_background)",
  }),
  block: Type.Optional(
    Type.Boolean({
      description: "Whether to wait for the task to finish before returning (default true)",
    }),
  ),
  timeout: Type.Optional(
    Type.Number({
      description: `Maximum wait time in milliseconds when block is true (default ${DEFAULT_OUTPUT_WAIT_MS}, max ${MAX_OUTPUT_WAIT_MS})`,
    }),
  ),
});

export interface BashOutputDetails {
  taskId: string;
  retrievalStatus: "success" | "timeout" | "not_found";
  status?: BashTaskStatus;
  exitCode?: number | null;
  truncated?: boolean;
}

const killSchema = Type.Object({
  task_id: Type.Optional(
    Type.String({
      description: "The ID of the background task to stop",
    }),
  ),
  shell_id: Type.Optional(
    Type.String({
      description: "Deprecated: use task_id (kept for compatibility with KillShell)",
    }),
  ),
});

export interface BashKillDetails {
  taskId: string;
  status: BashTaskStatus;
  command: string;
}

/** Tail snapshot of a task's output, from the live capture when running or the log file otherwise. */
async function readTaskOutput(
  manager: BashTaskManager,
  state: BashTaskState,
): Promise<{ content: string; truncated: boolean; error?: string }> {
  const live = manager.getLiveSnapshot(state.taskId);
  if (live) {
    return { content: live.content, truncated: live.truncation.truncated };
  }
  try {
    const snapshot = await readOutputFileSnapshot(state.outputPath);
    return { content: snapshot.content, truncated: snapshot.truncated };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      content: "",
      truncated: false,
      error: `Output file is no longer available (${state.outputPath}): ${message}`,
    };
  }
}

function buildOutputText(
  state: BashTaskState,
  retrievalStatus: "success" | "timeout",
  output: { content: string; truncated: boolean; error?: string },
): string {
  const sections: string[] = [
    `<retrieval_status>${retrievalStatus}</retrieval_status>`,
    `<task_id>${state.taskId}</task_id>`,
    "<task_type>local_bash</task_type>",
    `<status>${state.status}</status>`,
  ];
  if (state.exitCode !== undefined && state.exitCode !== null) {
    sections.push(`<exit_code>${state.exitCode}</exit_code>`);
  }

  const trimmed = output.content.trimEnd();
  if (trimmed) {
    const truncationNote = output.truncated ? `\n\n[Truncated. Full output: ${state.outputPath}]` : "";
    sections.push(`<output>\n${trimmed}${truncationNote}\n</output>`);
  }

  const error = output.error ?? (state.status === "running" ? undefined : state.error);
  if (error) sections.push(`<error>${error}</error>`);

  return sections.join("\n\n");
}

export function registerBackgroundTaskTools(pi: ExtensionAPI, manager: BashTaskManager): void {
  pi.registerTool<typeof outputSchema, BashOutputDetails>({
    name: "bash_output",
    label: "bash_output",
    description:
      "Get the output of a background bash task started with `bash` and `run_in_background: true`. By default waits for the task to finish. The output is truncated to the last 2000 lines or 50KB; the full output is always in the task's output file.",
    promptSnippet: "Read output from a background bash task and wait for it to finish",
    parameters: outputSchema,
    constrainedSampling: { type: "json_schema", strict: "prefer" },

    async execute(_toolCallId, params, signal) {
      const taskId = params.task_id;
      const block = params.block ?? true;
      const rawTimeout = params.timeout ?? DEFAULT_OUTPUT_WAIT_MS;
      const timeoutMs = Number.isFinite(rawTimeout)
        ? Math.min(Math.max(0, rawTimeout), MAX_OUTPUT_WAIT_MS)
        : DEFAULT_OUTPUT_WAIT_MS;

      let state = manager.getState(taskId);
      if (!state) {
        return {
          content: [{ type: "text", text: `No background task found with ID: ${taskId}` }],
          details: { taskId, retrievalStatus: "not_found" },
          isError: true,
        };
      }

      let retrievalStatus: "success" | "timeout" = "success";
      if (block && state.status === "running") {
        const wait = await manager.waitForTask(taskId, timeoutMs, signal);
        if (wait.aborted) throw new Error("aborted");
        state = manager.getState(taskId) ?? state;
        if (wait.timedOut && state.status === "running") retrievalStatus = "timeout";
      }

      const output = await readTaskOutput(manager, state);
      const details: BashOutputDetails = {
        taskId,
        retrievalStatus,
        status: state.status,
        exitCode: state.exitCode,
        truncated: output.truncated || undefined,
      };
      return {
        content: [{ type: "text", text: buildOutputText(state, retrievalStatus, output) }],
        details,
      };
    },
  });

  pi.registerTool<typeof killSchema, BashKillDetails>({
    name: "bash_kill",
    label: "bash_kill",
    description: "Stop a running background bash task by ID, killing its process tree.",
    promptSnippet: "Stop a running background bash task",
    parameters: killSchema,
    constrainedSampling: { type: "json_schema", strict: "prefer" },

    async execute(_toolCallId, params): Promise<AgentToolResult<BashKillDetails>> {
      const taskId = params.task_id ?? params.shell_id;
      if (!taskId) {
        return {
          content: [{ type: "text", text: "Missing required parameter: task_id" }],
          details: { taskId: "", status: "failed", command: "" },
          isError: true,
        };
      }
      const state = manager.getState(taskId);
      if (!state) {
        return {
          content: [{ type: "text", text: `No background task found with ID: ${taskId}` }],
          details: { taskId, status: "failed", command: "" },
          isError: true,
        };
      }
      if (state.status !== "running") {
        return {
          content: [{ type: "text", text: `Task ${taskId} is not running (status: ${state.status}).` }],
          details: { taskId, status: state.status, command: state.command },
          isError: true,
        };
      }

      const finalState = (await manager.killTask(taskId, "killed")) ?? state;
      const payload = {
        message: `Successfully stopped task: ${taskId} (${state.description})`,
        task_id: taskId,
        task_type: "local_bash",
        command: state.command,
      };
      return {
        content: [{ type: "text", text: JSON.stringify(payload) }],
        details: { taskId, status: finalState.status, command: state.command },
      };
    },
  });
}

function formatTaskOption(task: BashTaskState): string {
  const icon =
    task.status === "running" ? "●" : task.status === "completed" ? "✓" : task.status === "failed" ? "✗" : "⊘";
  const exit =
    task.status !== "running" && task.exitCode !== undefined && task.exitCode !== null
      ? ` (exit ${task.exitCode})`
      : "";
  return `${icon} ${task.taskId} · ${task.status}${exit} · ${task.description}`;
}

function formatTaskDetail(task: BashTaskState): string {
  const lines = [
    `${task.taskId} [${task.status}] ${task.description}`,
    `Command: ${task.command}`,
    `Output: ${task.outputPath}`,
  ];
  if (task.exitCode !== undefined && task.exitCode !== null) lines.push(`Exit code: ${task.exitCode}`);
  if (task.error) lines.push(`Error: ${task.error}`);
  return lines.join("\n");
}

/** Claude Code style `/tasks` (alias `/bashes`) command to list and stop background tasks. */
export function registerTasksCommands(pi: ExtensionAPI, manager: BashTaskManager): void {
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
        const state = manager.getState(taskId);
        if (!state) {
          ctx.ui.notify(`No background task found with ID: ${taskId}`, "error");
          return;
        }
        if (state.status !== "running") {
          ctx.ui.notify(`Task ${taskId} is not running (status: ${state.status})`, "warning");
          return;
        }
        await manager.killTask(taskId, "killed");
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
          .map((task) => `${task.taskId} ${task.status} ${task.description}\n  ${task.outputPath}`)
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
      const action = await ctx.ui.select(`Task ${task.taskId}`, ["Stop task", "Close"]);
      if (action === "Stop task") {
        await manager.killTask(task.taskId, "killed");
        ctx.ui.notify(`Stopped task ${task.taskId} (${task.description})`, "info");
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
