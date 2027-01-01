/**
 * Registry for background bash tasks.
 *
 * Holds live jobs, terminal task state, completion waiters, the stall
 * watchdog and persistence. Task state is persisted as custom session entries
 * (not sent to the LLM) so a resumed session can still read a task's output
 * file; tasks that were running when the previous session ended are marked as
 * interrupted.
 *
 * Aligned with Claude Code: running commands are never killed automatically.
 * Timeouts, tool interruptions, Ctrl+B and session teardown move or detach the
 * job instead; only an explicit `bash_kill` stops a process tree.
 */

import { randomBytes } from "node:crypto";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { BashJob, BashSettlement } from "./job.ts";
import { buildTaskNotification, TASK_NOTIFICATION_TYPE, type TaskNotificationDetails } from "./messages.ts";
import { removeOutputFile, type OutputSnapshot } from "./output.ts";

/** Custom session entry type used for task persistence. */
export const TASK_STATE_ENTRY = "claude-bash-task";

/** Maximum terminal tasks kept in memory/persisted state before pruning. */
const MAX_RETAINED_TASKS = 50;

/** Task id alphabet (same as Claude Code's local_bash ids). */
const TASK_ID_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";

/** Stall watchdog constants, same as Claude Code. */
const STALL_CHECK_INTERVAL_MS = 5_000;
const STALL_THRESHOLD_MS = 45_000;
const STALL_TAIL_BYTES = 1024;

/** Last-line patterns that suggest a command is blocked waiting for keyboard input. */
const PROMPT_PATTERNS = [
  /\(y\/n\)/i,
  /\[y\/n\]/i,
  /\(yes\/no\)/i,
  /\b(?:Do you|Would you|Shall I|Are you sure|Ready to)\b.*\? *$/i,
  /Press (any key|Enter)/i,
  /Continue\?/i,
  /Overwrite\?/i,
];

export function looksLikePrompt(tail: string): boolean {
  const lastLine = tail.trimEnd().split("\n").pop() ?? "";
  return PROMPT_PATTERNS.some((pattern) => pattern.test(lastLine));
}

export type BashTaskStatus = "running" | "completed" | "failed" | "killed";

export interface BashTaskState {
  taskId: string;
  command: string;
  description: string;
  status: BashTaskStatus;
  startTime: number;
  endTime?: number;
  exitCode?: number | null;
  outputPath: string;
  toolUseId?: string;
  error?: string;
  notified?: boolean;
}

export interface TaskWaitResult {
  state: BashTaskState | undefined;
  timedOut: boolean;
  aborted: boolean;
}

export class BashTaskManager {
  private readonly pi: ExtensionAPI;
  private readonly states = new Map<string, BashTaskState>();
  /** Running jobs that were backgrounded (explicitly, by timeout, Ctrl+B or interrupt). */
  private readonly jobs = new Map<string, BashJob>();
  /** Running foreground jobs that can still be moved to the background (Ctrl+B). */
  private readonly foreground = new Map<string, BashJob>();
  private readonly waiters = new Map<string, Set<() => void>>();
  private readonly stallWatchers = new Map<string, () => void>();
  private uiCtx: ExtensionContext | undefined;
  private detached = false;

  constructor(pi: ExtensionAPI) {
    this.pi = pi;
  }

  /** Remember a context for footer status updates. */
  setUiContext(ctx: ExtensionContext | undefined): void {
    this.uiCtx = ctx;
    this.updateStatus();
  }

  /** Claude Code style task id: `b` followed by 8 base36 characters. */
  createTaskId(): string {
    const bytes = randomBytes(8);
    let id = "b";
    for (let i = 0; i < 8; i++) {
      id += TASK_ID_ALPHABET[bytes[i]! % TASK_ID_ALPHABET.length];
    }
    return id;
  }

  /** Track a foreground job so Ctrl+B and status hints know about it. */
  trackForeground(job: BashJob): void {
    this.foreground.set(job.taskId, job);
    const remove = (): void => {
      if (this.foreground.get(job.taskId) === job) this.foreground.delete(job.taskId);
    };
    void job.done.then(remove);
    void job.whenBackgrounded.then(remove);
  }

  hasForegroundJobs(): boolean {
    for (const job of this.foreground.values()) {
      if (!job.isSettled) return true;
    }
    return false;
  }

  /** Move a running foreground job to the background. Returns false if it already finished. */
  promoteToBackground(job: BashJob): boolean {
    if (this.detached) return false;
    if (job.backgrounded || job.isSettled) return false;
    this.trackBackground(job);
    job.markBackgrounded();
    return true;
  }

  /** Ctrl+B: move every running foreground command to the background. Returns how many moved. */
  backgroundAllForeground(): number {
    let count = 0;
    for (const job of [...this.foreground.values()]) {
      if (job.isSettled) {
        this.foreground.delete(job.taskId);
        continue;
      }
      if (this.promoteToBackground(job)) count++;
    }
    this.updateStatus();
    return count;
  }

  /** Register a job as a background task and wire its completion handler. */
  trackBackground(job: BashJob): BashTaskState {
    job.backgrounded = true;
    this.foreground.delete(job.taskId);
    const state: BashTaskState = {
      taskId: job.taskId,
      command: job.command,
      description: job.description,
      status: "running",
      startTime: job.startedAt,
      outputPath: job.outputPath,
      toolUseId: job.toolUseId,
      notified: false,
    };
    this.states.set(state.taskId, state);
    this.jobs.set(state.taskId, job);
    if (!this.detached) this.persist(state);
    this.prune();
    this.startStallWatchdog(job);
    void job.done.then((settlement) => this.finishJob(job, settlement));
    this.updateStatus();
    return state;
  }

  getState(taskId: string): BashTaskState | undefined {
    return this.states.get(taskId);
  }

  /** Live tail snapshot for a running task. */
  getLiveSnapshot(taskId: string): OutputSnapshot | undefined {
    return this.jobs.get(taskId)?.snapshot();
  }

  isRunning(taskId: string): boolean {
    return this.states.get(taskId)?.status === "running";
  }

  /** All known tasks, newest first, running tasks first. */
  listTasks(): BashTaskState[] {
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
   * Stop a running task via explicit user/model request (`killed`) or an
   * aborted kill call (`aborted`). This is the only path that kills a process.
   */
  async killTask(taskId: string, reason: "killed" | "aborted"): Promise<BashTaskState | undefined> {
    const state = this.states.get(taskId);
    if (!state || state.status !== "running") return state;
    if (reason === "killed") {
      this.states.set(taskId, { ...state, notified: true });
    }
    this.stopStallWatchdog(taskId);
    const job = this.jobs.get(taskId);
    if (job) {
      job.kill(reason);
      const settlement = await job.done;
      if (this.jobs.has(taskId)) this.finishJob(job, settlement);
    }
    return this.states.get(taskId);
  }

  /**
   * Detach from the current session without killing anything: live commands
   * keep running as detached processes and keep writing their output files.
   */
  resetSession(): void {
    this.detach();
    this.detached = false;
    this.uiCtx = undefined;
  }

  /** Detach on extension teardown without killing live jobs. */
  shutdown(): void {
    this.detach();
    this.uiCtx = undefined;
  }

  /** Restore persisted task records from session entries. */
  restoreFromSession(ctx: ExtensionContext): void {
    const restored = new Map<string, BashTaskState>();
    for (const entry of ctx.sessionManager.getEntries()) {
      if (entry.type !== "custom" || entry.customType !== TASK_STATE_ENTRY) continue;
      const data = entry.data as BashTaskState | undefined;
      if (data && typeof data.taskId === "string") restored.set(data.taskId, { ...data });
    }
    for (const [taskId, state] of restored) this.states.set(taskId, state);

    for (const state of [...this.states.values()]) {
      if (state.status !== "running") continue;
      const interrupted: BashTaskState = {
        ...state,
        status: "failed",
        endTime: Date.now(),
        exitCode: null,
        error: "Interrupted when the session restarted",
        notified: true,
      };
      this.states.set(state.taskId, interrupted);
      try {
        this.persist(interrupted);
      } catch {
        // Session may not accept writes while restarting; in-memory state still corrects it.
      }
    }

    this.prune();
    this.updateStatus();
  }

  private detach(): void {
    this.detached = true;
    for (const cancel of [...this.stallWatchers.values()]) cancel();
    this.stallWatchers.clear();
    for (const taskId of [...this.waiters.keys()]) this.resolveWaiters(taskId);
    this.foreground.clear();
    this.jobs.clear();
    this.states.clear();
    this.updateStatus();
  }

  private finishJob(job: BashJob, settlement: BashSettlement): void {
    if (!this.jobs.has(job.taskId)) return;
    this.jobs.delete(job.taskId);
    this.stopStallWatchdog(job.taskId);
    const previous = this.states.get(job.taskId);
    if (!previous) return;

    const shouldNotify = !previous.notified && !this.detached;
    const next: BashTaskState = {
      ...previous,
      status: settlement.status,
      endTime: Date.now(),
      exitCode: settlement.exitCode,
      error: settlement.failure,
      ...(shouldNotify ? { notified: true } : {}),
    };
    this.states.set(next.taskId, next);
    if (!this.detached) this.persist(next);
    this.resolveWaiters(next.taskId);
    this.updateStatus();
    if (shouldNotify) this.notify(next);
  }

  private startStallWatchdog(job: BashJob): void {
    const state = this.states.get(job.taskId);
    if (!state) return;
    let lastBytes = job.snapshot().truncation.totalBytes;
    let lastGrowth = Date.now();
    let cancelled = false;
    const timer = setInterval(() => {
      if (cancelled || this.detached) return;
      const snapshot = job.snapshot();
      const bytes = snapshot.truncation.totalBytes;
      if (bytes > lastBytes) {
        lastBytes = bytes;
        lastGrowth = Date.now();
        return;
      }
      if (Date.now() - lastGrowth < STALL_THRESHOLD_MS) return;
      const tail = snapshot.content.slice(-STALL_TAIL_BYTES);
      if (!looksLikePrompt(tail)) {
        // Not a prompt — keep watching; wait another threshold instead of re-reading every tick.
        lastGrowth = Date.now();
        return;
      }
      cancelled = true;
      clearInterval(timer);
      this.stallWatchers.delete(job.taskId);
      if (this.detached) return;
      this.notifyStall(state, tail);
    }, STALL_CHECK_INTERVAL_MS);
    timer.unref();
    this.stallWatchers.set(job.taskId, () => {
      cancelled = true;
      clearInterval(timer);
    });
  }

  private stopStallWatchdog(taskId: string): void {
    const cancel = this.stallWatchers.get(taskId);
    if (!cancel) return;
    this.stallWatchers.delete(taskId);
    cancel();
  }

  private notify(state: BashTaskState): void {
    if (state.status === "running") return;
    const details: TaskNotificationDetails = {
      kind: "completion",
      taskId: state.taskId,
      description: state.description,
      command: state.command,
      status: state.status,
      exitCode: state.exitCode ?? null,
      outputPath: state.outputPath,
      toolUseId: state.toolUseId,
    };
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

  private notifyStall(state: BashTaskState, lastOutput: string): void {
    const details: TaskNotificationDetails = {
      kind: "stall",
      taskId: state.taskId,
      description: state.description,
      command: state.command,
      outputPath: state.outputPath,
      toolUseId: state.toolUseId,
      lastOutput,
    };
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

  private resolveWaiters(taskId: string): void {
    const set = this.waiters.get(taskId);
    if (!set) return;
    this.waiters.delete(taskId);
    for (const callback of [...set]) callback();
  }

  private persist(state: BashTaskState): void {
    this.pi.appendEntry(TASK_STATE_ENTRY, { ...state });
  }

  private updateStatus(): void {
    if (!this.uiCtx) return;
    let running = 0;
    for (const state of this.states.values()) {
      if (state.status === "running") running++;
    }
    try {
      this.uiCtx.ui.setStatus(
        "claude-bash",
        running > 0 ? (running === 1 ? "1 shell" : `${running} shells`) : undefined,
      );
    } catch {
      // Context may be stale after a session switch.
    }
  }

  private prune(): void {
    if (this.states.size <= MAX_RETAINED_TASKS) return;
    const terminal = [...this.states.values()]
      .filter((state) => state.status !== "running")
      .sort((a, b) => a.startTime - b.startTime);
    let excess = this.states.size - MAX_RETAINED_TASKS;
    for (const state of terminal) {
      if (excess <= 0) break;
      this.states.delete(state.taskId);
      void removeOutputFile(state.outputPath);
      excess--;
    }
  }
}
