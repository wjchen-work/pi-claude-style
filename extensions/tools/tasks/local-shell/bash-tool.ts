/**
 * Background-capable replacement for pi's built-in `bash` tool.
 *
 * Keeps pi's schema, output conventions (seconds timeout, 2000-line / 50KB
 * tail truncation, temp-file pointer) and structuredContent shape, and adds
 * background fields and behavior:
 *
 * - `description`: concise summary used in notifications and UI;
 * - `run_in_background`: start and return immediately with a task id and
 *   output file path, then notify the model when the command finishes;
 * - timeout expiry moves a foreground command to the background (Ctrl+Shift+B
 *   does the same on demand); aborting the tool call (Esc / steering) kills
 *   the command like pi's built-in bash;
 * - model-facing output matches pi's built-in bash conventions.
 */

import { Type } from "typebox";
import {
  type AgentToolResult,
  type AgentToolUpdateCallback,
  type BashToolDetails as PiBashToolDetails,
  type ExtensionAPI,
} from "@earendil-works/pi-coding-agent";
import { safeSetStatus } from "../../../shared/ui.ts";
import { appendStatus, truncationNotice } from "./result-format.ts";
import { BashJob, resolveTimeoutMs, type BashSettlement } from "./job.ts";
import type { TaskManager } from "../manager.ts";
import type { TaskStatus } from "../types.ts";
import type { LocalShellTasks } from "./index.ts";
import { readOutputFileFull, removeOutputFile, type OutputSnapshot } from "../output.ts";
import { buildSessionEnv } from "./session-env.ts";

const BASH_UPDATE_THROTTLE_MS = 100;
/** Output limit of `structuredContent.output`, matching pi's built-in bash tool. */
const STRUCTURED_OUTPUT_MAX_BYTES = 1024 * 1024;
/** Delay before showing the background hint while a foreground command runs. */
const BACKGROUND_HINT_DELAY_MS = 2000;

export interface BashToolDetails extends PiBashToolDetails {
  backgroundTaskId?: string;
  backgrounded?: boolean;
  outputPath?: string;
  status?: TaskStatus;
  exitCode?: number | null;
}

const bashSchema = Type.Object({
  command: Type.String({ description: "Shell command to execute" }),
  timeout: Type.Optional(
    Type.Number({
      description:
        "Timeout in seconds (optional, no default timeout). When a foreground command exceeds the timeout it is moved to the background and keeps running. Interrupting the tool call stops (kills) the command. Commands started with run_in_background are not subject to a timeout.",
    }),
  ),
  description: Type.Optional(
    Type.String({
      description:
        "Clear, concise description of what this command does in active voice (used in background notifications and task summaries).",
    }),
  ),
  run_in_background: Type.Optional(
    Type.Boolean({
      description:
        "Set to true to run this command in the background. Returns immediately with a task ID and output file path; you will be notified when it completes. Use TaskOutput to read the output later. Do not append '&' to the command when using this parameter.",
    }),
  ),
});

const bashOutputSchema = Type.Object({
  output: Type.String({ description: "Combined stdout and stderr, possibly truncated" }),
  truncated: Type.Boolean(),
  full_output_path: Type.Optional(Type.String({ description: "Full output, when truncated" })),
  full_output_error: Type.Optional(
    Type.String({ description: "Why the full output could not be saved, when truncated and saving failed" }),
  ),
  exit_code: Type.Number(),
  wall_time_seconds: Type.Number(),
});

const BASH_PROMPT_SNIPPET = "Execute bash commands (ls, grep, find, etc.)";

const BASH_PROMPT_GUIDELINES = [
  "You can inspect PI_* environment variables for current model and session details.",
  "You can use the `run_in_background` parameter to run a command in the background. Only use this if you don't need the result immediately and are OK being notified when it completes later. You do not need to check the output right away - you'll be notified when it finishes. Do not use '&' at the end of the command when using this parameter.",
  "Use `TaskOutput` to read a background task's output (optionally waiting for it to finish) and `TaskStop` to stop a running background task.",
  "A foreground command that exceeds its timeout is moved to the background and keeps running. Interrupting a foreground tool call (Esc or steering) stops the command.",
];

function formatDescription(command: string, description: string | undefined): string {
  const trimmed = description?.trim();
  if (trimmed) return trimmed;
  const singleLine = command.replace(/\s+/g, " ").trim();
  if (!singleLine) return "shell command";
  return singleLine.length > 80 ? `${singleLine.slice(0, 77)}...` : singleLine;
}

function backgroundStartedResult(
  job: BashJob,
  reason?: string,
): AgentToolResult<BashToolDetails> {
  const lead = reason ? `${reason} ` : "";
  const text = `${lead}Command running in background with ID: ${job.taskId}. Output is being written to: ${job.outputPath}. You will be notified when it completes; use TaskOutput to read the output or wait for it.`;
  return {
    content: [{ type: "text", text }],
    details: {
      backgroundTaskId: job.taskId,
      backgrounded: true,
      outputPath: job.outputPath,
      status: "running",
    },
    structuredContent: {
      output: text,
      truncated: false,
      exit_code: 0,
      wall_time_seconds: Math.round((Date.now() - job.startedAt) / 100) / 10,
    },
  };
}

async function readStructuredOutput(
  job: BashJob,
  snapshot: OutputSnapshot,
): Promise<{ content: string; truncated: boolean }> {
  if (!snapshot.truncation.truncated) return { content: snapshot.content, truncated: false };
  try {
    return await readOutputFileFull(job.outputPath, STRUCTURED_OUTPUT_MAX_BYTES);
  } catch {
    return { content: snapshot.content, truncated: true };
  }
}

async function buildForegroundResult(
  job: BashJob,
  settlement: BashSettlement,
): Promise<AgentToolResult<BashToolDetails>> {
  const snapshot = job.snapshot();
  const truncation = snapshot.truncation;
  const fileError = job.fileError();
  const fileCapped = job.capture.fileWasCapped();
  const outputError = fileError ?? (fileCapped ? "Output exceeded 5GB and further output was not saved" : undefined);

  const details: BashToolDetails = {};
  if (truncation.truncated) details.truncation = truncation;

  let text: string;
  if (truncation.truncated && !outputError) {
    details.fullOutputPath = job.outputPath;
    text =
      (truncation.content || "(no output)") +
      truncationNotice(truncation, snapshot.lastLineBytes, job.outputPath, undefined);
  } else {
    if (outputError) details.fullOutputError = outputError;
    text = truncation.content || "(no output)";
  }

  if (settlement.status === "killed") {
    throw new Error(appendStatus(truncation.content, settlement.failure ?? "Command was stopped"));
  }

  if (settlement.status === "failed" && settlement.exitCode === null) {
    if (!truncation.truncated) void removeOutputFile(job.outputPath);
    const failureText = appendStatus(truncation.content, settlement.failure ?? "Command failed");
    return { content: [{ type: "text", text: failureText }], details, isError: true };
  }

  const fullOutput = await readStructuredOutput(job, snapshot);
  const exitCode = settlement.exitCode ?? (settlement.status === "failed" ? 1 : 0);
  const structuredContent = {
    output: fullOutput.content,
    truncated: fullOutput.truncated,
    ...(fullOutput.truncated && !outputError ? { full_output_path: job.outputPath } : {}),
    ...(fullOutput.truncated && outputError ? { full_output_error: outputError } : {}),
    exit_code: exitCode,
    wall_time_seconds: Math.round((Date.now() - job.startedAt) / 100) / 10,
  };

  if (!truncation.truncated) void removeOutputFile(job.outputPath);

  if (settlement.status === "failed") {
    return {
      content: [{ type: "text", text: appendStatus(text, `Command exited with code ${exitCode}`) }],
      details,
      structuredContent,
      isError: true,
    };
  }

  return { content: [{ type: "text", text }], details, structuredContent };
}

interface PartialUpdater {
  schedule(): void;
  stop(): void;
}

/** Throttled streaming snapshots so the TUI can show output while a foreground command runs. */
function createPartialUpdater(
  job: BashJob,
  onUpdate: AgentToolUpdateCallback<BashToolDetails> | undefined,
): PartialUpdater {
  if (!onUpdate) {
    return { schedule: () => undefined, stop: () => undefined };
  }
  let timer: NodeJS.Timeout | undefined;
  let dirty = false;
  let lastEmitAt = 0;

  const emit = (): void => {
    timer = undefined;
    if (!dirty) return;
    dirty = false;
    lastEmitAt = Date.now();
    const snapshot = job.snapshot();
    const details: BashToolDetails = {};
    if (snapshot.truncation.truncated) details.truncation = snapshot.truncation;
    if (snapshot.truncation.truncated && !job.fileError()) details.fullOutputPath = job.outputPath;
    onUpdate({ content: [{ type: "text", text: snapshot.content }], details });
  };

  return {
    schedule: () => {
      dirty = true;
      if (timer) return;
      const delay = Math.max(0, BASH_UPDATE_THROTTLE_MS - (Date.now() - lastEmitAt));
      timer = setTimeout(emit, delay);
      timer.unref();
    },
    stop: () => {
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      dirty = false;
    },
  };
}

export function registerBashTool(
  pi: ExtensionAPI,
  manager: TaskManager,
  localShell: LocalShellTasks,
): void {
  pi.registerTool<typeof bashSchema, BashToolDetails>({
    name: "bash",
    label: "bash",
    description:
      "Execute a bash command in the current working directory. Returns stdout and stderr. Output is truncated to last 2000 lines or 50KB (whichever is hit first); larger output is saved to a temp file and the truncation notice includes the file path. Optionally provide a timeout in seconds; on timeout a foreground command keeps running in the background. Interrupting the tool call stops the command. Set run_in_background to true to run the command in the background and return immediately.",
    promptSnippet: BASH_PROMPT_SNIPPET,
    promptGuidelines: BASH_PROMPT_GUIDELINES,
    parameters: bashSchema,
    outputSchema: bashOutputSchema,
    constrainedSampling: { type: "json_schema", strict: "prefer" },

    async execute(toolCallId, params, signal, onUpdate, ctx) {
      if (signal?.aborted) {
        return {
          content: [{ type: "text", text: "Operation aborted" }],
          details: {},
          isError: true,
        };
      }
      const timeoutMs = resolveTimeoutMs(params.timeout);
      manager.setUiContext(ctx);
      const taskId = manager.createTaskId("local_bash");
      const job = new BashJob({
        taskId,
        command: params.command,
        description: formatDescription(params.command, params.description),
        cwd: ctx.cwd,
        toolUseId: toolCallId,
      });

      const env = buildSessionEnv(ctx);

      if (params.run_in_background) {
        localShell.trackBackground(job);
        job.start(env);
        return backgroundStartedResult(job);
      }

      const updater = createPartialUpdater(job, onUpdate);
      job.onOutput = updater.schedule;
      if (onUpdate) onUpdate({ content: [], details: {} });

      localShell.trackForeground(job);
      job.start(env);
      const hintTimer = setTimeout(() => {
        if (!job.isSettled && !job.backgrounded) {
          safeSetStatus(ctx, "claude-bash-hint", "ctrl+shift+b to run in background");
        }
      }, BACKGROUND_HINT_DELAY_MS);
      hintTimer.unref();

      let timeoutHandle: NodeJS.Timeout | undefined;
      let onAbort: (() => void) | undefined;

      try {
        const outcome = await Promise.race<"done" | "timeout" | "aborted" | "backgrounded">([
          job.done.then(() => "done" as const),
          job.whenBackgrounded.then(() => "backgrounded" as const),
          timeoutMs === undefined
            ? new Promise<never>(() => undefined)
            : new Promise<"timeout">((resolve) => {
              timeoutHandle = setTimeout(() => resolve("timeout"), timeoutMs);
              timeoutHandle.unref();
            }),
          signal === undefined
            ? new Promise<never>(() => undefined)
            : new Promise<"aborted">((resolve) => {
              if (signal.aborted) {
                resolve("aborted");
                return;
              }
              onAbort = () => resolve("aborted");
              signal.addEventListener("abort", onAbort, { once: true });
            }),
        ]);

        if (outcome === "done") {
          return await buildForegroundResult(job, job.settlement!);
        }

        if (outcome === "backgrounded") {
          return backgroundStartedResult(job);
        }

        // The command already finished before the timeout/interrupt arrived.
        if (job.isSettled) {
          return await buildForegroundResult(job, job.settlement!);
        }

        if (outcome === "aborted") {
          // User interrupt (Esc or steering): stop the command, like pi's built-in bash.
          job.kill("aborted");
          return await buildForegroundResult(job, await job.done);
        }

        localShell.promoteToBackground(job);
        return backgroundStartedResult(
          job,
          `Command exceeded the ${params.timeout}s timeout and was moved to the background.`,
        );
      } finally {
        updater.stop();
        job.onOutput = undefined;
        if (timeoutHandle) clearTimeout(timeoutHandle);
        clearTimeout(hintTimer);
        safeSetStatus(ctx, "claude-bash-hint", undefined);
        if (signal && onAbort) signal.removeEventListener("abort", onAbort);
      }
    },
  });
}
