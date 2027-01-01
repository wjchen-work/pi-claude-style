/**
 * `local_bash` task implementation (Claude Code's LocalShellTask).
 *
 * Owns the live `BashJob` handles: background jobs, foreground jobs that
 * Ctrl+Shift+B can promote, and the stall watchdog that notifies the model
 * when a command stops producing output on a prompt-like tail. State
 * transitions, persistence and notifications stay in the generic
 * `TaskManager`; this module only tells the manager how to kill a shell task,
 * where its live output tail lives, and how to clean up on shutdown.
 */

import type { TaskManager } from "../manager.ts";
import type { OutputSnapshot } from "../output.ts";
import {
  createTaskStateBase,
  type TaskKillReason,
  type TaskImplementation,
} from "../types.ts";
import type { BashBackgroundCause, BashJob, BashSettlement } from "./job.ts";
import type { LocalShellTaskState } from "./state.ts";
import { watchStall } from "./stall.ts";

export class LocalShellTasks implements TaskImplementation {
  readonly name = "LocalShellTask";
  readonly type = "local_bash" as const;
  readonly label = "Background command";

  private readonly manager: TaskManager;
  /** Running jobs that were backgrounded (explicitly or by timeout / Ctrl+Shift+B). */
  private readonly jobs = new Map<string, BashJob>();
  /** Running foreground jobs that can still be moved to the background (Ctrl+Shift+B). */
  private readonly foreground = new Map<string, BashJob>();
  private readonly stallWatchers = new Map<string, () => void>();

  constructor(manager: TaskManager) {
    this.manager = manager;
  }

  /** Track a foreground job so Ctrl+Shift+B and status hints know about it. */
  trackForeground(job: BashJob): void {
    this.foreground.set(job.taskId, job);
    const remove = (): void => {
      if (this.foreground.get(job.taskId) === job) this.foreground.delete(job.taskId);
    };
    void job.done.then(remove);
    void job.whenBackgrounded.then(remove);
  }

  /** Move a running foreground job to the background. Returns false if it already finished. */
  promoteToBackground(job: BashJob, cause: BashBackgroundCause = "user"): boolean {
    if (this.manager.isStopping()) return false;
    if (job.backgrounded || job.isSettled) return false;
    this.trackBackground(job, cause);
    return true;
  }

  /** Ctrl+Shift+B: move every running foreground command to the background. Returns how many moved. */
  backgroundAllForeground(): number {
    let count = 0;
    for (const job of [...this.foreground.values()]) {
      if (job.isSettled) {
        this.foreground.delete(job.taskId);
        continue;
      }
      if (this.promoteToBackground(job)) count++;
    }
    return count;
  }

  /** Register a job as a background task and wire its completion handler. */
  trackBackground(job: BashJob, cause: BashBackgroundCause = "explicit"): LocalShellTaskState {
    this.foreground.delete(job.taskId);
    const state: LocalShellTaskState = {
      ...createTaskStateBase(job.taskId, "local_bash", job.description, job.toolUseId),
      status: "running",
      command: job.command,
      startTime: job.startedAt,
      outputFile: job.outputPath,
    };
    this.jobs.set(state.id, job);
    this.manager.registerTask(state);
    job.markBackgrounded(cause);
    this.startStallWatchdog(job, state);
    void job.done.then((settlement) => this.finishJob(job, settlement));
    return state;
  }

  liveOutput(taskId: string): OutputSnapshot | undefined {
    return this.jobs.get(taskId)?.snapshot();
  }

  async kill(taskId: string, reason: TaskKillReason): Promise<void> {
    this.stopStallWatchdog(taskId);
    const job = this.jobs.get(taskId);
    if (!job) return;
    job.kill(reason === "aborted" ? "aborted" : "killed");
    const settlement = await job.done;
    if (this.jobs.get(taskId) === job) this.finishJob(job, settlement);
  }

  /** Session shutdown: kill every live shell process tree (background and foreground). */
  async shutdown(): Promise<void> {
    for (const cancel of [...this.stallWatchers.values()]) cancel();
    this.stallWatchers.clear();

    const live = new Map<string, BashJob>();
    for (const job of this.jobs.values()) live.set(job.taskId, job);
    for (const job of this.foreground.values()) live.set(job.taskId, job);
    for (const job of live.values()) {
      if (!job.isSettled) job.kill("killed");
    }
    await Promise.allSettled([...live.values()].map((job) => job.done));
    this.foreground.clear();
  }

  private finishJob(job: BashJob, settlement: BashSettlement): void {
    if (this.jobs.get(job.taskId) !== job) return;
    this.jobs.delete(job.taskId);
    this.stopStallWatchdog(job.taskId);
    const patch = {
      status: settlement.status,
      endTime: Date.now(),
      exitCode: settlement.exitCode,
      error: settlement.failure,
      ...(settlement.interpretation !== undefined
        ? { exitCodeInterpretation: settlement.interpretation }
        : {}),
    };
    // One microtask delay lets a foreground tool call that just saw the job
    // settle claim the result (`reportedByTool`) before the completion
    // notification fires, mirroring Claude Code's `markTaskNotified` race fix.
    void Promise.resolve().then(() => {
      this.manager.settleTask<LocalShellTaskState>(job.taskId, patch, {
        notify: !job.reportedByTool,
      });
    });
  }

  private startStallWatchdog(job: BashJob, state: LocalShellTaskState): void {
    const cancel = watchStall(job, (tail) => {
      this.stallWatchers.delete(job.taskId);
      if (this.manager.isStopping()) return;
      this.manager.sendNotification({
        kind: "stall",
        taskId: state.id,
        taskType: state.type,
        summary: `Background command "${state.description}" appears to be waiting for interactive input`,
        description: state.description,
        command: state.command,
        outputFile: state.outputFile,
        toolUseId: state.toolUseId,
        lastOutput: tail,
        guidance:
          "The command is likely blocked on an interactive prompt. Kill this task and re-run with piped input (e.g., `echo y | command`) or a non-interactive flag if one exists.",
      });
    });
    this.stallWatchers.set(job.taskId, cancel);
  }

  private stopStallWatchdog(taskId: string): void {
    const cancel = this.stallWatchers.get(taskId);
    if (!cancel) return;
    this.stallWatchers.delete(taskId);
    cancel();
  }
}
