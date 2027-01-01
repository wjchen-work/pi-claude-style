/**
 * Command classification and display helpers for the bash tool, ported from
 * Claude Code's `BashTool.tsx` (`isSearchOrReadBashCommand`,
 * `isSilentBashCommand`), `commentLabel.ts` and `sedEditParser.ts`.
 *
 * These are computed once when a command finishes and stored in tool result
 * details so renderers never re-parse historical commands (Claude Code had a
 * render-path regression from doing exactly that per frame).
 */

import { splitCommandTokens, splitShellWords } from "./command-semantics.ts";

export interface BashCommandKind {
  isSearch: boolean;
  isRead: boolean;
  isList: boolean;
}

const EMPTY_KIND: BashCommandKind = { isSearch: false, isRead: false, isList: false };

const SEARCH_COMMANDS = new Set([
  "find",
  "grep",
  "rg",
  "ag",
  "ack",
  "locate",
  "which",
  "whereis",
]);

const READ_COMMANDS = new Set([
  "cat",
  "head",
  "tail",
  "less",
  "more",
  "wc",
  "stat",
  "file",
  "strings",
  "jq",
  "awk",
  "cut",
  "sort",
  "uniq",
  "tr",
]);

const LIST_COMMANDS = new Set(["ls", "tree", "du"]);

/** Commands that are semantic-neutral anywhere in a pipeline (pure output/status). */
const NEUTRAL_COMMANDS = new Set(["echo", "printf", "true", "false", ":"]);

/** Commands that typically produce no stdout on success. */
const SILENT_COMMANDS = new Set([
  "mv",
  "cp",
  "rm",
  "mkdir",
  "rmdir",
  "chmod",
  "chown",
  "chgrp",
  "touch",
  "ln",
  "cd",
  "export",
  "unset",
  "wait",
]);

function baseCommandOf(token: string): string {
  return splitShellWords(token)[0] ?? "";
}

function isRedirectOperator(token: string): boolean {
  return token === ">" || token === ">>" || token === ">&";
}

function isConnector(token: string): boolean {
  return token === "|" || token === "||" || token === "&&" || token === ";" || token === "&";
}

/**
 * Whether a command is a search, read or list operation. Every non-neutral
 * part of a pipeline must be one of them for the whole command to classify.
 */
export function classifyBashCommand(command: string): BashCommandKind {
  let tokens: string[];
  try {
    tokens = splitCommandTokens(command);
  } catch {
    return EMPTY_KIND;
  }
  if (tokens.length === 0) return EMPTY_KIND;

  let hasSearch = false;
  let hasRead = false;
  let hasList = false;
  let hasNonNeutral = false;
  let skipRedirectTarget = false;

  for (const token of tokens) {
    if (skipRedirectTarget) {
      skipRedirectTarget = false;
      continue;
    }
    if (isRedirectOperator(token)) {
      skipRedirectTarget = true;
      continue;
    }
    if (isConnector(token)) continue;

    const base = baseCommandOf(token);
    if (!base) continue;
    if (NEUTRAL_COMMANDS.has(base)) continue;

    hasNonNeutral = true;
    const isPartSearch = SEARCH_COMMANDS.has(base);
    const isPartRead = READ_COMMANDS.has(base);
    const isPartList = LIST_COMMANDS.has(base);
    if (!isPartSearch && !isPartRead && !isPartList) return EMPTY_KIND;

    if (isPartSearch) hasSearch = true;
    if (isPartRead) hasRead = true;
    if (isPartList) hasList = true;
  }

  if (!hasNonNeutral) return EMPTY_KIND;
  return { isSearch: hasSearch, isRead: hasRead, isList: hasList };
}

/** Whether a command is expected to produce no stdout on success. */
export function isSilentBashCommand(command: string): boolean {
  let tokens: string[];
  try {
    tokens = splitCommandTokens(command);
  } catch {
    return false;
  }
  if (tokens.length === 0) return false;

  let hasNonFallback = false;
  let lastOperator: string | null = null;
  let skipRedirectTarget = false;

  for (const token of tokens) {
    if (skipRedirectTarget) {
      skipRedirectTarget = false;
      continue;
    }
    if (isRedirectOperator(token)) {
      skipRedirectTarget = true;
      continue;
    }
    if (isConnector(token)) {
      lastOperator = token;
      continue;
    }

    const base = baseCommandOf(token);
    if (!base) continue;
    if (lastOperator === "||" && NEUTRAL_COMMANDS.has(base)) continue;

    hasNonFallback = true;
    if (!SILENT_COMMANDS.has(base)) return false;
  }

  return hasNonFallback;
}

/**
 * First-line `# comment` label (not a `#!` shebang), stripped of the `#`
 * prefix. Claude Code shows it as the human-readable label of a bash call.
 */
export function extractBashCommentLabel(command: string): string | undefined {
  const newline = command.indexOf("\n");
  const firstLine = (newline === -1 ? command : command.slice(0, newline)).trim();
  if (!firstLine.startsWith("#") || firstLine.startsWith("#!")) return undefined;
  return firstLine.replace(/^#+\s*/, "") || undefined;
}

/**
 * File target of a simple `sed -i 's/pattern/replacement/flags' file` edit,
 * so the call can be rendered like a file edit. Returns null for anything more
 * complex (pipes, multiple files, non-substitution scripts).
 */
export function parseSedEditTarget(command: string): string | null {
  let tokens: string[];
  try {
    tokens = splitCommandTokens(command);
  } catch {
    return null;
  }
  if (tokens.length !== 1) return null;

  const words = splitShellWords(tokens[0]!);
  if (words[0] !== "sed") return null;

  let inPlace = false;
  const positional: string[] = [];
  for (let index = 1; index < words.length; index++) {
    const word = words[index]!;
    if (word === "-i" || word === "--in-place" || /^-[A-Za-z]*i[A-Za-z]*$/.test(word)) {
      inPlace = true;
      continue;
    }
    if (word === "-e" || word === "--expression" || word === "-f" || word === "--file") {
      // Explicit script flags make the expression/file split ambiguous.
      return null;
    }
    if (word.startsWith("-")) continue;
    positional.push(word);
  }

  if (!inPlace || positional.length !== 2) return null;
  const [script, file] = positional;
  if (!script || !file) return null;
  if (!/^s[^\w\s]/.test(script)) return null;
  return file;
}
