/**
 * Read-only classification for shell commands, adapted from Claude Code's
 * `BashTool/readOnlyValidation.ts` + `utils/shell/readOnlyCommandValidation.ts`
 * and the read-only regex allowlist.
 *
 * The classifier is deliberately fail-closed: a command is read-only only when
 * every segment is a known read-only command, no output redirect writes a file
 * (except `/dev/null`), and no shell expansion/glob/substitution is present.
 * Anything else returns `readOnly: false` with a short reason used by the
 * permission guard when blocking or prompting.
 */

import {
  baseName,
  parseShellCommand,
  type ParsedShellCommand,
  type ShellSegment,
  type ShellWord,
} from "./shell.ts";

export interface ReadOnlyCheck {
  readOnly: boolean;
  reason?: string;
}

function fail(reason: string): ReadOnlyCheck {
  return { readOnly: false, reason };
}

const ALLOW: ReadOnlyCheck = { readOnly: true };

function allow(): ReadOnlyCheck {
  return ALLOW;
}

/** Wrapper commands stripped before classifying the inner command. */
const WRAPPERS = new Set(["command", "builtin", "nohup", "time"]);

function isAssignment(word: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*=/.test(word);
}

/** Strip wrappers and leading assignments; returns a reason string when unsafe. */
function unwrapSegment(segment: ShellSegment): ShellWord[] | string {
  const words = segment.words;
  let index = 0;
  for (;;) {
    const word = words[index];
    if (!word) return "missing command";
    if (isAssignment(word.value)) return "environment assignments are not read-only";
    const base = baseName(word.value);
    if (!WRAPPERS.has(base)) break;
    index++;
    for (; index < words.length; index++) {
      const arg = words[index]!.value;
      if (!arg.startsWith("-")) break;
      if (base === "time" && (arg === "-o" || arg.startsWith("--output"))) {
        return "time -o writes a file";
      }
      if (base === "time" && (arg === "-f" || arg === "--format")) index++;
    }
  }
  if (index >= words.length) return `missing command after ${baseName(words[0]?.value ?? "")}`;
  return words.slice(index);
}

/** Reject expansion/glob syntax anywhere in the segment's words. */
function validateWords(words: ShellWord[]): string | undefined {
  for (const word of words) {
    const value = word.value;
    if (word.expandable) return `contains shell expansion: ${value}`;
    if (word.glob) return `contains unquoted glob: ${value}`;
    if (value.includes("{") && (value.includes(",") || value.includes(".."))) {
      return `contains brace expansion: ${value}`;
    }
  }
  return undefined;
}

function isDevNullTarget(value: string): boolean {
  return value === "/dev/null" || value.toLowerCase() === "nul";
}

interface CommandSpec {
  /** Return a reason when the arguments make this command unsafe. */
  deny?: (args: string[]) => string | undefined;
  /** Maximum number of positional (non-flag) arguments. */
  maxPositional?: number;
}

function denyMatching(args: string[], pattern: RegExp, reason: string): string | undefined {
  return args.some((arg) => pattern.test(arg)) ? reason : undefined;
}

const SIMPLE_READ_ONLY: Record<string, CommandSpec> = {
  // File content and metadata viewers.
  cat: {},
  head: {},
  tail: {},
  wc: {},
  stat: {},
  file: {},
  strings: {},
  hexdump: {},
  od: {},
  nl: {},
  tac: {},
  rev: {},
  fold: {},
  expand: {},
  unexpand: {},
  fmt: {},
  readlink: {},
  realpath: {},
  basename: {},
  dirname: {},
  ls: {},
  tree: {
    deny: (args) => denyMatching(args, /^(?:-[A-Za-z]*o|--output(?:=|$))/, "tree --output writes a file"),
  },

  // Text processing (read-only variants only).
  cut: {},
  paste: {},
  tr: {},
  column: {},
  comm: {},
  cmp: {},
  numfmt: {},
  diff: {
    deny: (args) => denyMatching(args, /^(?:-[A-Za-z]*o|--output(?:=|$))/, "diff --output writes a file"),
  },
  sort: {
    deny: (args) =>
      denyMatching(
        args,
        /^(?:-[A-Za-z]*o|--output(?:=|$)|--compress-program(?:=|$)|--files0-from(?:=|$))/,
        "sort flags can write files or execute commands",
      ),
  },
  uniq: { maxPositional: 1 },

  // Search tools (exec/delete/output flags denied).
  grep: {},
  egrep: {},
  fgrep: {},
  rg: {
    deny: (args) =>
      denyMatching(
        args,
        /^(?:--pre(?:-glob)?(?:=|$)|-[A-Za-z]*z|--search-zip(?:=|$))/,
        "rg flags can execute external commands",
      ),
  },
  ag: {},
  ack: {},
  find: {
    deny: (args) =>
      denyMatching(
        args,
        /^-(?:exec|execdir|ok|okdir|delete|fprint|fprint0|fls|fprintf)$/,
        "find flags can execute commands or write files",
      ),
  },
  fd: {
    deny: (args) =>
      denyMatching(
        args,
        /^(?:-x|-X|--exec(?:-batch)?(?:=|$)|-l|--list-details(?:=|$))/,
        "fd flags can execute commands",
      ),
  },
  jq: {
    deny: (args) => {
      const flagReason = denyMatching(
        args,
        /^(?:-f|--from-file|--rawfile|--slurpfile|--run-tests|-L|--library-path)(?:=|$)/,
        "jq flags can read files into variables or execute code",
      );
      if (flagReason) return flagReason;
      if (args.some((arg) => /\$ENV\b/.test(arg) || /\benv\b/.test(arg))) {
        return "jq expressions can access environment variables";
      }
      return undefined;
    },
  },

  // Shell and system information.
  echo: {},
  printf: {},
  pwd: {},
  whoami: {},
  id: {},
  uname: {},
  free: {},
  df: {},
  du: {},
  locale: {},
  groups: {},
  nproc: {},
  uptime: {},
  cal: {},
  arch: {},
  sleep: {},
  which: {},
  type: {},
  expr: {},
  test: {},
  "[": {},
  getconf: {},
  seq: {},
  tsort: {},
  pr: {},
  true: {},
  false: {},
  date: {
    deny: (args) =>
      denyMatching(args, /^(?:-[A-Za-z]*s|--set(?:=|$))/, "date --set modifies the system clock"),
  },
};

/** Known commands that modify files/state or execute code (for clearer reasons). */
const MUTATING_COMMANDS = new Set([
  "rm",
  "rmdir",
  "mv",
  "cp",
  "ln",
  "mkdir",
  "touch",
  "chmod",
  "chown",
  "chgrp",
  "truncate",
  "tee",
  "sed",
  "awk",
  "gawk",
  "dd",
  "tar",
  "unzip",
  "curl",
  "wget",
  "npm",
  "npx",
  "yarn",
  "pnpm",
  "bun",
  "pip",
  "pip3",
  "cargo",
  "go",
  "make",
  "cmake",
  "kill",
  "pkill",
  "apt",
  "apt-get",
  "brew",
  "systemctl",
]);

const GIT_READ_ONLY_SUBCOMMANDS = new Set([
  "status",
  "diff",
  "log",
  "show",
  "shortlog",
  "reflog",
  "blame",
  "grep",
  "ls-files",
  "ls-tree",
  "cat-file",
  "rev-parse",
  "rev-list",
  "describe",
  "merge-base",
  "show-ref",
  "for-each-ref",
  "name-rev",
  "count-objects",
  "check-ignore",
  "check-attr",
  "check-mailmap",
  "diff-tree",
  "diff-index",
  "diff-files",
  "whatchanged",
  "range-diff",
  "cherry",
  "version",
  "help",
  "verify-commit",
  "verify-tag",
  "fsck",
  "merge-tree",
]);

const GIT_GLOBAL_SAFE_FLAGS = new Set([
  "--no-pager",
  "-P",
  "--literal-pathspecs",
  "--no-optional-locks",
  "--version",
  "--help",
  "-h",
]);

const GIT_DENY_OPTIONS = /^--(?:exec-path|config-env|output|ext-diff|textconv|filters|open-files-in-pager|lost-found)(?:=|$)/;

function positionalArgs(args: string[]): string[] {
  return args.filter((arg) => !arg.startsWith("-") || arg === "-");
}

function checkGitReadOnly(args: string[]): ReadOnlyCheck {
  let index = 0;
  let helpOrVersion = false;
  while (index < args.length) {
    const arg = args[index]!;
    if (arg === "-C") {
      if (index + 1 >= args.length) return fail("git -C requires a directory");
      index += 2;
      continue;
    }
    if (GIT_GLOBAL_SAFE_FLAGS.has(arg)) {
      if (arg === "--version" || arg === "--help" || arg === "-h") helpOrVersion = true;
      index++;
      continue;
    }
    if (arg.startsWith("-")) return fail(`git global option is not read-only: ${arg}`);
    break;
  }
  if (index >= args.length) {
    return helpOrVersion ? allow() : fail("git requires a subcommand");
  }

  const sub = args[index]!;
  const rest = args.slice(index + 1);
  const denyOption = rest.find((arg) => GIT_DENY_OPTIONS.test(arg));
  if (denyOption) return fail(`git option can write files or execute commands: ${denyOption}`);

  switch (sub) {
    case "stash": {
      const action = rest.find((arg) => !arg.startsWith("-"));
      if (action === "list" || action === "show") return allow();
      return fail(`git stash ${action ?? ""} is not read-only`.replace(/\s+$/, ""));
    }
    case "worktree": {
      const action = rest.find((arg) => !arg.startsWith("-"));
      if (action === "list") return allow();
      return fail(`git worktree ${action ?? ""} is not read-only`.replace(/\s+$/, ""));
    }
    case "submodule": {
      const action = rest.find((arg) => !arg.startsWith("-"));
      if (action === "status" || action === "summary") return allow();
      return fail(`git submodule ${action ?? ""} is not read-only`.replace(/\s+$/, ""));
    }
    case "remote": {
      const action = rest.find((arg) => !arg.startsWith("-"));
      if (!action || action === "show" || action === "get-url") return allow();
      return fail(`git remote ${action} is not read-only`);
    }
    case "config": {
      const readFlags = new Set([
        "--get",
        "--get-all",
        "--get-regexp",
        "--get-urlmatch",
        "--list",
        "-l",
      ]);
      if (rest.some((arg) => /^--(?:unset|unset-all|add|replace-all|rename-section|remove-section|edit)(?:=|$)/.test(arg))) {
        return fail("git config write option is not read-only");
      }
      if (!rest.some((arg) => readFlags.has(arg) || arg.startsWith("--get="))) {
        return fail("git config writes settings unless --get/--list is used");
      }
      return allow();
    }
    case "branch": {
      const writeOption = rest.find((arg) =>
        /^(?:-[dDmMcCuf]|--delete|--move|--copy|--edit-description|--set-upstream-to|--unset-upstream|--track|--no-track|--create-reflog|--force)(?:=|$)/.test(
          arg,
        ),
      );
      if (writeOption) return fail(`git branch write option is not read-only: ${writeOption}`);
      const listingFlags = rest.some(
        (arg) =>
          /^(?:-l|--list|-a|-r|-v|-vv|--all|--remotes|--show-current|--contains|--no-contains|--merged|--no-merged|--points-at|--sort|--format|--column)(?:=|$)/.test(
            arg,
          ),
      );
      if (positionalArgs(rest).length > 0 && !listingFlags) {
        return fail("git branch creates branches unless a listing option is used");
      }
      return allow();
    }
    case "tag": {
      const writeOption = rest.find((arg) =>
        /^(?:-[dasuFfm]|--delete|--annotate|--sign|--local-user|--message|--file|--force)(?:=|$)/.test(arg),
      );
      if (writeOption) return fail(`git tag write option is not read-only: ${writeOption}`);
      const listing = rest.some((arg) => arg === "-l" || arg === "--list");
      if (positionalArgs(rest).length > 0 && !listing) {
        return fail("git tag creates tags unless --list is used");
      }
      return allow();
    }
    case "reflog": {
      const action = rest.find((arg) => !arg.startsWith("-"));
      if (action === "expire" || action === "delete" || action === "drop") {
        return fail(`git reflog ${action} is not read-only`);
      }
      return allow();
    }
    case "grep": {
      if (rest.some((arg) => /^-O/.test(arg) || /^--open-files-in-pager(?:=|$)/.test(arg))) {
        return fail("git grep --open-files-in-pager executes a program");
      }
      return allow();
    }
    default:
      break;
  }

  if (!GIT_READ_ONLY_SUBCOMMANDS.has(sub)) {
    return fail(`git ${sub} is not read-only`);
  }
  return allow();
}

const GH_READ_ONLY_SUBCOMMANDS = new Set([
  "pr view",
  "pr list",
  "pr diff",
  "pr checks",
  "pr status",
  "issue view",
  "issue list",
  "issue status",
  "repo view",
  "run view",
  "run list",
  "auth status",
  "release view",
  "release list",
  "workflow view",
  "workflow list",
  "label list",
  "search repos",
  "search issues",
  "search prs",
  "search commits",
  "search code",
]);

function checkGhReadOnly(args: string[]): ReadOnlyCheck {
  const first = args[0];
  if (!first) return fail("gh requires a subcommand");
  const second = args[1] && !args[1].startsWith("-") ? args[1] : undefined;
  const key = second ? `${first} ${second}` : first;
  if (!GH_READ_ONLY_SUBCOMMANDS.has(key)) {
    return fail(`gh ${key} is not read-only`);
  }
  if (args.some((arg) => arg === "-X" || arg === "--method" || arg.startsWith("--method=") || arg === "--input")) {
    return fail("gh flags can modify remote state");
  }
  return allow();
}

function checkVersionOnly(base: string, args: string[]): ReadOnlyCheck | undefined {
  if (base === "node" && args.length === 1 && (args[0] === "-v" || args[0] === "--version")) {
    return allow();
  }
  if ((base === "python" || base === "python3") && args.length === 1 && args[0] === "--version") {
    return allow();
  }
  return undefined;
}

/**
 * Classify one segment as read-only. Compound-command rules such as `cd`
 * combined with `git` are enforced in {@link checkReadOnlyParsed}.
 */
export function checkSegmentReadOnly(segment: ShellSegment): ReadOnlyCheck {
  for (const redirect of segment.redirects) {
    if (redirect.fdDup) continue;
    const target = redirect.target;
    if (target.expandable || target.glob) {
      return fail("redirection target contains shell expansion");
    }
    if (!isDevNullTarget(target.value)) {
      return fail(`output redirection writes to ${target.value}`);
    }
  }

  if (segment.words.length === 0) return allow();

  const unwrapped = unwrapSegment(segment);
  if (typeof unwrapped === "string") return fail(unwrapped);
  const words = unwrapped;
  const wordProblem = validateWords(words);
  if (wordProblem) return fail(wordProblem);

  const base = baseName(words[0]!.value);
  const args = words.slice(1).map((word) => word.value);

  if (base === "cd") {
    if (args.length > 1) return fail("cd with multiple arguments");
    return allow();
  }
  if (base === "git") return checkGitReadOnly(args);
  if (base === "gh") return checkGhReadOnly(args);
  if (base === "docker") {
    const sub = args[0];
    if (sub === "ps" || sub === "images") return allow();
    return fail("docker command is not read-only");
  }
  const versionCheck = checkVersionOnly(base, args);
  if (versionCheck) return versionCheck;

  const spec = SIMPLE_READ_ONLY[base];
  if (!spec) {
    if (MUTATING_COMMANDS.has(base)) return fail(`${base} can modify files or execute commands`);
    return fail(`unknown command "${base}" is not read-only`);
  }
  if (spec.maxPositional !== undefined && positionalArgs(args).length > spec.maxPositional) {
    return fail(`${base} writes an output file with extra positional arguments`);
  }
  const denied = spec.deny?.(args);
  if (denied) return fail(denied);
  return allow();
}

/** Extract the base command of a segment, skipping wrappers/assignments. */
export function segmentBaseCommand(segment: ShellSegment): string {
  for (const word of segment.words) {
    if (isAssignment(word.value)) continue;
    const base = baseName(word.value);
    if (WRAPPERS.has(base)) continue;
    return base;
  }
  return "";
}

/** Classify a whole (possibly compound) command as read-only. */
export function checkReadOnlyParsed(parsed: ParsedShellCommand): ReadOnlyCheck {
  if (parsed.error) return fail(`cannot parse command: ${parsed.error}`);
  if (parsed.hasSubstitution) return fail("contains command substitution");
  if (parsed.hasComplexSyntax) return fail("contains subshell, group or heredoc syntax");
  if (parsed.segments.length === 0) return fail("empty command");

  const bases = parsed.segments.map(segmentBaseCommand);
  if (bases.includes("cd") && bases.includes("git")) {
    return fail("cd combined with git requires confirmation");
  }

  for (const segment of parsed.segments) {
    const result = checkSegmentReadOnly(segment);
    if (!result.readOnly) return result;
  }
  return allow();
}

/** Convenience wrapper: parse and classify a command string. */
export function checkReadOnlyCommand(command: string): ReadOnlyCheck {
  if (!command.trim()) return fail("empty command");
  return checkReadOnlyParsed(parseShellCommand(command));
}
