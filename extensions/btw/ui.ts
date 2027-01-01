/**
 * Claude Code style `/btw` side question component.
 *
 * Replicates the presentation of Claude Code's `BtwSideQuestion`:
 *
 * - a `/btw ` header in bold warning color followed by the dim question;
 * - a spinner and `Answering...` while the response is loading;
 * - the answer rendered as Markdown (or the error in error color);
 * - `↑/↓ to scroll · Space, Enter, or Escape to dismiss` once it settled;
 * - Up/Down (and Ctrl+P/N) scroll three lines at a time; Space, Enter,
 *   Escape, Ctrl+C, and Ctrl+D dismiss the view.
 */

import { getMarkdownTheme, type Theme } from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";
import { Key, Markdown, matchesKey, truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

/** Rows reserved for the modal chrome, matching Claude Code's `CHROME_ROWS`. */
const CHROME_ROWS = 5;

/** Rows reserved for the surrounding REPL chrome (`OUTER_CHROME_ROWS`). */
const OUTER_CHROME_ROWS = 6;

/** Lines scrolled per Up/Down press (`SCROLL_LINES`). */
const SCROLL_LINES = 3;

/** Spinner frame interval (`useInterval(..., 80)`). */
const SPINNER_INTERVAL_MS = 80;

/** Left indent of the header and footer (`paddingLeft={2}`). */
const OUTER_INDENT = "  ";

/** Additional indent of the body (`marginLeft={2}`). */
const BODY_INDENT = "    ";

/** Dismiss/scroll hint shown once the answer has settled. */
const HINT = "↑/↓ to scroll · Space, Enter, or Escape to dismiss";

/** Spinner glyphs, matching Claude Code's `SpinnerGlyph` default characters. */
function spinnerCharacters(): string[] {
  if (process.env.TERM === "xterm-ghostty") {
    return ["·", "✢", "✳", "✶", "✻", "*"];
  }
  return process.platform === "darwin"
    ? ["·", "✢", "✳", "✶", "✻", "✽"]
    : ["·", "✢", "*", "✶", "✻", "✽"];
}

const SPINNER_FRAMES = (() => {
  const characters = spinnerCharacters();
  return [...characters, ...[...characters].reverse()];
})();

type BtwStatus =
  | { kind: "loading" }
  | { kind: "answer"; text: string }
  | { kind: "error"; text: string };

export interface BtwSideQuestionOptions {
  tui: TUI;
  theme: Theme;
  question: string;
  /** Runs the side question and resolves with its answer (`null` when none). */
  ask: (signal: AbortSignal) => Promise<string | null>;
  /** Called once when the user dismisses the component. */
  onDismiss: () => void;
}

function errorText(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "string" && error) return error;
  return "Failed to get response";
}

export class BtwSideQuestionComponent {
  private readonly tui: TUI;
  private readonly theme: Theme;
  private readonly question: string;
  private readonly ask: (signal: AbortSignal) => Promise<string | null>;
  private readonly onDismiss: () => void;

  private status: BtwStatus = { kind: "loading" };
  private markdown: Markdown | null = null;
  private frame = 0;
  private scrollTop = 0;
  private spinnerTimer: ReturnType<typeof setInterval> | null = null;
  private readonly abortController = new AbortController();
  private finished = false;

  private cachedWidth: number | undefined;
  private cachedLines: string[] | undefined;
  private lastBodyLineCount = 0;
  private lastViewportHeight = 0;

  constructor(options: BtwSideQuestionOptions) {
    this.tui = options.tui;
    this.theme = options.theme;
    this.question = options.question;
    this.ask = options.ask;
    this.onDismiss = options.onDismiss;
    this.start();
  }

  private start(): void {
    this.startSpinner();
    this.ask(this.abortController.signal)
      .then((response) => {
        if (this.finished || this.abortController.signal.aborted) return;
        this.stopSpinner();
        if (response) {
          this.setAnswer(response);
        } else {
          this.setError("No response received");
        }
      })
      .catch((error: unknown) => {
        if (this.finished || this.abortController.signal.aborted) return;
        this.stopSpinner();
        this.setError(errorText(error));
      });
  }

  private setAnswer(text: string): void {
    this.status = { kind: "answer", text };
    this.markdown = new Markdown(text, 0, 0, getMarkdownTheme());
    this.scrollTop = 0;
    this.refresh();
  }

  private setError(text: string): void {
    this.status = { kind: "error", text };
    this.markdown = null;
    this.scrollTop = 0;
    this.refresh();
  }

  private startSpinner(): void {
    this.spinnerTimer = setInterval(() => {
      if (this.finished || this.status.kind !== "loading") return;
      this.frame = (this.frame + 1) % SPINNER_FRAMES.length;
      this.clearRenderCache();
      this.tui.requestRender();
    }, SPINNER_INTERVAL_MS);
  }

  private stopSpinner(): void {
    if (this.spinnerTimer !== null) {
      clearInterval(this.spinnerTimer);
      this.spinnerTimer = null;
    }
  }

  private refresh(): void {
    this.clearRenderCache();
    this.tui.requestRender();
  }

  private clearRenderCache(): void {
    this.cachedWidth = undefined;
    this.cachedLines = undefined;
  }

  private dismiss(): void {
    if (this.finished) return;
    this.finished = true;
    this.abortController.abort();
    this.stopSpinner();
    this.onDismiss();
  }

  private scrollBy(lines: number): void {
    if (this.status.kind === "loading") return;
    const maxScroll = Math.max(0, this.lastBodyLineCount - this.lastViewportHeight);
    const next = Math.min(maxScroll, Math.max(0, this.scrollTop + lines));
    if (next === this.scrollTop) return;
    this.scrollTop = next;
    this.refresh();
  }

  handleInput(data: string): void {
    if (
      matchesKey(data, Key.escape) ||
      matchesKey(data, Key.enter) ||
      matchesKey(data, Key.space) ||
      matchesKey(data, Key.ctrl("c")) ||
      matchesKey(data, Key.ctrl("d"))
    ) {
      this.dismiss();
      return;
    }
    if (matchesKey(data, Key.up) || matchesKey(data, Key.ctrl("p"))) {
      this.scrollBy(-SCROLL_LINES);
      return;
    }
    if (matchesKey(data, Key.down) || matchesKey(data, Key.ctrl("n"))) {
      this.scrollBy(SCROLL_LINES);
    }
  }

  private buildBodyLines(innerWidth: number): string[] {
    switch (this.status.kind) {
      case "loading": {
        const glyph = SPINNER_FRAMES[this.frame % SPINNER_FRAMES.length] ?? "";
        return [this.theme.fg("warning", `${glyph} Answering...`)];
      }
      case "error":
        return wrapTextWithAnsi(this.theme.fg("error", this.status.text), innerWidth);
      case "answer": {
        if (!this.markdown) {
          this.markdown = new Markdown(this.status.text, 0, 0, getMarkdownTheme());
        }
        return [...this.markdown.render(innerWidth)];
      }
    }
  }

  render(width: number): readonly string[] {
    if (this.cachedLines && this.cachedWidth === width) {
      return this.cachedLines;
    }

    const maxContentHeight = Math.max(
      5,
      this.tui.terminal.rows - CHROME_ROWS - OUTER_CHROME_ROWS,
    );
    const innerWidth = Math.max(1, width - BODY_INDENT.length);
    const bodyLines = this.buildBodyLines(innerWidth);

    this.lastBodyLineCount = bodyLines.length;
    this.lastViewportHeight = maxContentHeight;
    const maxScroll = Math.max(0, bodyLines.length - maxContentHeight);
    this.scrollTop = Math.min(this.scrollTop, maxScroll);
    const visible = bodyLines.slice(this.scrollTop, this.scrollTop + maxContentHeight);

    const lines: string[] = [];
    const header =
      this.theme.fg("warning", this.theme.bold("/btw ")) +
      this.theme.fg("dim", this.question);
    lines.push(truncateToWidth(`${OUTER_INDENT}${header}`, width));
    lines.push("");
    for (const line of visible) {
      lines.push(truncateToWidth(`${BODY_INDENT}${line}`, width));
    }
    if (this.status.kind !== "loading") {
      lines.push("");
      lines.push(truncateToWidth(`${OUTER_INDENT}${this.theme.fg("dim", HINT)}`, width));
    }

    this.cachedWidth = width;
    this.cachedLines = lines;
    return lines;
  }

  invalidate(): void {
    this.markdown?.invalidate();
    this.clearRenderCache();
  }

  dispose(): void {
    this.finished = true;
    this.abortController.abort();
    this.stopSpinner();
  }
}
