/**
 * Background-capable replacement for pi's built-in `bash` tool.
 *
 * Keeps pi's schema and output conventions (seconds timeout, tail truncation,
 * temp-file pointer) and adds Claude Code's background fields and behavior:
 *
 * - `description`: concise summary used in notifications and UI;
 * - `run_in_background`: start and return immediately with a task id and
 *   output file path, then notify the model when the command finishes;
 * - timeout expiry or a tool-call interruption moves a foreground command to
 *   the background instead of killing it (`Ctrl+B` does the same on demand);
 * - outputs over 30,000 characters become a `<persisted-output>` message with
 *   a 2KB preview and the full output path, like Claude Code.
 */

import { delimiter, join } from "node:path";
import { Type } from "typebox";
import {
  formatSize,
  getAgentDir,
  type AgentToolResult,
  type AgentToolUpdateCallback,
  type BashToolDetails as PiBashToolDetails,
  type ExtensionAPI,
  type ExtensionToolContext,
} from "@earendil-works/pi-coding-agent";
import { appendStatus, truncationNotice } from "./format.ts";
import { BashJob, resolveTimeoutMs, type BashSettlement } from "./job.ts";
import type { BashTaskManager, BashTaskStatus } from "./manager.ts";
import { readOutputFileHead, removeOutputFile } from "./output.ts";

const BASH_UPDATE_THROTTLE_MS = 100;
/** Claude Code's per-tool result persistence threshold (30K chars). */
const PERSIST_THRESHOLD_CHARS = 30_000;
/** Claude Code's preview size for persisted tool results. */
const PREVIEW_SIZE_BYTES = 2000;
/** Delay before showing the Ctrl+B hint while a foreground command runs. */
const BACKGROUND_HINT_DELAY_MS = 2000;

export interface BashToolDetails extends PiBashToolDetails {
  backgroundTaskId?: string;
  backgrounded?: boolean;
  outputPath?: string;
  status?: BashTaskStatus;
  exitCode?: number | null;
}

const bashSchema = Type.Object({
  command: Type.String({ description: "Shell command to execute" }),
  timeout: Type.Optional(
    Type.Number({
      description:
        "Timeout in seconds (optional, no default timeout). When a foreground command exceeds the timeout it is moved to the background and keeps running; it is never killed. Commands started with run_in_background are not subject to a timeout.",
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
        "Set to true to run this command in the background. Returns immediately with a task ID and output file path; you will be notified when it completes. Use bash_output to read the output later. Do not append '&' to the command when using this parameter.",
    }),
  ),
});

const BASH_PROMPT_SNIPPET = "Execute bash commands (ls, grep, find, etc.)";

const BASH_PROMPT_GUIDELINES = [
  "You can inspect PI_* environment variables for current model and session details.",
  "You can use the `run_in_background` parameter to run a command in the background. Only use this if you don't need the result immediately and are OK being notified when it completes later. You do not need to check the output right away - you'll be notified when it finishes. Do not use '&' at the end of the command when using this parameter.",
  "Use `bash_output` to read a background task's output (optionally waiting for it to finish) and `bash_kill` to stop a running background task.",
  "Running commands are never killed automatically: a foreground command that exceeds its timeout or is interrupted moves to the background and keeps running. Only `bash_kill` stops a task.",
];

/** Environment passed to every shell command, including pi's PI_* session variables. */
function buildSessionEnv(ctx: ExtensionToolContext): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.PI_SESSION_ID;
  delete env.PI_SESSION_FILE;
  delete env.PI_PROVIDER;
  delete env.PI_MODEL;
  delete env.PI_REASONING_LEVEL;

  const pathKey = Object.keys(env).find((key) => key.toLowerCase() === "path") ?? "PATH";
  const binDir = join(getAgentDir(), "bin");
  const currentPath = env[pathKey] ?? "";
  const entries = currentPath.split(delimiter).filter(Boolean);
  if (!entries.includes(binDir)) {
    env[pathKey] = [binDir, currentPath].filter(Boolean).join(delimiter);
  }

  env.PI_SESSION_ID = ctx.sessionManager.getSessionId();
  const sessionFile = ctx.sessionManager.getSessionFile();
  if (sessionFile) env.PI_SESSION_FILE = sessionFile;
  if (ctx.model) {
    env.PI_PROVIDER = ctx.model.provider;
    env.PI_MODEL = ctx.model.id;
  }
  if (ctx.thinkingLevel) env.PI_REASONING_LEVEL = ctx.thinkingLevel;
  return env;
}

function formatDescription(command: string, description: string | undefined): string {
  const trimmed = description?.trim();
  if (trimmed) return trimmed;
  const singleLine = command.replace(/\s+/g, " ").trim();
  if (!singleLine) return "shell command";
  return singleLine.length > 80 ? `${singleLine.slice(0, 77)}...` : singleLine;
}

function safeSetStatus(ctx: ExtensionToolContext, key: string, text: string | undefined): void {
  try {
    ctx.ui?.setStatus(key, text);
  } catch {
    // Context may be stale after a session switch.
  }
}

function backgroundStartedResult(
  job: BashJob,
  reason?: string,
): AgentToolResult<BashToolDetails> {
  const lead = reason ? `${reason} ` : "";
  const text = `${lead}Command running in background with ID: ${job.taskId}. Output is being written to: ${job.outputPath}. You will be notified when it completes; use bash_output to read the output or wait for it.`;
  return {
    content: [{ type: "text", text }],
    details: {
      backgroundTaskId: job.taskId,
      backgrounded: true,
      outputPath: job.outputPath,
      status: "running",
    },
  };
}

/** Claude Code's `<persisted-output>` message: size, full path and a 2KB preview. */
async function buildPersistedOutput(job: BashJob, totalBytes: number): Promise<string> {
  let preview = "";
  try {
    preview = await readOutputFileHead(job.outputPath, PREVIEW_SIZE_BYTES);
  } catch {
    preview = job.snapshot().content.slice(0, PREVIEW_SIZE_BYTES);
  }
  const size = totalBytes > 0 ? totalBytes : Buffer.byteLength(preview, "utf-8");
  const hasMore = size > PREVIEW_SIZE_BYTES;
  return [
    "<persisted-output>",
    `Output too large (${formatSize(size)}). Full output saved to: ${job.outputPath}`,
    "",
    `Preview (first ${formatSize(PREVIEW_SIZE_BYTES)}):`,
    preview + (hasMore ? "\n..." : ""),
    "</persisted-output>",
  ].join("\n");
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
  const shouldPersist = outputError === undefined && snapshot.content.length > PERSIST_THRESHOLD_CHARS;

  const details: BashToolDetails = {};
  if (truncation.truncated) details.truncation = truncation;

  let text: string;
  if (shouldPersist) {
    details.fullOutputPath = job.outputPath;
    text = await buildPersistedOutput(job, truncation.totalBytes);
  } else if (truncation.truncated && !outputError) {
    details.fullOutputPath = job.outputPath;
    text =
      (truncation.content || "(no output)") +
      truncationNotice(truncation, snapshot.lastLineBytes, job.outputPath, undefined);
  } else {
    if (outputError) details.fullOutputError = outputError;
    if (!truncation.truncated) void removeOutputFile(job.outputPath);
    text = truncation.content || "(no output)";
  }

  if (settlement.status === "killed") {
    throw new Error(appendStatus(truncation.content, settlement.failure ?? "Command was stopped"));
  }

  if (settlement.status === "failed" && settlement.exitCode === null) {
    const failureText = appendStatus(truncation.content, settlement.failure ?? "Command failed");
    return { content: [{ type: "text", text: failureText }], details, isError: true };
  }

  if (settlement.status === "failed") {
    const exitCode = settlement.exitCode ?? 1;
    return {
      content: [{ type: "text", text: appendStatus(text, `Command exited with code ${exitCode}`) }],
      details,
      isError: true,
    };
  }

  return { content: [{ type: "text", text }], details };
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

export function registerBashTool(pi: ExtensionAPI, manager: BashTaskManager): void {
  pi.registerTool<typeof bashSchema, BashToolDetails>({
    name: "bash",
    label: "bash",
    description:
      "Execute a bash command in the current working directory. Returns stdout and stderr. Output is truncated to last 2000 lines or 50KB (whichever is hit first); larger output is saved to a temp file and returned as a <persisted-output> preview. Optionally provide a timeout in seconds; on timeout a foreground command keeps running in the background. Set run_in_background to true to run the command in the background and return immediately.",
    promptSnippet: BASH_PROMPT_SNIPPET,
    promptGuidelines: BASH_PROMPT_GUIDELINES,
    parameters: bashSchema,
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
      const taskId = manager.createTaskId();
      const job = new BashJob({
        taskId,
        command: params.command,
        description: formatDescription(params.command, params.description),
        cwd: ctx.cwd,
        toolUseId: toolCallId,
      });

      const env = buildSessionEnv(ctx);

      if (params.run_in_background) {
        manager.trackBackground(job);
        job.start(env);
        return backgroundStartedResult(job);
      }

      const updater = createPartialUpdater(job, onUpdate);
      job.onOutput = updater.schedule;
      if (onUpdate) onUpdate({ content: [], details: {} });

      manager.trackForeground(job);
      job.start(env);
      const hintTimer = setTimeout(() => {
        if (!job.isSettled && !job.backgrounded) {
          safeSetStatus(ctx, "claude-bash-hint", "ctrl+b to run in background");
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

        if (outcome === "timeout") {
          manager.promoteToBackground(job);
          return backgroundStartedResult(
            job,
            `Command exceeded the ${params.timeout}s timeout and was moved to the background.`,
          );
        }

        // Interrupted (e.g. the user submitted a new message): never kill.
        manager.promoteToBackground(job);
        return backgroundStartedResult(
          job,
          "Command was interrupted and moved to the background.",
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
