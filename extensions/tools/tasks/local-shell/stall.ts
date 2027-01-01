/**
 * Stall detection for background bash tasks.
 *
 * Claude Code notifies the model when a running background command stops
 * producing output and its tail looks like an interactive prompt. The pattern
 * list, thresholds and watchdog timer live here so LocalShellTasks only wires
 * lifecycle callbacks.
 */

import type { BashJob } from "./job.ts";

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

/**
 * Watch a job for stalled output and invoke `onStall` with the retained tail
 * once. Returns a cancel function; the timer is always unref()'d.
 */
export function watchStall(job: BashJob, onStall: (lastOutput: string) => void): () => void {
  let lastBytes = job.snapshot().truncation.totalBytes;
  let lastGrowth = Date.now();
  let cancelled = false;
  const timer = setInterval(() => {
    if (cancelled) return;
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
    onStall(tail);
  }, STALL_CHECK_INTERVAL_MS);
  timer.unref();
  return () => {
    cancelled = true;
    clearInterval(timer);
  };
}
