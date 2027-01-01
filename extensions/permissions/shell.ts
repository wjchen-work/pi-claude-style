/**
 * Shell-ish tokenizer and segment parser for the permission guard.
 *
 * This is intentionally not a full bash parser. It splits a command into
 * segments and output redirects while tracking quoting, expansion and glob
 * syntax so the read-only validator can fail closed on anything it cannot
 * reason about (command substitution, subshells, heredocs, `$VAR`, globs).
 *
 * The display-oriented parser in `tasks/local-shell/command-semantics.ts`
 * drops quote information and is not suitable for security decisions.
 */

export interface ShellWord {
  /** Token text with quotes/escapes removed. */
  value: string;
  /** Contains `$` expansion (outside single quotes) or command substitution. */
  expandable: boolean;
  /** Contains unquoted glob characters (`*`, `?`, `[`). */
  glob: boolean;
  /** Any quoting or escaping was used in this word. */
  quoted: boolean;
}

export type ShellOperator = ";" | "|" | "||" | "&&" | "&" | ">" | ">>" | ">&" | "&>" | "&>>" | "<" | "<<" | "<<<";

export type ShellToken =
  | { type: "word"; word: ShellWord }
  | { type: "op"; op: ShellOperator };

export interface ShellRedirect {
  operator: ">" | ">>" | ">&";
  target: ShellWord;
  /** `2>&1` style file-descriptor duplication, not a file write. */
  fdDup: boolean;
}

export interface ShellSegment {
  words: ShellWord[];
  redirects: ShellRedirect[];
}

export interface ParsedShellCommand {
  segments: ShellSegment[];
  error?: string;
  /** Command substitution (`$(...)`, backticks) or process substitution was found. */
  hasSubstitution: boolean;
  /** Subshell/group syntax or heredoc/here-string was found. */
  hasComplexSyntax: boolean;
}

interface TokenizeResult {
  tokens: ShellToken[];
  error?: string;
  hasSubstitution: boolean;
  hasComplexSyntax: boolean;
}

function tokenize(command: string): TokenizeResult {
  const tokens: ShellToken[] = [];
  let value = "";
  let hasWord = false;
  let quoted = false;
  let expandable = false;
  let glob = false;
  let inSingle = false;
  let inDouble = false;
  let hasSubstitution = false;
  let hasComplexSyntax = false;

  const flushWord = (): void => {
    if (!hasWord && value.length === 0) return;
    tokens.push({ type: "word", word: { value, expandable, glob, quoted } });
    value = "";
    hasWord = false;
    quoted = false;
    expandable = false;
    glob = false;
  };

  const pushOp = (op: ShellOperator): void => {
    flushWord();
    tokens.push({ type: "op", op });
  };

  let i = 0;
  while (i < command.length) {
    const ch = command[i]!;

    if (inSingle) {
      if (ch === "'") {
        inSingle = false;
        quoted = true;
        i++;
        continue;
      }
      value += ch;
      hasWord = true;
      i++;
      continue;
    }

    if (inDouble) {
      if (ch === "\"") {
        inDouble = false;
        quoted = true;
        i++;
        continue;
      }
      if (ch === "\\" && i + 1 < command.length) {
        const next = command[i + 1]!;
        if (next === "\"" || next === "\\" || next === "$" || next === "`") {
          value += next;
          hasWord = true;
          i += 2;
          continue;
        }
        if (next === "\n") {
          i += 2;
          continue;
        }
        value += "\\";
        hasWord = true;
        i++;
        continue;
      }
      if (ch === "$") {
        expandable = true;
        if (command[i + 1] === "(") hasSubstitution = true;
        value += ch;
        hasWord = true;
        i++;
        continue;
      }
      if (ch === "`") {
        expandable = true;
        hasSubstitution = true;
        value += ch;
        hasWord = true;
        i++;
        continue;
      }
      value += ch;
      hasWord = true;
      i++;
      continue;
    }

    // Outside quotes.
    if (ch === " " || ch === "\t" || ch === "\r") {
      flushWord();
      i++;
      continue;
    }
    if (ch === "\n") {
      pushOp(";");
      i++;
      continue;
    }
    if (ch === "#" && !hasWord && value.length === 0) {
      while (i < command.length && command[i] !== "\n") i++;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      quoted = true;
      hasWord = true;
      i++;
      continue;
    }
    if (ch === "\"") {
      inDouble = true;
      quoted = true;
      hasWord = true;
      i++;
      continue;
    }
    if (ch === "\\") {
      if (i + 1 < command.length) {
        const next = command[i + 1]!;
        if (next === "\n") {
          i += 2;
          continue;
        }
        value += next;
        hasWord = true;
        quoted = true;
        i += 2;
        continue;
      }
      value += "\\";
      hasWord = true;
      i++;
      continue;
    }
    if (ch === "`") {
      expandable = true;
      hasSubstitution = true;
      value += ch;
      hasWord = true;
      i++;
      continue;
    }
    if (ch === "$") {
      expandable = true;
      if (command[i + 1] === "(") hasSubstitution = true;
      value += ch;
      hasWord = true;
      i++;
      continue;
    }
    if (ch === "*" || ch === "?" || ch === "[") {
      glob = true;
      value += ch;
      hasWord = true;
      i++;
      continue;
    }
    if (ch === ";") {
      pushOp(";");
      i++;
      continue;
    }
    if (ch === "|") {
      if (command[i + 1] === "|") {
        pushOp("||");
        i += 2;
      } else {
        pushOp("|");
        i++;
      }
      continue;
    }
    if (ch === "&") {
      if (command[i + 1] === "&") {
        pushOp("&&");
        i += 2;
      } else if (command.startsWith("&>>", i)) {
        pushOp("&>>");
        i += 3;
      } else if (command[i + 1] === ">") {
        pushOp("&>");
        i += 2;
      } else {
        pushOp("&");
        i++;
      }
      continue;
    }
    if (ch === ">") {
      if (command[i + 1] === "(") {
        // Process substitution >(...) executes a command and requires approval.
        hasSubstitution = true;
        expandable = true;
        i += 2;
        continue;
      }
      // Drop a numeric file-descriptor prefix (the `2` in `2>file`).
      if (hasWord && /^\d+$/.test(value)) {
        value = "";
        hasWord = false;
        quoted = false;
        expandable = false;
        glob = false;
      }
      if (command[i + 1] === ">") {
        pushOp(">>");
        i += 2;
      } else if (command[i + 1] === "&") {
        pushOp(">&");
        i += 2;
      } else {
        pushOp(">");
        i++;
      }
      continue;
    }
    if (ch === "<") {
      if (command[i + 1] === "(") {
        hasSubstitution = true;
        expandable = true;
        i += 2;
        continue;
      }
      if (command[i + 1] === "<") {
        hasComplexSyntax = true;
        if (command[i + 2] === "<") {
          pushOp("<<<");
          i += 3;
        } else {
          pushOp("<<");
          i += 2;
        }
        continue;
      }
      pushOp("<");
      i++;
      continue;
    }
    if (ch === "(" || ch === ")") {
      // Subshell or grouping: not analyzed, so mark as complex.
      hasComplexSyntax = true;
      pushOp(";");
      i++;
      continue;
    }
    value += ch;
    hasWord = true;
    i++;
  }

  if (inSingle || inDouble) {
    flushWord();
    return { tokens, error: "unterminated quote", hasSubstitution, hasComplexSyntax };
  }
  flushWord();
  return { tokens, hasSubstitution, hasComplexSyntax };
}

/** Parse a bash command into segments, redirects and syntax warnings. */
export function parseShellCommand(command: string): ParsedShellCommand {
  const tokenized = tokenize(command);
  const segments: ShellSegment[] = [];
  let words: ShellWord[] = [];
  let redirects: ShellRedirect[] = [];
  let pendingRedirect: ShellRedirect["operator"] | undefined;
  let pendingInput = false;
  let error = tokenized.error;

  const pushSegment = (): void => {
    if (words.length > 0 || redirects.length > 0) {
      segments.push({ words, redirects });
      words = [];
      redirects = [];
    }
  };

  for (const token of tokenized.tokens) {
    if (token.type === "word") {
      if (pendingRedirect) {
        redirects.push({
          operator: pendingRedirect,
          target: token.word,
          fdDup: pendingRedirect === ">&" && /^\d+$/.test(token.word.value),
        });
        pendingRedirect = undefined;
        continue;
      }
      if (pendingInput) {
        pendingInput = false;
        continue;
      }
      words.push(token.word);
      continue;
    }

    const op = token.op;
    if (op === ">" || op === ">>" || op === ">&" || op === "&>" || op === "&>>") {
      if (pendingRedirect || pendingInput) {
        error = error ?? `missing redirect target before "${op}"`;
        break;
      }
      pendingRedirect = op === "&>" ? ">" : op === "&>>" ? ">>" : op;
      continue;
    }
    if (op === "<") {
      if (pendingRedirect || pendingInput) {
        error = error ?? "missing redirect target before \"<\"";
        break;
      }
      pendingInput = true;
      continue;
    }
    if (op === "<<" || op === "<<<") {
      if (pendingRedirect || pendingInput) {
        error = error ?? `missing redirect target before "${op}"`;
        break;
      }
      pendingInput = true;
      continue;
    }

    // Connectors separate segments.
    if (pendingRedirect || pendingInput) {
      error = error ?? `missing redirect target before "${op}"`;
      break;
    }
    pushSegment();
  }

  if (!error && pendingRedirect) error = "missing redirect target";
  if (!error && pendingInput) error = "missing redirect target";
  pushSegment();

  return {
    segments,
    ...(error ? { error } : {}),
    hasSubstitution: tokenized.hasSubstitution,
    hasComplexSyntax: tokenized.hasComplexSyntax,
  };
}

/** Base command name of a word (strips any directory prefix). */
export function baseName(value: string): string {
  const slash = Math.max(value.lastIndexOf("/"), value.lastIndexOf("\\"));
  return slash === -1 ? value : value.slice(slash + 1);
}
