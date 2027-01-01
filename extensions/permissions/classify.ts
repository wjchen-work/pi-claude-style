/**
 * Combined shell classification used by the permission guard: read-only
 * status, destructive/path warnings, and whether the command only uses
 * Claude Code's `acceptEdits` filesystem commands (`mkdir`, `touch`, `rm`,
 * `rmdir`, `mv`, `cp`, `sed`).
 */

import {
  collectShellWarnings,
} from "./danger.ts";
import {
  checkReadOnlyParsed,
  checkSegmentReadOnly,
  segmentBaseCommand,
} from "./readonly.ts";
import { parseShellCommand, type ParsedShellCommand } from "./shell.ts";

export interface ShellClassification {
  readOnly: boolean;
  readOnlyReason?: string;
  /** Informational warnings shown in the confirmation dialog. */
  warnings: string[];
  /** True when every non-read-only segment is an allowlisted filesystem edit. */
  filesystemEditOnly: boolean;
}

/** Claude Code's acceptEdits filesystem command allowlist. */
const FILESYSTEM_EDIT_COMMANDS = new Set(["mkdir", "touch", "rm", "rmdir", "mv", "cp", "sed"]);

function isSafeInPlaceSed(args: string[]): boolean {
  const hasInPlace = args.some(
    (arg) => arg === "--in-place" || arg.startsWith("--in-place=") || /^-[A-Za-z]*i/.test(arg),
  );
  if (!hasInPlace) return false;
  // GNU sed can execute shell commands via the `e` command or the `s///e`
  // flag even with -i; require confirm for those scripts.
  for (const arg of args) {
    if (/(?:^|[;\n])\s*[ewW]\b/.test(arg)) return false;
    if (/\/[a-zA-Z]*[eE][a-zA-Z]*\s*$/.test(arg)) return false;
  }
  return true;
}

function segmentIsFilesystemEdit(
  segment: ParsedShellCommand["segments"][number],
): boolean {
  if (segment.words.length === 0) {
    // Redirect-only segment: a pure file write (not outside-cwd warnings aside).
    return segment.redirects.every((redirect) => !redirect.fdDup);
  }
  const base = segmentBaseCommand(segment);
  if (!FILESYSTEM_EDIT_COMMANDS.has(base)) return false;
  if (base === "sed") {
    const args = segment.words.slice(1).map((word) => word.value);
    return isSafeInPlaceSed(args);
  }
  return true;
}

/** Classify a shell command for the permission guard. */
export function classifyShellCommand(command: string, cwd: string): ShellClassification {
  const parsed = parseShellCommand(command);
  const readOnlyCheck = checkReadOnlyParsed(parsed);
  const warnings = collectShellWarnings(command, parsed, cwd);
  const readOnly = readOnlyCheck.readOnly;

  let filesystemEditOnly = false;
  if (!readOnly && !parsed.error && !parsed.hasSubstitution && !parsed.hasComplexSyntax) {
    const bases = parsed.segments.map(segmentBaseCommand);
    const hasCdGit = bases.includes("cd") && bases.includes("git");
    filesystemEditOnly =
      !hasCdGit &&
      parsed.segments.every((segment) => {
        if (checkSegmentReadOnly(segment).readOnly) return true;
        return segmentIsFilesystemEdit(segment);
      });
  }

  return {
    readOnly,
    ...(readOnlyCheck.reason ? { readOnlyReason: readOnlyCheck.reason } : {}),
    warnings,
    filesystemEditOnly,
  };
}
