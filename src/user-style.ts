/**
 * Claude Code style user message display.
 *
 * Replicates the presentation of Claude Code's `UserPromptMessage` /
 * `HighlightedThinkingText`:
 *
 * - every prompt is prefixed with a dim `❯ ` pointer, followed by the prompt
 *   text in pi's normal user message color;
 * - the `ultrathink` keyword is rendered character by character in Claude
 *   Code's seven-color rainbow palette;
 * - prompts longer than 10,000 characters collapse to a head/tail preview
 *   with an `… +N lines …` notice, mirroring Claude Code's
 *   `MAX_DISPLAY_CHARS` cap.
 *
 * The user message background (`userMessageBg`) and text color
 * (`userMessageText`) already come from pi's theme, so the transformer only
 * injects foreground ANSI codes for the pointer and the rainbow characters.
 */

import type { ExtensionAPI, ExtensionContext, Theme, ThemeColor } from "@earendil-works/pi-coding-agent";

/** Pointer glyph Claude Code puts in front of every user prompt (`figures.pointer`). */
const PROMPT_POINTER = "❯";

/**
 * First lines that pi's Markdown lexer parses as a block construct. A text
 * prefix on the same line turns them into a paragraph, which renders the same
 * syntax differently on line 1 than on later lines and desyncs paired
 * constructs (a fence's closing marker becomes a new opener).
 */
const BLOCK_START =
  /^ {0,3}(?:`{3,}|~{3,}|#{1,6}(?:\s|$)|>|[-+*](?:\s|$)|\d{1,9}[.)](?:\s|$)|([-*_])(?: *\1){2,} *$|\||\$\$|\\\[|<[A-Za-z!/?]|\[[^\]]+\]:)/;

/** Underline-only first lines: a paragraph directly above them becomes a setext heading. */
const SETEXT_UNDERLINE = /^ {0,3}(?:=+|-+) *$/;

/** Hard cap on displayed prompt text, matching `UserPromptMessage`. */
const MAX_DISPLAY_CHARS = 10_000;
const TRUNCATE_HEAD_CHARS = 2_500;
const TRUNCATE_TAIL_CHARS = 2_500;

/** The only thinking trigger Claude Code rainbow-highlights in user prompts. */
const ULTRATHINK_TRIGGER = /\bultrathink\b/gi;

/** Claude Code's `rainbow_*` theme colors, in character order. */
const RAINBOW_TRUECOLOR = [
  "\x1b[38;2;235;95;87m",
  "\x1b[38;2;245;139;87m",
  "\x1b[38;2;250;195;95m",
  "\x1b[38;2;145;200;130m",
  "\x1b[38;2;130;170;220m",
  "\x1b[38;2;155;130;200m",
  "\x1b[38;2;200;130;180m",
];

/** 16-color fallback, mirroring Claude Code's ANSI theme variants. */
const RAINBOW_ANSI = [
  "\x1b[31m",
  "\x1b[91m",
  "\x1b[33m",
  "\x1b[32m",
  "\x1b[36m",
  "\x1b[34m",
  "\x1b[35m",
];

/** Reset only the foreground color. */
const FG_RESET = "\x1b[39m";

/** Latest theme seen through an extension context, used to color the pointer. */
let currentTheme: Theme | undefined;

function captureTheme(ctx: ExtensionContext): void {
  try {
    currentTheme = ctx.ui.theme;
  } catch {
    // Headless modes do not initialize the theme; fall back to plain ANSI.
  }
}

/** Foreground ANSI sequence for a theme color, or `""` when unavailable. */
function fgAnsi(color: ThemeColor): string {
  try {
    return currentTheme?.getFgAnsi(color) ?? "";
  } catch {
    return "";
  }
}

/** Re-enter the user message text color after an inline highlight. */
function restoreTextAnsi(): string {
  return fgAnsi("userMessageText") || FG_RESET;
}

/**
 * Dim `❯ ` pointer followed by re-entering the prompt's text color.
 *
 * Uses `theme.fg()` rather than `getFgAnsi("dim")` so faint tokens close their
 * SGR 2 with `\x1b[22m`; a bare foreground sequence would leave the whole
 * prompt faint on themes that render `dim` as a faint token.
 */
function pointerAnsi(): string {
  let pointer: string;
  try {
    pointer = currentTheme ? currentTheme.fg("dim", `${PROMPT_POINTER} `) : `${PROMPT_POINTER} `;
  } catch {
    pointer = `${PROMPT_POINTER} `;
  }
  return pointer + fgAnsi("userMessageText");
}

/**
 * Prefix the prompt with the pointer, keeping it inline unless the first line
 * starts a Markdown block construct; then the pointer gets its own line so the
 * block still parses.
 */
function promptPrefix(markdown: string): string {
  const pointer = pointerAnsi();
  const newline = markdown.indexOf("\n");
  const firstLine = newline === -1 ? markdown : markdown.slice(0, newline);
  if (!BLOCK_START.test(firstLine)) {
    return pointer;
  }

  // `---` right after the pointer paragraph would turn it into a setext
  // heading, so leave a blank line above those underline-only lines.
  return SETEXT_UNDERLINE.test(firstLine) ? `${pointer}\n\n` : `${pointer}\n`;
}

function countNewlinesFrom(text: string, start: number): number {
  let count = 0;
  let index = text.indexOf("\n", start);
  while (index !== -1) {
    count++;
    index = text.indexOf("\n", index + 1);
  }
  return count;
}

/** Mirror `UserPromptMessage`'s head/tail truncation for very long prompts. */
function truncatePrompt(text: string): string {
  if (text.length <= MAX_DISPLAY_CHARS) {
    return text;
  }

  const head = text.slice(0, TRUNCATE_HEAD_CHARS);
  const tail = text.slice(-TRUNCATE_TAIL_CHARS);
  const hiddenLines = countNewlinesFrom(text, TRUNCATE_HEAD_CHARS) - countNewlinesFrom(tail, 0);
  return `${head}\n… +${hiddenLines} lines …\n${tail}`;
}

/** Paint each `ultrathink` trigger in rainbow colors, like Claude Code. */
function highlightUltrathink(text: string): string {
  ULTRATHINK_TRIGGER.lastIndex = 0;
  let match = ULTRATHINK_TRIGGER.exec(text);
  if (!match) {
    return text;
  }

  const rainbow = currentTheme?.getColorMode() === "256color" ? RAINBOW_ANSI : RAINBOW_TRUECOLOR;
  const restore = restoreTextAnsi();
  let result = "";
  let cursor = 0;

  while (match) {
    const start = match.index;
    result += text.slice(cursor, start);
    const word = match[0];
    for (let i = 0; i < word.length; i++) {
      result += `${rainbow[i % rainbow.length]}${word[i]}`;
    }
    result += restore;
    cursor = start + word.length;
    match = ULTRATHINK_TRIGGER.exec(text);
  }

  ULTRATHINK_TRIGGER.lastIndex = 0;
  return result + text.slice(cursor);
}

/**
 * Format a user prompt as Claude Code does: a dim `❯ ` pointer, then the
 * prompt text with `ultrathink` rainbow-highlighted.
 */
export function formatUserMarkdown(markdown: string): string {
  if (!markdown.trim()) {
    return markdown;
  }

  return promptPrefix(markdown) + highlightUltrathink(truncatePrompt(markdown));
}

export function registerUserMessageStyle(pi: ExtensionAPI): void {
  // Refresh the captured theme so the pointer follows theme switches.
  pi.on("session_start", (_event, ctx) => captureTheme(ctx));
  pi.on("input", (_event, ctx) => captureTheme(ctx));
}
