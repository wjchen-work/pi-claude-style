/**
 * Destructive-command and write-path analysis for the permission guard,
 * adapted from Claude Code's `BashTool/destructiveCommandWarning.ts`,
 * `utils/permissions/pathValidation.ts` (`isDangerousRemovalPath`),
 * `utils/shell/readOnlyCommandValidation.ts` (`containsVulnerableUncPath`) and
 * the dangerous-pattern checks from `bashSecurity.ts`.
 *
 * Warnings are informational: the guard shows them in the confirmation dialog
 * and requires confirmation for them even in `accept-edits` mode. Only
 * `read-only` mode blocks unconditionally.
 */

import { homedir } from "node:os";
import { isAbsolute, relative, resolve } from "node:path";
import { baseName, type ParsedShellCommand } from "./shell.ts";

interface DangerPattern {
  pattern: RegExp;
  warning: string;
}

/** Ported from Claude Code's `DESTRUCTIVE_PATTERNS` (same wording). */
const DESTRUCTIVE_PATTERNS: DangerPattern[] = [
  // Git — data loss / hard to reverse
  { pattern: /\bgit\s+reset\s+--hard\b/, warning: "Note: may discard uncommitted changes" },
  {
    pattern: /\bgit\s+push\b[^;&|\n]*[ \t](--force|--force-with-lease|-f)\b/,
    warning: "Note: may overwrite remote history",
  },
  {
    pattern: /\bgit\s+clean\b(?![^;&|\n]*(?:-[a-zA-Z]*n|--dry-run))[^;&|\n]*-[a-zA-Z]*f/,
    warning: "Note: may permanently delete untracked files",
  },
  {
    pattern: /\bgit\s+checkout\s+(--\s+)?\.[ \t]*($|[;&|\n])/,
    warning: "Note: may discard all working tree changes",
  },
  {
    pattern: /\bgit\s+restore\s+(--\s+)?\.[ \t]*($|[;&|\n])/,
    warning: "Note: may discard all working tree changes",
  },
  { pattern: /\bgit\s+stash[ \t]+(drop|clear)\b/, warning: "Note: may permanently remove stashed changes" },
  {
    pattern: /\bgit\s+branch\s+(-D[ \t]|--delete\s+--force|--force\s+--delete)\b/,
    warning: "Note: may force-delete a branch",
  },

  // Git — safety bypass
  {
    pattern: /\bgit\s+(commit|push|merge)\b[^;&|\n]*--no-verify\b/,
    warning: "Note: may skip safety hooks",
  },
  { pattern: /\bgit\s+commit\b[^;&|\n]*--amend\b/, warning: "Note: may rewrite the last commit" },

  // File deletion
  {
    pattern:
      /(^|[;&|\n]\s*)rm\s+-[a-zA-Z]*[rR][a-zA-Z]*f|(^|[;&|\n]\s*)rm\s+-[a-zA-Z]*f[a-zA-Z]*[rR]/,
    warning: "Note: may recursively force-remove files",
  },
  { pattern: /(^|[;&|\n]\s*)rm\s+-[a-zA-Z]*[rR]/, warning: "Note: may recursively remove files" },
  { pattern: /(^|[;&|\n]\s*)rm\s+-[a-zA-Z]*f/, warning: "Note: may force-remove files" },

  // Database
  {
    pattern: /\b(DROP|TRUNCATE)\s+(TABLE|DATABASE|SCHEMA)\b/i,
    warning: "Note: may drop or truncate database objects",
  },
  {
    pattern: /\bDELETE\s+FROM\s+\w+[ \t]*(;|"|'|\n|$)/i,
    warning: "Note: may delete all rows from a database table",
  },

  // Infrastructure
  { pattern: /\bkubectl\s+delete\b/, warning: "Note: may delete Kubernetes resources" },
  { pattern: /\bterraform\s+destroy\b/, warning: "Note: may destroy Terraform infrastructure" },
];

/** Additional high-risk patterns from Claude Code's bash security checks. */
const EXTRA_DANGER_PATTERNS: DangerPattern[] = [
  { pattern: /\b(?:sudo|doas)\b/, warning: "Note: runs with elevated privileges" },
  { pattern: /\bmkfs(?:\.[a-z0-9]+)?\b/i, warning: "Note: may format a filesystem" },
  { pattern: /\bdd\b[^;&|\n]*\bof=\/dev\//, warning: "Note: may overwrite a disk device" },
  {
    pattern: /\b(?:curl|wget)\b[^|;&\n]*\|\s*(?:sudo\s+)?(?:env\s+\S+\s+)?(?:ba|z|da|k)?sh\b/,
    warning: "Note: pipes downloaded content into a shell",
  },
  { pattern: /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/, warning: "Note: fork bomb pattern detected" },
  {
    pattern: /\bchmod\b[^;&|\n]*\b(?:777|a\+rwx)\b/,
    warning: "Note: makes files world-writable/world-executable",
  },
];

/** Check a raw command string for destructive patterns. */
export function collectPatternWarnings(command: string): string[] {
  const warnings: string[] = [];
  // Like Claude Code's getDestructiveCommandWarning, report only the first
  // matching destructive family (e.g. `rm -rf` matches three rm patterns).
  for (const { pattern, warning } of DESTRUCTIVE_PATTERNS) {
    if (pattern.test(command)) {
      warnings.push(warning);
      break;
    }
  }
  for (const { pattern, warning } of EXTRA_DANGER_PATTERNS) {
    if (pattern.test(command) && !warnings.includes(warning)) warnings.push(warning);
  }
  return warnings;
}

const WINDOWS_DRIVE_ROOT_REGEX = /^[A-Za-z]:\/?$/;
const WINDOWS_DRIVE_CHILD_REGEX = /^[A-Za-z]:\/[^/]+$/;

/**
 * Whether a resolved path is dangerous for removal (rm/rmdir): wildcard,
 * filesystem root, home directory, direct children of root, or Windows drive
 * root/direct children. Ported from Claude Code's `isDangerousRemovalPath`.
 */
export function isDangerousRemovalPath(resolvedPath: string): boolean {
  const forwardSlashed = resolvedPath.replace(/[\\/]+/g, "/");

  if (forwardSlashed === "*" || forwardSlashed.endsWith("/*")) return true;

  const normalizedPath = forwardSlashed === "/" ? forwardSlashed : forwardSlashed.replace(/\/$/, "");
  if (normalizedPath === "/") return true;
  if (WINDOWS_DRIVE_ROOT_REGEX.test(normalizedPath)) return true;

  const normalizedHome = homedir().replace(/[\\/]+/g, "/").replace(/\/$/, "");
  if (normalizedPath === normalizedHome) return true;

  // Direct children of root: /usr, /tmp, /etc (but not /usr/local).
  const parentDir = normalizedPath.slice(0, normalizedPath.lastIndexOf("/")) || "/";
  if (parentDir === "/") return true;
  if (WINDOWS_DRIVE_CHILD_REGEX.test(normalizedPath)) return true;

  return false;
}

/**
 * Detect Windows UNC paths that can trigger SMB/WebDAV network requests and
 * leak NTLM/Kerberos credentials. Ported from Claude Code's
 * `containsVulnerableUncPath`; only active on Windows like the original.
 */
export function containsVulnerableUncPath(command: string): boolean {
  if (process.platform !== "win32") return false;
  if (/\\\\[^\s\\/]+(?:@(?:\d+|ssl))?(?:[\\/]|$|\s)/i.test(command)) return true;
  if (/(?<!:)\/\/[^\s\\/]+(?:@(?:\d+|ssl))?(?:[\\/]|$|\s)/i.test(command)) return true;
  if (/\/\\{2,}[^\s\\/]/.test(command)) return true;
  if (/\\{2,}\/[^\s\\/]/.test(command)) return true;
  if (/@SSL@\d+/i.test(command) || /@\d+@SSL/i.test(command)) return true;
  if (/DavWWWRoot/i.test(command)) return true;
  if (/^\\\\(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})[\\/]/.test(command)) return true;
  if (/^\/\/(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})[\\/]/.test(command)) return true;
  if (/^\\\\(\[[\da-fA-F:]+\])[\\/]/.test(command)) return true;
  if (/^\/\/(\[[\da-fA-F:]+\])[\\/]/.test(command)) return true;
  return false;
}

function expandTilde(path: string): string {
  if (path === "~") return homedir();
  if (path.startsWith("~/") || path.startsWith("~\\")) {
    return resolve(homedir(), path.slice(2));
  }
  return path;
}

const SENSITIVE_PATH_SEGMENTS = new Set([".ssh", ".gnupg", ".aws", ".kube"]);

function normalizedSegments(path: string): string[] {
  return path.replace(/[\\/]+/g, "/").split("/").filter(Boolean);
}

interface WriteTarget {
  raw: string;
  base: string;
  removal: boolean;
}

function splitArgs(args: string[]): { flags: string[]; positional: string[] } {
  const flags: string[] = [];
  const positional: string[] = [];
  let endOfOptions = false;
  for (const arg of args) {
    if (!endOfOptions && arg === "--") {
      endOfOptions = true;
      continue;
    }
    if (!endOfOptions && arg.startsWith("-") && arg !== "-") {
      flags.push(arg);
      continue;
    }
    positional.push(arg);
  }
  return { flags, positional };
}

const PATH_WRITE_COMMANDS = new Set([
  "rm",
  "rmdir",
  "mv",
  "cp",
  "ln",
  "mkdir",
  "touch",
  "chmod",
  "chown",
  "truncate",
  "tee",
]);

function hasInPlaceFlag(args: string[]): boolean {
  return args.some(
    (arg) =>
      arg === "--in-place" ||
      arg.startsWith("--in-place=") ||
      /^-[A-Za-z]*i/.test(arg),
  );
}

function extractWriteTargets(parsed: ParsedShellCommand): WriteTarget[] {
  const targets: WriteTarget[] = [];
  const wrappers = new Set(["command", "builtin", "nohup", "time"]);

  for (const segment of parsed.segments) {
    for (const redirect of segment.redirects) {
      if (redirect.fdDup) continue;
      const value = redirect.target.value;
      if (!value || redirect.target.expandable) continue;
      if (value === "/dev/null" || value.toLowerCase() === "nul") continue;
      targets.push({ raw: value, base: "redirect", removal: false });
    }

    // Locate the command word, skipping assignments and simple wrappers.
    let index = 0;
    const words = segment.words;
    while (index < words.length) {
      const value = words[index]!.value;
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(value)) {
        index++;
        continue;
      }
      if (wrappers.has(baseName(value))) {
        index++;
        while (index < words.length && words[index]!.value.startsWith("-")) index++;
        continue;
      }
      break;
    }
    if (index >= words.length) continue;

    const base = baseName(words[index]!.value);
    const args = words.slice(index + 1).map((word) => word.value);

    if (base === "rm" || base === "rmdir") {
      const { positional } = splitArgs(args);
      for (const path of positional) targets.push({ raw: path, base, removal: true });
      continue;
    }

    if (PATH_WRITE_COMMANDS.has(base)) {
      const { positional } = splitArgs(args);
      for (const path of positional) targets.push({ raw: path, base, removal: false });
      continue;
    }

    if (base === "dd") {
      for (const arg of args) {
        if (arg.startsWith("of=")) {
          targets.push({ raw: arg.slice(3), base, removal: false });
        }
      }
      continue;
    }

    if (base === "sed") {
      const { flags, positional } = splitArgs(args);
      if (!hasInPlaceFlag(flags)) continue;
      const hasExpressionFlag = flags.some((flag) => flag === "-e" || /^-e/.test(flag) || flag === "--expression");
      const files = hasExpressionFlag ? positional : positional.slice(1);
      for (const path of files) targets.push({ raw: path, base, removal: false });
      continue;
    }

    if (base === "curl") {
      for (let i = 0; i < args.length; i++) {
        const arg = args[i]!;
        if (arg === "-o" || arg === "--output") {
          if (args[i + 1]) targets.push({ raw: args[i + 1]!, base, removal: false });
        } else if (arg.startsWith("--output=")) {
          targets.push({ raw: arg.slice("--output=".length), base, removal: false });
        }
      }
      continue;
    }

    if (base === "wget") {
      for (let i = 0; i < args.length; i++) {
        const arg = args[i]!;
        if (arg === "-O" || arg === "--output-document") {
          const value = args[i + 1];
          if (value && value !== "-") targets.push({ raw: value, base, removal: false });
        } else if (arg.startsWith("--output-document=")) {
          const value = arg.slice("--output-document=".length);
          if (value !== "-") targets.push({ raw: value, base, removal: false });
        }
      }
      continue;
    }
  }

  return targets;
}

const MAX_PATH_WARNINGS = 4;

/** Collect destructive, path and UNC warnings for a parsed command. */
export function collectShellWarnings(
  command: string,
  parsed: ParsedShellCommand,
  cwd: string,
): string[] {
  const warnings = collectPatternWarnings(command);
  const pathWarnings: string[] = [];

  const addPathWarning = (warning: string): void => {
    if (pathWarnings.length >= MAX_PATH_WARNINGS) return;
    if (!warnings.includes(warning) && !pathWarnings.includes(warning)) {
      pathWarnings.push(warning);
    }
  };

  for (const target of extractWriteTargets(parsed)) {
    const raw = target.raw.trim();
    if (!raw || raw.includes("$")) continue;
    const expanded = expandTilde(raw);
    const absolute = isAbsolute(expanded) ? resolve(expanded) : resolve(cwd, expanded);
    const rel = relative(cwd, absolute);
    const outsideCwd = rel.startsWith("..") || isAbsolute(rel);
    const segments = normalizedSegments(absolute);

    if (target.removal && isDangerousRemovalPath(absolute)) {
      addPathWarning(`Dangerous ${target.base} operation on critical path: ${absolute}`);
      continue;
    }
    if (segments.includes(".git")) {
      addPathWarning(`Modifies a git internal path: ${absolute}`);
    }
    if (segments.some((part) => SENSITIVE_PATH_SEGMENTS.has(part))) {
      addPathWarning(`Modifies a sensitive credentials path: ${absolute}`);
    }
    if (outsideCwd) {
      addPathWarning(`Modifies a path outside the working directory: ${absolute}`);
    }
  }

  warnings.push(...pathWarnings);

  if (containsVulnerableUncPath(command)) {
    warnings.push("Note: UNC network path may leak credentials or trigger network requests");
  }
  return warnings;
}
