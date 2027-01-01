/**
 * Registry and lifecycle engine for background tasks.
 *
 * Mirrors Claude Code's shared task framework (`Task.ts` + `utils/task`):
 * the manager owns task ids, state transitions, persistence, completion
 * notifications, waiting/stopping, pruning and session-branch rebuild. Task
 * types plug in as `TaskImplementation`s and only provide their own work
 * (e.g. shell processes) and kill/shutdown hooks.
 *
 * Task state is persisted as custom session entries (not sent to the LLM) and
 * reconstructed from the active session branch (`getBranch()`), never by
 * writing entries on read. All tasks are session-scoped: `shutdown()` lets
 * each implementation kill its live work, then detaches all state.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { safeSetStatus } from "../../shared/ui.ts";
import {
  buildTaskNotification,
  completionSummary,
  TASK_NOTIFICATION_TYPE,
  type TaskNotificationDetails,
} from "./messages.ts";
import type { OutputSnapshot } from "./output.ts";
import {
  generateTaskId,
  isTerminalTaskStatus,
  type TaskImplementation,
  type TaskKillReason,
  type TaskStateBase,
  type TaskStatus,
  type TaskType,
  type TerminalTaskStatus,
} from "./types.ts";

/** Custom session entry type used for task persistence. */
export const TASK_STATE_ENTRY = "claude-task";

/** Entry type persisted by the earlier bash-only implementation, still restored on demand. */
export const LEGACY_TASK_STATE_ENTRY = "claude-bash-task";

/** Maximum terminal tasks kept in memory/persisted state before pruning. */
const MAX_RETAINED_TASKS = 50;

export interface TaskWaitResult {
  state: TaskStateBase | undefined;
  timedOut: boolean;
  aborted: boolean;
}

/** Shape of the legacy bash task state entry persisted before tasks were generalized. */
interface LegacyBashTaskState {
  taskId?: unknown;
  command?: unknown;
  description?: unknown;
  status?: unknown;
  startTime?: unknown;
  endTime?: unknown;
  exitCode?: unknown;
  outputPath?: unknown;
  toolUseId?: unknown;
  error?: unknown;
  notified?: unknown;
}

const VALID_STATUSES = new Set<TaskStatus>(["pending", "running", "completed", "failed", "killed"]);

function migrateLegacyBashTask(data: unknown): TaskStateBase | undefined {
  if (!data || typeof data !== "object") return undefined;
  const legacy = data as LegacyBashTaskState;
  if (typeof legacy.taskId !== "string") return undefined;
  const status =
    typeof legacy.status === "string" && VALID_STATUSES.has(legacy.status as TaskStatus)
      ? (legacy.status as TaskStatus)
      : "failed";
  const exitCode =
    typeof legacy.exitCode === "number" || legacy.exitCode === null ? legacy.exitCode : undefined;
  return {
    id: legacy.taskId,
    type: "local_bash",
    status,
    description: typeof legacy.description === "string" ? legacy.description : "",
    command: typeof legacy.command === "string" ? legacy.command : undefined,
    toolUseId: typeof legacy.toolUseId === "string" ? legacy.toolUseId : undefined,
    startTime: typeof legacy.startTime === "number" ? legacy.startTime : Date.now(),
    endTime: typeof legacy.endTime === "number" ? legacy.endTime : undefined,
    exitCode,
    error: typeof legacy.error === "string" ? legacy.error : undefined,
    outputFile: typeof legacy.outputPath === "string" ? legacy.outputPath : "",
    notified: legacy.notified === true,
  };
}

export class TaskManager {
  private readonly pi: ExtensionAPI;
  private readonly implementations = new Map<TaskType, TaskImplementation>();
  private readonly states = new Map<string, TaskStateBase>();
  /** Task ids registered as running in this process (kept across branch rebuilds). */
  private readonly liveTaskIds = new Set<string>();
  private readonly waiters = new Map<string, Set<() => void>>();
  private uiCtx: ExtensionContext | undefined;
  private detached = false;
  private closing = false;

  constructor(pi: ExtensionAPI) {
    this.pi = pi;
  }

  /** Register the implementation backing a task type. */
  registerImplementation(implementation: TaskImplementation): void {
    this.implementations.set(implementation.type, implementation);
  }

  /** Generate a Claude Code style task id for the given task type. */
  createTaskId(type: TaskType): string {
    return generateTaskId(type);
  }

  /** Remember a context for footer status updates. */
  setUiContext(ctx: ExtensionContext | undefined): void {
    this.uiCtx = ctx;
    this.updateStatus();
  }

  /** True while the session is closing or detached; task types must not emit notifications then. */
  isStopping(): boolean {
    return this.detached || this.closing;
  }

  /** Register a new task and wire its state into persistence. */
  registerTask<T extends TaskStateBase>(state: T): T {
    this.states.set(state.id, state);
    if (state.status === "running") this.liveTaskIds.add(state.id);
    if (!this.detached) this.persist(state);
    this.prune();
    this.updateStatus();
    return state;
  }

  /** Update a task's state in place-sharing fashion (returns the new state or undefined). */
  updateTask<T extends TaskStateBase>(taskId: string, updater: (task: T) => T): T | undefined {
    const current = this.states.get(taskId) as T | undefined;
    if (!current) return undefined;
    const updated = updater(current);
    if (updated === current) return current;
    this.states.set(taskId, updated);
    if (!this.detached) this.persist(updated);
    return updated;
  }

  /**
   * Transition a running task to a terminal state. Owns the `notified` flag,
   * persistence, waiter wake-up and the one completion notification.
   * `options.notify: false` settles silently when the caller already reported
   * the result to the model (e.g. a command that finished while it was being
   * backgrounded).
   */
  settleTask<T extends TaskStateBase>(
    taskId: string,
    patch: Partial<T> & { status: TerminalTaskStatus },
    options: { notify?: boolean } = {},
  ): T | undefined {
    const previous = this.states.get(taskId);
    if (!previous) return undefined;
    if (isTerminalTaskStatus(previous.status)) return previous as T;

    this.liveTaskIds.delete(taskId);
    const shouldNotify =
      options.notify !== false && !previous.notified && !this.detached && !this.closing;
    const next = {
      ...previous,
      ...patch,
      endTime: patch.endTime ?? Date.now(),
      notified: previous.notified || shouldNotify || options.notify === false || this.closing,
    } as T;
    this.states.set(taskId, next);
    if (!this.detached) this.persist(next);
    this.resolveWaiters(taskId);
    this.updateStatus();
    if (shouldNotify) this.notifyCompletion(next);
    return next;
  }

  getTask(taskId: string): TaskStateBase | undefined {
    return this.states.get(taskId);
  }

  /** Live tail snapshot from the task type, when it keeps one in memory. */
  getLiveOutput(taskId: string): OutputSnapshot | undefined {
    const state = this.states.get(taskId);
    if (!state) return undefined;
    return this.implementations.get(state.type)?.liveOutput?.(taskId);
  }

  /** All known tasks, newest first, running tasks first. */
  listTasks(): TaskStateBase[] {
    return [...this.states.values()].sort((a, b) => {
      const aRunning = a.status === "running" ? 0 : 1;
      const bRunning = b.status === "running" ? 0 : 1;
      if (aRunning !== bRunning) return aRunning - bRunning;
      return b.startTime - a.startTime;
    });
  }

  /** Wait until the task leaves the running state, the timeout expires, or the signal aborts. */
  async waitForTask(
    taskId: string,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<TaskWaitResult> {
    const initial = this.states.get(taskId);
    if (!initial) return { state: undefined, timedOut: false, aborted: false };
    if (initial.status !== "running") return { state: initial, timedOut: false, aborted: false };
    if (signal?.aborted) return { state: initial, timedOut: false, aborted: true };
    if (timeoutMs <= 0) return { state: initial, timedOut: true, aborted: false };

    return new Promise<TaskWaitResult>((resolve) => {
      let settled = false;
      const finish = (timedOut: boolean, aborted: boolean): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        const set = this.waiters.get(taskId);
        set?.delete(onDone);
        if (set && set.size === 0) this.waiters.delete(taskId);
        resolve({ state: this.states.get(taskId), timedOut, aborted });
      };
      const onDone = (): void => finish(false, false);
      const onAbort = (): void => finish(false, true);
      const timer = setTimeout(() => finish(true, false), timeoutMs);
      timer.unref();
      const set = this.waiters.get(taskId) ?? new Set<() => void>();
      set.add(onDone);
      this.waiters.set(taskId, set);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  /**
   * Stop a running task on behalf of the user or model (`TaskStop` /
   * `/tasks stop`). This is the only tool-facing path that kills a process
   * tree; doing so suppresses the completion notification.
   */
  async stopTask(taskId: string, reason: TaskKillReason = "killed"): Promise<TaskStateBase | undefined> {
    const state = this.states.get(taskId);
    if (!state || state.status !== "running") return state;
    if (reason === "killed") {
      this.updateTask(taskId, (task) => ({ ...task, notified: true }));
    }
    const implementation = this.implementations.get(state.type);
    if (implementation) await implementation.kill(taskId, reason);
    return this.states.get(taskId);
  }

  /** Send a task notification (completion or stall) to the model and TUI. */
  sendNotification(details: TaskNotificationDetails): void {
    this.pi.sendMessage(
      {
        customType: TASK_NOTIFICATION_TYPE,
        content: buildTaskNotification(details),
        display: true,
        details,
      },
      { triggerTurn: true },
    );
  }

  /**
   * End the session: let every task type kill its live work, persist terminal
   * state, then release all session-scoped resources.
   */
  async shutdown(): Promise<void> {
    this.closing = true;
    for (const taskId of [...this.waiters.keys()]) this.resolveWaiters(taskId);
    await Promise.allSettled(
      [...this.implementations.values()].map((implementation) => implementation.shutdown?.()),
    );
    this.detach();
    this.uiCtx = undefined;
  }

  /**
   * Reconstruct task state from the active branch. Never writes to the
   * session log: tasks that were running when the previous process ended are
   * presented as interrupted in memory only. Live tasks in this process stay
   * visible even if their state entry belongs to another branch.
   */
  rebuildFromBranch(ctx: ExtensionContext): void {
    this.detached = false;
    this.closing = false;

    const liveStates = new Map<string, TaskStateBase>();
    for (const taskId of this.liveTaskIds) {
      const state = this.states.get(taskId);
      if (state) liveStates.set(taskId, state);
    }

    const restored = new Map<string, TaskStateBase>();
    for (const entry of ctx.sessionManager.getBranch()) {
      if (entry.type !== "custom") continue;
      if (entry.customType === TASK_STATE_ENTRY) {
        const data = entry.data as TaskStateBase | undefined;
        if (data && typeof data.id === "string") restored.set(data.id, { ...data });
      } else if (entry.customType === LEGACY_TASK_STATE_ENTRY) {
        const legacy = migrateLegacyBashTask(entry.data);
        if (legacy) restored.set(legacy.id, legacy);
      }
    }

    this.states.clear();
    for (const [taskId, state] of restored) this.states.set(taskId, state);
    for (const [taskId, state] of liveStates) this.states.set(taskId, state);

    for (const state of [...this.states.values()]) {
      if (state.status !== "running") continue;
      if (this.liveTaskIds.has(state.id)) continue;
      this.states.set(state.id, {
        ...state,
        status: "failed",
        endTime: state.endTime ?? Date.now(),
        exitCode: null,
        error: "Interrupted when the session ended",
        notified: true,
      });
    }

    this.prune();
    this.updateStatus();
  }

  private detach(): void {
    this.detached = true;
    for (const taskId of [...this.waiters.keys()]) this.resolveWaiters(taskId);
    this.liveTaskIds.clear();
    this.states.clear();
    this.updateStatus();
  }

  private notifyCompletion(state: TaskStateBase): void {
    if (!isTerminalTaskStatus(state.status)) return;
    const implementation = this.implementations.get(state.type);
    const label = implementation?.label ?? "Background task";
    const status = state.status as TerminalTaskStatus;
    this.sendNotification({
      kind: "completion",
      taskId: state.id,
      taskType: state.type,
      summary: completionSummary(
        label,
        state.description,
        status,
        state.exitCode,
        state.exitCodeInterpretation,
      ),
      description: state.description,
      command: state.command,
      status,
      exitCode: state.exitCode,
      outputFile: state.outputFile,
      toolUseId: state.toolUseId,
      guidance: `Use TaskOutput with task_id "${state.id}" to read the output or wait for it.`,
    });
  }

  private resolveWaiters(taskId: string): void {
    const set = this.waiters.get(taskId);
    if (!set) return;
    this.waiters.delete(taskId);
    for (const callback of [...set]) callback();
  }

  private persist(state: TaskStateBase): void {
    try {
      this.pi.appendEntry(TASK_STATE_ENTRY, { ...state });
    } catch {
      // Session may be closing; in-memory state remains corrected.
    }
  }

  private updateStatus(): void {
    if (!this.uiCtx) return;
    let running = 0;
    for (const state of this.states.values()) {
      if (state.status === "running") running++;
    }
    safeSetStatus(
      this.uiCtx,
      "claude-tasks",
      running > 0 ? (running === 1 ? "1 task" : `${running} tasks`) : undefined,
    );
  }

  /**
   * Bound the in-memory/persisted task list. Output files are never removed:
   * earlier tool results and session entries may still reference them.
   */
  private prune(): void {
    if (this.states.size <= MAX_RETAINED_TASKS) return;
    const terminal = [...this.states.values()]
      .filter((state) => state.status !== "running")
      .sort((a, b) => a.startTime - b.startTime);
    let excess = this.states.size - MAX_RETAINED_TASKS;
    for (const state of terminal) {
      if (excess <= 0) break;
      this.states.delete(state.id);
      excess--;
    }
  }
}
