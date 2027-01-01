/**
 * Shell command parsing and exit-code semantics for the bash tool.
 *
 * Ported from Claude Code's `commandSemantics.ts` and its command splitting
 * helpers: many commands use non-zero exit codes for non-error outcomes
 * (`grep`/`rg` finding no matches, `diff` reporting differences, ...).
 * These are heuristics for interpreting results and display only — never for
 * security decisions.
 */

export interface CommandExitSemantics {
  isError: boolean;
  /** Human-readable meaning for a non-error exit code (e.g. "No matches found"). */
  message?: string;
}

/** Shell operators kept as separate tokens by {@link splitCommandTokens}. */
export const COMMAND_OPERATORS: ReadonlySet<string> = new Set([
  ";",
  "|",
  "||",
  "&&",
  "&",
  ">",
  ">>",
  ">&",
]);

export function isCommandOperator(token: string): boolean {
  return COMMAND_OPERATORS.has(token);
}

/**
 * Split a command line into command segments and shell operators, ignoring
 * operators inside quotes and dropping `#` comments. A heuristic splitter for
 * interpretation and display; it is not a complete shell parser.
 */
export function splitCommandTokens(command: string): string[] {
  const tokens: string[] = [];
  let buffer = "";
  let quote: "'" | '"' | null = null;

  const pushBuffer = (): void => {
    const trimmed = buffer.trim();
    if (trimmed) tokens.push(trimmed);
    buffer = "";
  };

  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!;
    if (quote) {
      buffer += ch;
      if (ch === "\\" && quote === '"' && i + 1 < command.length) {
        buffer += command[++i]!;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      buffer += ch;
      continue;
    }
    if (ch === "\\" && i + 1 < command.length) {
      buffer += ch + command[++i]!;
      continue;
    }
    if (ch === "#" && (buffer.length === 0 || /\s$/.test(buffer))) {
      while (i + 1 < command.length && command[i + 1] !== "\n") i++;
      continue;
    }
    if (ch === "\n") {
      pushBuffer();
      continue;
    }
    if (ch === ";") {
      pushBuffer();
      tokens.push(";");
      continue;
    }
    if (ch === "|") {
      pushBuffer();
      if (command[i + 1] === "|") {
        tokens.push("||");
        i++;
      } else {
        tokens.push("|");
      }
      continue;
    }
    if (ch === "&") {
      if (command[i + 1] === "&") {
        pushBuffer();
        tokens.push("&&");
        i++;
      } else {
        pushBuffer();
        tokens.push("&");
      }
      continue;
    }
    if (ch === ">") {
      // Drop a file-descriptor prefix such as the `2` in `2>&1` before emitting.
      const fd = /(^|\s)\d+$/.exec(buffer);
      if (fd) buffer = buffer.slice(0, fd.index);
      pushBuffer();
      if (command[i + 1] === ">") {
        tokens.push(">>");
        i++;
      } else if (command[i + 1] === "&") {
        tokens.push(">&");
        i++;
      } else {
        tokens.push(">");
      }
      continue;
    }
    buffer += ch;
  }
  pushBuffer();
  return tokens;
}

/** Command segments without operators or redirect targets. */
export function splitCommandSegments(command: string): string[] {
  const tokens = splitCommandTokens(command);
  const segments: string[] = [];
  let skipRedirectTarget = false;
  for (const token of tokens) {
    if (skipRedirectTarget) {
      skipRedirectTarget = false;
      continue;
    }
    if (token === ">" || token === ">>" || token === ">&") {
      skipRedirectTarget = true;
      continue;
    }
    if (isCommandOperator(token)) continue;
    segments.push(token);
  }
  return segments;
}

/** Split a command segment into words, handling quotes and backslash escapes. */
export function splitShellWords(text: string): string[] {
  const words: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let hasWord = false;

  const pushWord = (): void => {
    if (hasWord || current.length > 0) {
      words.push(current);
      current = "";
      hasWord = false;
    }
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quote) {
      if (ch === "\\" && quote === '"' && i + 1 < text.length) {
        current += text[++i]!;
        continue;
      }
      if (ch === quote) {
        quote = null;
        continue;
      }
      current += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      hasWord = true;
      continue;
    }
    if (ch === "\\" && i + 1 < text.length) {
      current += text[++i]!;
      hasWord = true;
      continue;
    }
    if (/\s/.test(ch)) {
      pushWord();
      continue;
    }
    current += ch;
    hasWord = true;
  }
  pushWord();
  return words;
}

const ASSIGNMENT_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*=/;
const WRAPPER_COMMANDS = new Set(["env", "command", "builtin", "nohup"]);

/** Extract the base command name of a segment (skipping env assignments and wrappers). */
export function extractBaseCommand(segment: string): string {
  const words = splitShellWords(segment);
  let skippingWrapper = false;
  for (let index = 0; index < words.length; index++) {
    const word = words[index]!;
    if (ASSIGNMENT_PATTERN.test(word)) continue;
    const base = word.replace(/^.*[\\/]/, "");
    if (WRAPPER_COMMANDS.has(base) || (skippingWrapper && word.startsWith("-"))) {
      skippingWrapper = true;
      continue;
    }
    return base;
  }
  return "";
}

interface SemanticRule {
  isError: (exitCode: number) => boolean;
  message?: (exitCode: number) => string | undefined;
}

const NO_MATCH_RULE: SemanticRule = {
  isError: (code) => code >= 2,
  message: (code) => (code === 1 ? "No matches found" : undefined),
};

const COMMAND_SEMANTICS = new Map<string, SemanticRule>([
  ["grep", NO_MATCH_RULE],
  ["egrep", NO_MATCH_RULE],
  ["fgrep", NO_MATCH_RULE],
  ["rg", NO_MATCH_RULE],
  [
    "find",
    {
      isError: (code) => code >= 2,
      message: (code) => (code === 1 ? "Some directories were inaccessible" : undefined),
    },
  ],
  [
    "diff",
    {
      isError: (code) => code >= 2,
      message: (code) => (code === 1 ? "Files differ" : undefined),
    },
  ],
  [
    "test",
    {
      isError: (code) => code >= 2,
      message: (code) => (code === 1 ? "Condition is false" : undefined),
    },
  ],
  [
    "[",
    {
      isError: (code) => code >= 2,
      message: (code) => (code === 1 ? "Condition is false" : undefined),
    },
  ],
]);

/**
 * Interpret a command's exit code using command-specific semantics. The last
 * command segment determines the exit code, matching shell behavior.
 */
export function interpretCommandExit(
  command: string,
  exitCode: number,
): CommandExitSemantics {
  const segments = splitCommandSegments(command);
  const lastSegment = segments[segments.length - 1] ?? command;
  const rule = COMMAND_SEMANTICS.get(extractBaseCommand(lastSegment));
  if (rule) {
    const isError = rule.isError(exitCode);
    const message = rule.message?.(exitCode);
    return message !== undefined ? { isError, message } : { isError };
  }
  return { isError: exitCode !== 0 };
}

/**
 * Detect a standalone or leading `sleep N` (N >= 2) that should be run in the
 * background instead of blocking the foreground tool call. Fractional durations
 * (`sleep 0.5`) are legitimate pacing and stay allowed.
 */
export function detectBlockedSleepPattern(command: string): string | null {
  const segments = splitCommandSegments(command);
  if (segments.length === 0) return null;
  const first = segments[0]!.trim();
  const match = /^sleep\s+(\d+)\s*$/.exec(first);
  if (!match) return null;
  const seconds = Number.parseInt(match[1]!, 10);
  if (seconds < 2) return null;
  const rest = segments.slice(1).join(" ").trim();
  return rest ? `sleep ${seconds} followed by: ${rest}` : `standalone sleep ${seconds}`;
}
