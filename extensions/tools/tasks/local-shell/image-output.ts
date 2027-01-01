/**
 * Image output detection for the bash tool.
 *
 * Claude Code's `isImageOutput` / `parseDataUri`: when a command prints a
 * `data:image/...;base64,...` URI (screenshots, plotting tools), the result is
 * returned as an image content block instead of dumping base64 text at the
 * model. pi resizes image blocks as they enter history (`normalizeToolResultImages`).
 */

import { readFile, stat } from "node:fs/promises";
import type { OutputSnapshot } from "../output.ts";

/** Same cap as Claude Code: larger data URIs are well beyond API image limits. */
const MAX_IMAGE_FILE_SIZE = 20 * 1024 * 1024;

const DATA_URI_RE = /^data:([^;]+);base64,([A-Za-z0-9+/=\s]+)$/;

export interface ShellImageOutput {
  mimeType: string;
  data: string;
}

/** Parse a trimmed text output as an image data URI. */
export function parseImageOutput(text: string): ShellImageOutput | null {
  const match = DATA_URI_RE.exec(text.trim());
  const mimeType = match?.[1];
  const payload = match?.[2];
  if (!mimeType || !payload || !mimeType.startsWith("image/")) return null;
  const data = payload.replace(/\s+/g, "");
  if (!data) return null;
  return { mimeType, data };
}

/**
 * Parse a command's captured output as an image. When the retained tail
 * truncated the output, re-read the full log from disk so the image is not
 * decoded from a truncated base64 payload.
 */
export async function extractImageOutput(
  outputPath: string,
  snapshot: OutputSnapshot,
): Promise<ShellImageOutput | null> {
  if (!snapshot.truncation.truncated) return parseImageOutput(snapshot.content);
  try {
    const info = await stat(outputPath);
    if (info.size > MAX_IMAGE_FILE_SIZE) return null;
    return parseImageOutput(await readFile(outputPath, "utf8"));
  } catch {
    return null;
  }
}
