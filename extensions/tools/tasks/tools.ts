/**
 * Tools for interacting with background tasks (Claude Code's
 * TaskOutputTool + TaskStopTool):
 *
 * - `TaskOutput`: read any task's output and optionally wait for it to finish;
 * - `TaskStop`: stop a running task and its underlying work (aliases the
 *   deprecated `shell_id` parameter to `task_id` for KillShell compatibility).
 */

import { Type } from "typebox";
import type {
  AgentToolResult,
  ExtensionAPI,
} from "@earendil-works/pi-coding-agent";
import { errorMessage } from "../../shared/text.ts";
import type { TaskManager } from "./manager.ts";
import { readOutputFileSnapshot } from "./output.ts";
import type { TaskStateBase, TaskStatus, TaskType } from "./types.ts";

const DEFAULT_OUTPUT_WAIT_MS = 30_000;
const MAX_OUTPUT_WAIT_MS = 600_000;

const outputSchema = Type.Object({
  task_id: Type.String({
    description: "The ID of the background task to get output from (returned when a command runs with run_in_background)",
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

export interface TaskOutputDetails {
  taskId: string;
  retrievalStatus: "success" | "timeout" | "not_found";
  taskType?: TaskType;
  status?: TaskStatus;
  exitCode?: number | null;
  truncated?: boolean;
}

const stopSchema = Type.Object({
  task_id: Type.Optional(
    Type.String({
      description: "The ID of the background task to stop",
    }),
  ),
  // Accepted for backward compatibility with the deprecated KillShell tool.
  shell_id: Type.Optional(
    Type.String({
      description: "Deprecated: use task_id (kept for compatibility with KillShell)",
    }),
  ),
});

export interface TaskStopDetails {
  taskId: string;
  taskType?: TaskType;
  status: TaskStatus;
  command?: string;
}

/** Tail snapshot of a task's output, from the live capture when running or the log file otherwise. */
async function readTaskOutput(
  manager: TaskManager,
  state: TaskStateBase,
): Promise<{ content: string; truncated: boolean; error?: string }> {
  const live = manager.getLiveOutput(state.id);
  if (live) {
    return { content: live.content, truncated: live.truncation.truncated };
  }
  try {
    const snapshot = await readOutputFileSnapshot(state.outputFile);
    return { content: snapshot.content, truncated: snapshot.truncated };
  } catch (error) {
    const message = errorMessage(error);
    return {
      content: "",
      truncated: false,
      error: `Output file is no longer available (${state.outputFile}): ${message}`,
    };
  }
}

function buildOutputText(
  state: TaskStateBase,
  retrievalStatus: "success" | "timeout",
  output: { content: string; truncated: boolean; error?: string },
): string {
  const exit =
    state.exitCode !== undefined && state.exitCode !== null
      ? ` (exit code ${state.exitCode}${state.exitCodeInterpretation ? `: ${state.exitCodeInterpretation}` : ""})`
      : "";
  const statusLine =
    retrievalStatus === "timeout" && state.status === "running"
      ? `Task ${state.id} (${state.type}) is still running (wait timed out).`
      : `Task ${state.id} (${state.type}): ${state.status}${exit}.`;
  const sections: string[] = [statusLine, `Description: ${state.description}`];

  const trimmed = output.content.trimEnd();
  if (trimmed) {
    const truncationNote = output.truncated ? `\n[Truncated. Full output: ${state.outputFile}]` : "";
    sections.push(`Output:\n${trimmed}${truncationNote}`);
  } else {
    sections.push("Output: (no output)");
  }

  const error = output.error ?? (state.status === "running" ? undefined : state.error);
  if (error) sections.push(`Error: ${error}`);

  return sections.join("\n\n");
}

export function registerTaskTools(pi: ExtensionAPI, manager: TaskManager): void {
  pi.registerTool<typeof outputSchema, TaskOutputDetails>({
    name: "TaskOutput",
    label: "TaskOutput",
    description:
      "Get the output of a background task (started with `run_in_background`, e.g. `bash`) by task ID. By default waits for the task to finish. The output is truncated to the last 2000 lines or 50KB; the full output is always in the task's output file.",
    promptSnippet: "Read output from a background task and wait for it to finish",
    parameters: outputSchema,
    constrainedSampling: { type: "json_schema", strict: "prefer" },

    async execute(_toolCallId, params, signal) {
      const taskId = params.task_id;
      const block = params.block ?? true;
      const rawTimeout = params.timeout ?? DEFAULT_OUTPUT_WAIT_MS;
      const timeoutMs = Number.isFinite(rawTimeout)
        ? Math.min(Math.max(0, rawTimeout), MAX_OUTPUT_WAIT_MS)
        : DEFAULT_OUTPUT_WAIT_MS;

      let state = manager.getTask(taskId);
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
        state = manager.getTask(taskId) ?? state;
        if (wait.timedOut && state.status === "running") retrievalStatus = "timeout";
      }

      const output = await readTaskOutput(manager, state);
      const details: TaskOutputDetails = {
        taskId,
        retrievalStatus,
        taskType: state.type,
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

  pi.registerTool<typeof stopSchema, TaskStopDetails>({
    name: "TaskStop",
    label: "TaskStop",
    description: "Stop a running background task by ID, killing its underlying work (e.g. a shell process tree).",
    promptSnippet: "Stop a running background task",
    parameters: stopSchema,
    constrainedSampling: { type: "json_schema", strict: "prefer" },

    async execute(_toolCallId, params): Promise<AgentToolResult<TaskStopDetails>> {
      const taskId = params.task_id ?? params.shell_id;
      if (!taskId) {
        return {
          content: [{ type: "text", text: "Missing required parameter: task_id" }],
          details: { taskId: "", status: "failed" },
          isError: true,
        };
      }
      const state = manager.getTask(taskId);
      if (!state) {
        return {
          content: [{ type: "text", text: `No background task found with ID: ${taskId}` }],
          details: { taskId, status: "failed" },
          isError: true,
        };
      }
      if (state.status !== "running") {
        return {
          content: [{ type: "text", text: `Task ${taskId} is not running (status: ${state.status}).` }],
          details: { taskId, taskType: state.type, status: state.status, command: state.command },
          isError: true,
        };
      }

      const finalState = (await manager.stopTask(taskId)) ?? state;
      const command = state.command ?? state.description;
      const text = `Stopped task ${taskId} (${state.description}).\nCommand: ${command}`;
      return {
        content: [{ type: "text", text }],
        details: { taskId, taskType: state.type, status: finalState.status, command: state.command },
      };
    },
  });
}
