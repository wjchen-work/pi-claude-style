/**
 * Output storage for background tasks.
 *
 * Every task streams its combined output to a log file under the temp
 * directory while a task type may additionally keep a bounded rolling tail in
 * memory (see `OutputCapture`). Model-facing output uses pi's usual 2000-line /
 * 50KB tail truncation; the file holds the complete output so `TaskOutput` and
 * structured output callers can read it later.
 *
 * Mirrors pi's internal `OutputAccumulator` (not exported from the package),
 * and adds snapshot/restore/structured-output helpers for background tasks.
 */

import { createWriteStream, mkdirSync, type WriteStream } from "node:fs";
import { open, readFile, stat, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { finished } from "node:stream/promises";
import {
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_LINES,
  truncateTail,
  type TruncationResult,
} from "@earendil-works/pi-coding-agent";
import { errorMessage } from "../../shared/text.ts";

/** Output limit for a single task's log file; further output is dropped instead of killing the process. */
export const MAX_OUTPUT_FILE_BYTES = 5 * 1024 * 1024 * 1024;

/** A snapshot of the retained tail plus the full-output truncation metadata. */
export interface OutputSnapshot {
  content: string;
  truncation: TruncationResult;
  lastLineBytes: number;
}

/** Output read back from disk for a task whose live job is gone. */
export interface FileOutputSnapshot {
  content: string;
  truncated: boolean;
  totalBytes: number;
}

/** Where a task's full output lives. */
export function createOutputPath(taskId: string): string {
  const dir = join(tmpdir(), "pi-claude-tasks");
  mkdirSync(dir, { recursive: true });
  return join(dir, `${taskId}.log`);
}

/** Best-effort removal of a task's output file. */
export async function removeOutputFile(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch {
    // Already gone or never created.
  }
}

function byteLength(text: string): number {
  return Buffer.byteLength(text, "utf-8");
}

export class OutputCapture {
  readonly outputPath: string;

  private readonly stream: WriteStream;
  private writeError: string | undefined;
  private writtenBytes = 0;
  private truncatedFile = false;
  private readonly decoder = new TextDecoder();
  private tailText = "";
  private tailBytes = 0;
  private totalRawBytes = 0;
  private totalDecodedBytes = 0;
  private completedLines = 0;
  private totalLines = 0;
  private currentLineBytes = 0;
  private hasOpenLine = false;
  private tailStartsAtLineBoundary = true;
  private readonly maxLines = DEFAULT_MAX_LINES;
  private readonly maxBytes = DEFAULT_MAX_BYTES;
  private readonly maxRollingBytes = DEFAULT_MAX_BYTES * 2;
  private finished = false;
  private closing: Promise<void> | undefined;

  constructor(outputPath: string) {
    this.outputPath = outputPath;
    this.stream = createWriteStream(outputPath, { flags: "w" });
    this.stream.on("error", (error) => {
      this.writeError ??= error.message;
    });
  }

  /** Append a raw output chunk (stdout and stderr are interleaved by the shell). */
  append(data: Buffer): void {
    if (this.finished) return;
    this.totalRawBytes += data.length;
    this.writeRaw(data);
    this.appendDecodedText(this.decoder.decode(data, { stream: true }));
  }

  /** Flush the decoder and close the log file. Never rejects. */
  finish(): Promise<void> {
    if (!this.finished) {
      this.finished = true;
      this.appendDecodedText(this.decoder.decode());
    }
    return this.closeStream();
  }

  /** Why writing the full output failed, if it did. */
  fileError(): string | undefined {
    return this.writeError;
  }

  /** Whether the log file stopped growing at the 5GB cap (process keeps running). */
  fileWasCapped(): boolean {
    return this.truncatedFile;
  }

  /** Current retained tail snapshot. Safe to call while the job is running. */
  snapshot(): OutputSnapshot {
    const tailTruncation = truncateTail(this.getRetainedText(), {
      maxLines: this.maxLines,
      maxBytes: this.maxBytes,
    });
    const truncated = this.totalLines > this.maxLines || this.totalDecodedBytes > this.maxBytes;
    const truncatedBy = truncated
      ? (tailTruncation.truncatedBy ?? (this.totalDecodedBytes > this.maxBytes ? "bytes" : "lines"))
      : null;
    const truncation: TruncationResult = {
      ...tailTruncation,
      truncated,
      truncatedBy,
      totalLines: this.totalLines,
      totalBytes: this.totalDecodedBytes,
      maxLines: this.maxLines,
      maxBytes: this.maxBytes,
    };
    return {
      content: truncation.content,
      truncation,
      lastLineBytes: this.currentLineBytes,
    };
  }

  private writeRaw(data: Buffer): void {
    if (this.writeError || this.truncatedFile) return;
    const remaining = MAX_OUTPUT_FILE_BYTES - this.writtenBytes;
    if (data.length <= remaining) {
      this.stream.write(data);
      this.writtenBytes += data.length;
      return;
    }
    if (remaining > 0) {
      this.stream.write(data.subarray(0, remaining));
      this.writtenBytes += remaining;
    }
    this.truncatedFile = true;
  }

  private closeStream(): Promise<void> {
    if (!this.closing) {
      this.closing = (async () => {
        try {
          this.stream.end();
          await finished(this.stream);
        } catch (error) {
          this.writeError ??= errorMessage(error);
        }
      })();
    }
    return this.closing;
  }

  private appendDecodedText(text: string): void {
    if (text.length === 0) return;
    const bytes = byteLength(text);
    this.totalDecodedBytes += bytes;
    this.tailText += text;
    this.tailBytes += bytes;
    if (this.tailBytes > this.maxRollingBytes * 2) this.trimTail();

    let newlines = 0;
    let lastNewline = -1;
    for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) {
      newlines++;
      lastNewline = i;
    }
    if (newlines === 0) {
      this.currentLineBytes += bytes;
      this.hasOpenLine = true;
    } else {
      this.completedLines += newlines;
      const tail = text.slice(lastNewline + 1);
      this.currentLineBytes = byteLength(tail);
      this.hasOpenLine = tail.length > 0;
    }
    this.totalLines = this.completedLines + (this.hasOpenLine ? 1 : 0);
  }

  private trimTail(): void {
    const buffer = Buffer.from(this.tailText, "utf-8");
    if (buffer.length <= this.maxRollingBytes) {
      this.tailBytes = buffer.length;
      return;
    }
    let start = buffer.length - this.maxRollingBytes;
    while (start < buffer.length && (buffer[start]! & 0xc0) === 0x80) start++;
    this.tailStartsAtLineBoundary = start === 0 ? this.tailStartsAtLineBoundary : buffer[start - 1] === 0x0a;
    this.tailText = buffer.subarray(start).toString("utf-8");
    this.tailBytes = byteLength(this.tailText);
  }

  private getSnapshotText(): string {
    if (this.tailStartsAtLineBoundary) return this.tailText;
    const firstNewline = this.tailText.indexOf("\n");
    return firstNewline === -1 ? this.tailText : this.tailText.slice(firstNewline + 1);
  }

  private getRetainedText(): string {
    const clipped = this.getSnapshotText();
    return clipped.trim().length === 0 ? this.tailText : clipped;
  }
}

const RESTORED_READ_LIMIT = 5 * 1024 * 1024;
const RESTORED_TAIL_BYTES = DEFAULT_MAX_BYTES * 4;

/**
 * Read the retained tail of a task's log file. Used for tasks restored from a
 * previous session, where no in-memory capture exists.
 */
export async function readOutputFileSnapshot(outputPath: string): Promise<FileOutputSnapshot> {
  const info = await stat(outputPath);
  const totalBytes = info.size;
  if (totalBytes <= RESTORED_READ_LIMIT) {
    const text = await readFile(outputPath, "utf-8");
    const truncation = truncateTail(text, { maxLines: DEFAULT_MAX_LINES, maxBytes: DEFAULT_MAX_BYTES });
    return {
      content: truncation.content,
      truncated: truncation.truncated,
      totalBytes,
    };
  }

  // Large file: read only the tail so restoring a task never loads gigabytes.
  const file = await open(outputPath, "r");
  try {
    const length = Math.min(RESTORED_TAIL_BYTES, totalBytes);
    const buffer = Buffer.alloc(length);
    await file.read(buffer, 0, length, totalBytes - length);
    let start = 0;
    while (start < buffer.length && (buffer[start]! & 0xc0) === 0x80) start++;
    const text = new TextDecoder().decode(buffer.subarray(start));
    const truncation = truncateTail(text, { maxLines: DEFAULT_MAX_LINES, maxBytes: DEFAULT_MAX_BYTES });
    return {
      content: truncation.content,
      truncated: true,
      totalBytes,
    };
  } finally {
    await file.close();
  }
}

/**
 * Read the full log up to `maxBytes` for structured output. When larger, read
 * the head and tail halves separated by an omitted-bytes marker (same shape
 * as pi's built-in structured bash output).
 */
export async function readOutputFileFull(
  outputPath: string,
  maxBytes: number,
): Promise<{ content: string; truncated: boolean }> {
  const file = await open(outputPath, "r");
  try {
    const size = (await file.stat()).size;
    if (size <= maxBytes) {
      return { content: new TextDecoder().decode(await file.readFile()), truncated: false };
    }
    const headBytes = Math.floor(maxBytes / 2);
    const tailBytes = maxBytes - headBytes;
    const head = Buffer.alloc(headBytes);
    const tail = Buffer.alloc(tailBytes);
    await file.read(head, 0, headBytes, 0);
    await file.read(tail, 0, tailBytes, size - tailBytes);
    const headText = new TextDecoder().decode(head, { stream: true });
    let tailStart = 0;
    while (tailStart < tail.length && (tail[tailStart]! & 0xc0) === 0x80) tailStart++;
    const tailText = new TextDecoder().decode(tail.subarray(tailStart));
    const omitted = size - headBytes - tailBytes;
    return {
      content: `${headText}\n\n[... ${omitted} bytes omitted ...]\n\n${tailText}`,
      truncated: true,
    };
  } finally {
    await file.close();
  }
}
