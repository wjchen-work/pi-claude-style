/**
 * Shared task types, mirroring Claude Code's `Task.ts`.
 *
 * A task type owns its work (processes, agents, monitors) and plugs into the
 * generic `TaskManager` through a `TaskImplementation`; everything else
 * (ids, state, persistence, pending notifications, waiting/stopping) is
 * shared across task types. Only the per-type operations live on the
 * implementation — like Claude Code, spawning and rendering are not
 * polymorphic.
 */

import { randomBytes } from "node:crypto";
import { createOutputPath, type OutputSnapshot } from "./output.ts";

export type TaskType = "local_bash";

export type TaskStatus =
  | "pending"
  | "running"
  | "completed"
  | "failed"
  | "killed";

/** Statuses a task can reach once it stops running. */
export type TerminalTaskStatus = Exclude<TaskStatus, "pending" | "running">;

/** True when a task is in a terminal state and will not transition further. */
export function isTerminalTaskStatus(status: TaskStatus): boolean {
  return status === "completed" || status === "failed" || status === "killed";
}

/**
 * Fields shared by every task state. Optional presentation fields (`command`,
 * `exitCode`, `error`) let the generic TaskOutput / TaskStop tools and
 * `/tasks` show useful details without knowing the task type.
 */
export interface TaskStateBase {
  id: string;
  type: TaskType;
  status: TaskStatus;
  description: string;
  /** Command or prompt that produced the task (shown in /tasks and stop results). */
  command?: string;
  toolUseId?: string;
  startTime: number;
  endTime?: number;
  exitCode?: number | null;
  /** Non-error meaning of a non-zero exit code (e.g. "No matches found"). */
  exitCodeInterpretation?: string;
  error?: string;
  outputFile: string;
  /** True once the completion notification was delivered or suppressed. */
  notified: boolean;
}

export type TaskKillReason = "killed" | "aborted";

/**
 * Per-type hook surface. The manager drives task state transitions itself;
 * implementations only provide the type-specific operations.
 */
export interface TaskImplementation {
  readonly name: string;
  readonly type: TaskType;
  /** Label used in completion notifications and UI (e.g. "Background command"). */
  readonly label?: string;
  /** Kill the underlying work for one running task. State transitions stay in the manager. */
  kill(taskId: string, reason: TaskKillReason): Promise<void>;
  /** Kill every live task owned by this type on session shutdown. */
  shutdown?(): Promise<void>;
  /** Retained output tail while the task runs, when kept in memory. */
  liveOutput?(taskId: string): OutputSnapshot | undefined;
}

// Task ID prefixes (same as Claude Code's, so ids stay recognizable across tools).
const TASK_ID_PREFIXES: Record<TaskType, string> = {
  local_bash: "b",
};

// Case-insensitive-safe alphabet (digits + lowercase); 36^8 combinations.
const TASK_ID_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";

/** Generate a task id such as `b3k9x0q2m` from the task type's prefix. */
export function generateTaskId(type: TaskType): string {
  const prefix = TASK_ID_PREFIXES[type] ?? "x";
  const bytes = randomBytes(8);
  let id = prefix;
  for (let i = 0; i < 8; i++) {
    id += TASK_ID_ALPHABET[bytes[i]! % TASK_ID_ALPHABET.length];
  }
  return id;
}

/** Initial state fields shared by all task types; callers add type-specific fields. */
export function createTaskStateBase(
  id: string,
  type: TaskType,
  description: string,
  toolUseId?: string,
): TaskStateBase {
  return {
    id,
    type,
    status: "pending",
    description,
    toolUseId,
    startTime: Date.now(),
    outputFile: createOutputPath(id),
    notified: false,
  };
}
