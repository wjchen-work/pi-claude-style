/**
 * A single shell job for the background-capable bash tool.
 *
 * Execution is delegated to pi's own local bash backend
 * (`createLocalBashOperations`), so shell resolution (Git Bash on Windows,
 * stdin/env command transport), detached process groups and process-tree
 * killing behave exactly like pi's built-in bash tool. This class only adds
 * output capture and a lifecycle that a job can outlive its tool call.
 *
 * A foreground job is killed when the tool call is aborted by the user, a
 * background job is killed by `TaskStop` / `/tasks stop`, and all remaining
 * jobs are killed on session shutdown. Only a timeout moves a foreground job
 * to the background.
 */

import {
  createLocalBashOperations,
  type BashOperations,
} from "@earendil-works/pi-coding-agent";
import { errorMessage } from "../../../shared/text.ts";
import { createOutputPath, OutputCapture, type OutputSnapshot } from "../output.ts";
import { interpretCommandExit } from "./command-semantics.ts";

const MAX_TIMEOUT_MS = 2_147_483_647;
const MAX_TIMEOUT_SECONDS = MAX_TIMEOUT_MS / 1000;

export type BashJobFinalStatus = "completed" | "failed" | "killed";

/** Why a job is running as a background task. */
export type BashBackgroundCause = "explicit" | "timeout" | "user";

/** Resolved outcome of a job, whether it ran in the foreground or background. */
export interface BashSettlement {
  status: BashJobFinalStatus;
  exitCode: number | null;
  /** Why the job was killed or failed before/without a meaningful exit code. */
  failure?: string;
  /** Non-error meaning of a non-zero exit code (e.g. "No matches found" for grep exit 1). */
  interpretation?: string;
}

/** Validate a timeout in seconds (pi's bash tool convention) and return milliseconds. */
export function resolveTimeoutMs(timeout: number | undefined): number | undefined {
  if (timeout === undefined) return undefined;
  if (!Number.isFinite(timeout) || timeout <= 0) {
    throw new Error("Invalid timeout: must be a finite number of seconds");
  }
  const timeoutMs = timeout * 1000;
  if (timeoutMs > MAX_TIMEOUT_MS) {
    throw new Error(`Invalid timeout: maximum is ${MAX_TIMEOUT_SECONDS} seconds`);
  }
  return timeoutMs;
}

let shellOps: BashOperations | undefined;

function shellOperations(): BashOperations {
  shellOps ??= createLocalBashOperations();
  return shellOps;
}

export interface BashJobOptions {
  taskId: string;
  command: string;
  description: string;
  cwd: string;
  toolUseId?: string;
}

export class BashJob {
  readonly taskId: string;
  readonly command: string;
  readonly description: string;
  readonly cwd: string;
  readonly toolUseId: string | undefined;
  readonly outputPath: string;
  readonly capture: OutputCapture;
  readonly startedAt = Date.now();

  /** True once the job has been promoted/started as a background task. */
  backgrounded = false;

  /** Why the job was backgrounded (set by {@link markBackgrounded}). */
  backgroundCause: BashBackgroundCause = "explicit";

  /**
   * Set by the waiting foreground tool call when it reports a settled job's
   * result itself, suppressing the duplicate completion notification.
   */
  reportedByTool = false;

  /** Called after each output chunk is captured (used for throttled progress updates). */
  onOutput: (() => void) | undefined;

  private readonly controller = new AbortController();
  private readonly settlePromise: Promise<BashSettlement>;
  private resolveSettle!: (settlement: BashSettlement) => void;
  private settlementValue: BashSettlement | undefined;
  private killReason: "killed" | "aborted" | undefined;
  private backgroundResolve: (() => void) | undefined;
  private readonly backgroundPromise: Promise<void>;
  private acceptingOutput = true;
  private started = false;

  constructor(options: BashJobOptions) {
    this.taskId = options.taskId;
    this.command = options.command;
    this.description = options.description;
    this.cwd = options.cwd;
    this.toolUseId = options.toolUseId;
    this.outputPath = createOutputPath(options.taskId);
    this.capture = new OutputCapture(this.outputPath);
    this.settlePromise = new Promise<BashSettlement>((resolve) => {
      this.resolveSettle = resolve;
    });
    this.backgroundPromise = new Promise<void>((resolve) => {
      this.backgroundResolve = resolve;
    });
  }

  /** Resolves once the process exited and all output is flushed. Never rejects. */
  get done(): Promise<BashSettlement> {
    return this.settlePromise;
  }

  /** Resolves when the job is moved to the background while its tool call is still waiting. */
  get whenBackgrounded(): Promise<void> {
    return this.backgroundPromise;
  }

  get isSettled(): boolean {
    return this.settlementValue !== undefined;
  }

  get settlement(): BashSettlement | undefined {
    return this.settlementValue;
  }

  /** Start running the command. Options such as `backgrounded` must be set before this call. */
  start(env: NodeJS.ProcessEnv): void {
    if (this.started) return;
    this.started = true;
    void this.run(env);
  }

  /** Mark the job as running in the background and wake any waiting foreground tool call. */
  markBackgrounded(cause: BashBackgroundCause): void {
    if (this.backgrounded) return;
    this.backgrounded = true;
    this.backgroundCause = cause;
    const resolve = this.backgroundResolve;
    this.backgroundResolve = undefined;
    resolve?.();
  }

  /** Kill the process tree (explicit `TaskStop` only). */
  kill(reason: "killed" | "aborted" = "killed"): void {
    if (this.settlementValue) return;
    this.killReason ??= reason;
    if (!this.controller.signal.aborted) this.controller.abort();
  }

  /** Current retained tail of the output (works while running and after finishing). */
  snapshot(): OutputSnapshot {
    return this.capture.snapshot();
  }

  /** Why the full output could not be written, if writing failed. */
  fileError(): string | undefined {
    return this.capture.fileError();
  }

  private async run(env: NodeJS.ProcessEnv): Promise<void> {
    let settlement: BashSettlement;
    try {
      const { exitCode } = await shellOperations().exec(this.command, this.cwd, {
        env,
        signal: this.controller.signal,
        onData: (data: Buffer) => {
          if (!this.acceptingOutput) return;
          this.capture.append(data);
          this.onOutput?.();
        },
      });
      if (this.killReason) {
        settlement = {
          status: "killed",
          exitCode: null,
          failure: this.killReason === "aborted" ? "Command aborted" : "Command was stopped",
        };
      } else if (exitCode === null) {
        settlement = {
          status: "failed",
          exitCode: null,
          failure: "Command terminated without an exit code",
        };
      } else {
        const semantics = interpretCommandExit(this.command, exitCode);
        settlement = {
          status: semantics.isError ? "failed" : "completed",
          exitCode,
          ...(semantics.message !== undefined ? { interpretation: semantics.message } : {}),
        };
      }
    } catch (error) {
      const message = errorMessage(error);
      if (message === "aborted") {
        settlement = {
          status: "killed",
          exitCode: null,
          failure: this.killReason === "aborted" ? "Command aborted" : "Command was stopped",
        };
      } else {
        settlement = { status: "failed", exitCode: null, failure: message };
      }
    }

    this.acceptingOutput = false;
    await this.capture.finish();
    this.settlementValue = settlement;
    this.resolveSettle(settlement);
  }
}
