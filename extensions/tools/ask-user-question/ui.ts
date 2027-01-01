/**
 * Interactive UI for the Claude Code style `AskUserQuestion` tool.
 *
 * Replicates Claude Code's `AskUserQuestionPermissionRequest`:
 * - 1-4 questions with tab navigation and a Submit review tab
 * - 2-4 options per question, an always-available trailing "Other" input,
 *   and multi-select support (Space toggles, Enter confirms)
 * - option descriptions and Markdown previews in a side-by-side layout
 *   (single-select only), with notes on preview selections
 * - answers keyed by question text; multi-select answers comma-separated;
 *   annotations carry the selected preview and notes
 *
 * Non-TUI dialog-capable modes (RPC) fall back to `ui.select` / `ui.input`.
 */

import {
  getMarkdownTheme,
  type ExtensionUIContext,
  type KeybindingsManager,
  type Theme,
} from "@earendil-works/pi-coding-agent";
import {
  Editor,
  type EditorTheme,
  type Focusable,
  Key,
  Markdown,
  matchesKey,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
  type Component,
  type TUI,
} from "@earendil-works/pi-tui";
import { plural } from "../../shared/text.ts";
import { ASK_USER_QUESTION_CHIP_WIDTH } from "./prompt.ts";
import type {
  AskAnswersResult,
  Question,
  QuestionAnnotation,
} from "./types.ts";

const SIDE_BY_SIDE_MIN_WIDTH = 64;
const LEFT_PANEL_WIDTH = 30;
const PANEL_GAP = 4;
const MAX_PREVIEW_LINES = 20;
/** Rows reserved for dialog chrome when capping preview height. */
const PREVIEW_CHROME_ROWS = 14;

type EditingMode = "none" | "other" | "notes";

interface QuestionProgress {
  cursor: number;
  multiSelected: Set<string>;
  otherValue: string;
  notes: string;
  answer: string | undefined;
}

type DisplayItem =
  | { kind: "option"; option: Question["options"][number]; label: string; description: string }
  | { kind: "other"; label: "Other"; description: undefined };

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function createEditorTheme(theme: Theme): EditorTheme {
  return {
    borderColor: (text) => theme.fg("accent", text),
    selectList: {
      selectedPrefix: (text) => theme.fg("accent", text),
      selectedText: (text) => theme.fg("accent", text),
      description: (text) => theme.fg("muted", text),
      scrollInfo: (text) => theme.fg("dim", text),
      noMatch: (text) => theme.fg("warning", text),
    },
  };
}

/** Questions with any option preview render in side-by-side preview mode. */
function hasOptionPreview(question: Question): boolean {
  return !question.multiSelect && question.options.some((option) => Boolean(option.preview));
}

export interface AskUserQuestionComponentOptions {
  tui: TUI;
  theme: Theme;
  keybindings: KeybindingsManager;
  questions: Question[];
  finish: (result: AskAnswersResult) => void;
}

class AskUserQuestionComponent implements Component, Focusable {
  private readonly tui: TUI;
  private readonly theme: Theme;
  private readonly keybindings: KeybindingsManager;
  private readonly questions: Question[];
  private readonly finish: (result: AskAnswersResult) => void;
  private readonly hideSubmitTab: boolean;
  private readonly progress = new Map<string, QuestionProgress>();
  private readonly editor: Editor;

  private currentIndex = 0;
  private editing: EditingMode = "none";
  private editorFocused = false;
  private done = false;
  private previewMarkdown: { text: string; markdown: Markdown } | undefined;
  private cachedWidth: number | undefined;
  private cachedLines: string[] | undefined;

  constructor(options: AskUserQuestionComponentOptions) {
    this.tui = options.tui;
    this.theme = options.theme;
    this.keybindings = options.keybindings;
    this.questions = options.questions;
    this.finish = options.finish;
    this.hideSubmitTab = options.questions.length === 1 && !options.questions[0]?.multiSelect;
    for (const question of options.questions) {
      this.progress.set(question.question, {
        cursor: 0,
        multiSelected: new Set<string>(),
        otherValue: "",
        notes: "",
        answer: undefined,
      });
    }
    this.editor = new Editor(this.tui, createEditorTheme(this.theme));
    this.editor.onSubmit = (value) => this.handleEditorSubmit(value);
    this.editor.focused = false;
  }

  get focused(): boolean {
    return this.editorFocused;
  }

  set focused(value: boolean) {
    this.editorFocused = value;
    this.syncEditorFocus();
  }

  dispose(): void {
    this.done = true;
    this.editor.focused = false;
  }

  invalidate(): void {
    this.clearRenderCache();
    this.previewMarkdown?.markdown.invalidate();
    this.previewMarkdown = undefined;
  }

  /** Cancel the dialog (also used when the tool call is aborted). */
  cancel(): void {
    this.finishWith({ answers: {}, cancelled: true });
  }

  private finishWith(result: AskAnswersResult): void {
    if (this.done) return;
    this.done = true;
    this.editor.focused = false;
    this.finish(result);
  }

  private clearRenderCache(): void {
    this.cachedWidth = undefined;
    this.cachedLines = undefined;
  }

  private refresh(): void {
    this.clearRenderCache();
    this.syncEditorFocus();
    this.tui.requestRender();
  }

  private syncEditorFocus(): void {
    this.editor.focused = this.editorFocused && this.editing !== "none";
  }

  private matchBinding(
    data: string,
    binding: "tui.select.confirm" | "tui.select.cancel" | "tui.select.up" | "tui.select.down",
  ): boolean {
    try {
      return this.keybindings.matches(data, binding);
    } catch {
      return false;
    }
  }

  private isConfirm(data: string): boolean {
    return this.matchBinding(data, "tui.select.confirm") || matchesKey(data, Key.enter);
  }

  private isCancel(data: string): boolean {
    return this.matchBinding(data, "tui.select.cancel") || matchesKey(data, Key.escape);
  }

  private isUp(data: string): boolean {
    return (
      this.matchBinding(data, "tui.select.up") ||
      matchesKey(data, Key.up) ||
      matchesKey(data, Key.ctrl("p"))
    );
  }

  private isDown(data: string): boolean {
    return (
      this.matchBinding(data, "tui.select.down") ||
      matchesKey(data, Key.down) ||
      matchesKey(data, Key.ctrl("n"))
    );
  }

  private currentQuestion(): Question | undefined {
    return this.currentIndex < this.questions.length
      ? this.questions[this.currentIndex]
      : undefined;
  }

  private isSubmitTab(): boolean {
    return !this.hideSubmitTab && this.currentIndex >= this.questions.length;
  }

  private progressFor(question: Question): QuestionProgress {
    const existing = this.progress.get(question.question);
    if (existing) return existing;
    const created: QuestionProgress = {
      cursor: 0,
      multiSelected: new Set<string>(),
      otherValue: "",
      notes: "",
      answer: undefined,
    };
    this.progress.set(question.question, created);
    return created;
  }

  private displayItems(question: Question): DisplayItem[] {
    const items: DisplayItem[] = question.options.map((option) => ({
      kind: "option",
      option,
      label: option.label,
      description: option.description,
    }));
    if (!hasOptionPreview(question)) {
      items.push({ kind: "other", label: "Other", description: undefined });
    }
    return items;
  }

  private allAnswered(): boolean {
    return this.questions.every((question) => {
      const answer = this.progressFor(question).answer;
      return typeof answer === "string" && answer.length > 0;
    });
  }

  private computeMultiAnswer(question: Question, progress: QuestionProgress): string | undefined {
    const values: string[] = [];
    for (const option of question.options) {
      if (progress.multiSelected.has(option.label)) values.push(option.label);
    }
    const other = progress.otherValue.trim();
    if (other) values.push(other);
    return values.length > 0 ? values.join(", ") : undefined;
  }

  private startEditing(mode: EditingMode, prefill: string): void {
    this.editing = mode;
    this.editor.setText(prefill);
    this.syncEditorFocus();
    this.refresh();
  }

  private stopEditing(): void {
    this.editing = "none";
    this.editor.setText("");
    this.editor.focused = false;
    this.refresh();
  }

  private cancelEditing(): void {
    if (this.editing === "notes") {
      const question = this.currentQuestion();
      if (question) this.progressFor(question).notes = this.editor.getText().trim();
    }
    this.stopEditing();
  }

  private handleEditorSubmit(value: string): void {
    if (this.editing === "none") return;
    const question = this.currentQuestion();
    if (!question) {
      this.stopEditing();
      return;
    }
    const progress = this.progressFor(question);
    if (this.editing === "notes") {
      progress.notes = value.trim();
      this.stopEditing();
      return;
    }

    const trimmed = value.trim();
    if (!trimmed) {
      if (question.multiSelect) {
        progress.otherValue = "";
        progress.answer = this.computeMultiAnswer(question, progress);
      }
      this.stopEditing();
      return;
    }

    progress.otherValue = trimmed;
    if (question.multiSelect) {
      progress.answer = this.computeMultiAnswer(question, progress);
      this.stopEditing();
      return;
    }

    progress.answer = trimmed;
    this.editing = "none";
    this.editor.setText("");
    this.editor.focused = false;
    if (this.hideSubmitTab) this.submit();
    else this.advance();
  }

  private advance(): void {
    if (this.currentIndex < this.questions.length) this.currentIndex += 1;
    this.editing = "none";
    this.editor.setText("");
    this.editor.focused = false;
    this.refresh();
  }

  private moveTab(delta: number): void {
    if (this.editing !== "none") return;
    const maxIndex = this.hideSubmitTab ? 0 : this.questions.length;
    const next = clamp(this.currentIndex + delta, 0, maxIndex);
    if (next === this.currentIndex) return;
    this.currentIndex = next;
    this.editor.setText("");
    this.editor.focused = false;
    this.refresh();
  }

  private toggleMulti(question: Question, progress: QuestionProgress, label: string): void {
    if (progress.multiSelected.has(label)) progress.multiSelected.delete(label);
    else progress.multiSelected.add(label);
    progress.answer = this.computeMultiAnswer(question, progress);
    this.refresh();
  }

  private selectSingle(question: Question, progress: QuestionProgress, label: string): void {
    progress.answer = label;
    progress.otherValue = "";
    if (this.hideSubmitTab) this.submit();
    else this.advance();
  }

  private confirmMulti(question: Question, progress: QuestionProgress): void {
    progress.answer = this.computeMultiAnswer(question, progress);
    this.advance();
  }

  private submit(): void {
    const answers: Record<string, string> = {};
    const annotations: Record<string, QuestionAnnotation> = {};
    for (const question of this.questions) {
      const progress = this.progressFor(question);
      const answer = progress.answer;
      if (!answer) continue;
      answers[question.question] = answer;
      const selected = question.options.find((option) => option.label === answer);
      const preview = selected?.preview;
      const notes = progress.notes.trim();
      if (preview || notes) {
        annotations[question.question] = {
          ...(preview ? { preview } : {}),
          ...(notes ? { notes } : {}),
        };
      }
    }
    const hasAnnotations = Object.keys(annotations).length > 0;
    this.finishWith({
      answers,
      ...(hasAnnotations ? { annotations } : {}),
      cancelled: false,
    });
  }

  handleInput(data: string): void {
    if (this.done) return;
    if (this.editing !== "none") {
      if (this.isCancel(data)) {
        this.cancelEditing();
        return;
      }
      this.editor.handleInput(data);
      this.refresh();
      return;
    }

    if (this.isCancel(data)) {
      this.cancel();
      return;
    }

    if (this.isSubmitTab()) {
      this.handleSubmitTabInput(data);
      return;
    }

    const question = this.currentQuestion();
    if (!question) return;

    if (!this.hideSubmitTab) {
      if (matchesKey(data, Key.tab) || matchesKey(data, Key.right)) {
        this.moveTab(1);
        return;
      }
      if (matchesKey(data, Key.shift("tab")) || matchesKey(data, Key.left)) {
        this.moveTab(-1);
        return;
      }
    }

    const progress = this.progressFor(question);
    const items = this.displayItems(question);
    const previewQuestion = hasOptionPreview(question);

    if (data.length === 1 && data >= "1" && data <= "9") {
      const index = Number(data) - 1;
      if (index >= 0 && index < items.length) {
        progress.cursor = index;
        this.refresh();
        return;
      }
    }

    if (this.isUp(data)) {
      progress.cursor = Math.max(0, progress.cursor - 1);
      this.refresh();
      return;
    }
    if (this.isDown(data)) {
      progress.cursor = Math.min(items.length - 1, progress.cursor + 1);
      this.refresh();
      return;
    }

    const item = items[clamp(progress.cursor, 0, items.length - 1)];
    if (!item) return;

    if (previewQuestion && data === "n") {
      this.startEditing("notes", progress.notes);
      return;
    }

    if (question.multiSelect) {
      if (matchesKey(data, Key.space)) {
        if (item.kind === "other") {
          this.startEditing("other", progress.otherValue);
        } else {
          this.toggleMulti(question, progress, item.label);
        }
        return;
      }
      if (this.isConfirm(data)) {
        if (item.kind === "other") {
          this.startEditing("other", progress.otherValue);
        } else {
          this.confirmMulti(question, progress);
        }
      }
      return;
    }

    if (this.isConfirm(data)) {
      if (item.kind === "other") {
        this.startEditing("other", progress.otherValue);
      } else {
        this.selectSingle(question, progress, item.label);
      }
    }
  }

  private handleSubmitTabInput(data: string): void {
    if (matchesKey(data, Key.tab) || matchesKey(data, Key.right)) {
      this.moveTab(1);
      return;
    }
    if (matchesKey(data, Key.shift("tab")) || matchesKey(data, Key.left)) {
      this.moveTab(-1);
      return;
    }
    if (this.isConfirm(data) && this.allAnswered()) {
      this.submit();
    }
  }

  private renderNavBar(width: number, canSubmit: boolean): string {
    const theme = this.theme;
    const tabCount = this.questions.length + 1;
    const arrowWidth = tabCount > 1 ? 4 : 0;
    const submitWidth = visibleWidth(" ✓ Submit ");
    const availableForTabs = Math.max(0, width - arrowWidth - submitWidth);
    const maxHeaderWidth = Math.min(
      ASK_USER_QUESTION_CHIP_WIDTH,
      Math.max(1, Math.floor(availableForTabs / Math.max(1, this.questions.length)) - 4),
    );

    const parts: string[] = [];
    const showArrows = tabCount > 1;
    if (showArrows) {
      parts.push(this.currentIndex === 0 ? theme.fg("dim", "← ") : "← ");
    }
    for (let i = 0; i < this.questions.length; i++) {
      const question = this.questions[i]!;
      const active = i === this.currentIndex;
      const answered = Boolean(this.progressFor(question).answer);
      const header = question.header.trim() || `Q${i + 1}`;
      const label = truncateToWidth(header, Math.max(1, maxHeaderWidth), "…");
      const box = answered ? "■" : "□";
      const raw = ` ${box} ${label} `;
      parts.push(
        active
          ? theme.bg("selectedBg", theme.fg("text", raw))
          : theme.fg(answered ? "success" : "muted", raw),
      );
    }
    const submitActive = this.currentIndex === this.questions.length;
    const submitRaw = " ✓ Submit ";
    parts.push(
      submitActive
        ? theme.bg("selectedBg", theme.fg("text", submitRaw))
        : theme.fg(canSubmit ? "success" : "dim", submitRaw),
    );
    if (showArrows) {
      parts.push(
        this.currentIndex >= this.questions.length ? theme.fg("dim", " →") : " →",
      );
    }
    return truncateToWidth(parts.join(""), width, "…");
  }

  private previewMaxLines(): number {
    const rows = this.tui.terminal?.rows ?? 24;
    return Math.max(3, Math.min(MAX_PREVIEW_LINES, rows - PREVIEW_CHROME_ROWS));
  }

  private renderEditorLines(width: number): string[] {
    const inner = Math.max(1, width - 1);
    const lines: string[] = [];
    for (const line of this.editor.render(inner)) {
      let rendered = ` ${line}`;
      if (visibleWidth(rendered) > width) {
        rendered = truncateToWidth(rendered, Math.max(1, width), "…");
      }
      lines.push(rendered);
    }
    return lines;
  }

  private getPreviewMarkdown(text: string): Markdown {
    if (!this.previewMarkdown || this.previewMarkdown.text !== text) {
      this.previewMarkdown = {
        text,
        markdown: new Markdown(text, 0, 0, getMarkdownTheme()),
      };
    }
    return this.previewMarkdown.markdown;
  }

  private renderPreviewBox(content: string | undefined, width: number, maxLines: number): string[] {
    const theme = this.theme;
    const boxWidth = Math.max(1, width);
    const contentLines = content
      ? this.getPreviewMarkdown(content).render(Math.max(1, boxWidth - 4))
      : [theme.fg("dim", "No preview available")];
    if (boxWidth < 8) {
      return contentLines.map((line) => truncateToWidth(line, boxWidth, "…"));
    }

    const inner = boxWidth - 4;
    const truncated = contentLines.length > maxLines;
    const shown = truncated ? contentLines.slice(0, maxLines) : contentLines;
    const lines: string[] = [theme.fg("dim", `┌${"─".repeat(boxWidth - 2)}┐`)];
    for (const line of shown) {
      const cut = truncateToWidth(line, inner, "…");
      const padding = " ".repeat(Math.max(0, inner - visibleWidth(cut)));
      lines.push(`${theme.fg("dim", "│")} ${cut}${padding} ${theme.fg("dim", "│")}`);
    }
    if (truncated) {
      const hidden = contentLines.length - maxLines;
      const label = truncateToWidth(
        `─── ✂ ─── ${hidden} ${plural(hidden, "line")} hidden `,
        boxWidth - 2,
        "…",
      );
      const fill = "─".repeat(Math.max(0, boxWidth - 2 - visibleWidth(label)));
      lines.push(theme.fg("warning", `├${label}${fill}┤`));
    }
    lines.push(theme.fg("dim", `└${"─".repeat(boxWidth - 2)}┘`));
    return lines;
  }

  private combinePanels(
    leftLines: string[],
    leftWidth: number,
    rightLines: string[],
    rightWidth: number,
  ): string[] {
    const height = Math.max(leftLines.length, rightLines.length);
    const lines: string[] = [];
    for (let i = 0; i < height; i++) {
      const left = truncateToWidth(leftLines[i] ?? "", leftWidth, "…");
      const padding = " ".repeat(Math.max(0, leftWidth - visibleWidth(left)));
      const right = rightLines[i] ?? "";
      lines.push(
        truncateToWidth(
          `${left}${padding}${" ".repeat(PANEL_GAP)}${right}`,
          leftWidth + PANEL_GAP + rightWidth,
          "…",
        ),
      );
    }
    return lines;
  }

  render(width: number): string[] {
    if (this.cachedLines && this.cachedWidth === width) return this.cachedLines;

    const theme = this.theme;
    const renderWidth = Math.max(1, width);
    const lines: string[] = [];

    const addWrapped = (text: string): void => {
      lines.push(...wrapTextWithAnsi(text, renderWidth));
    };
    const addWrappedWithPrefix = (prefix: string, text: string): void => {
      const prefixWidth = visibleWidth(prefix);
      if (prefixWidth >= renderWidth) {
        addWrapped(prefix + text);
        return;
      }
      const wrapped = wrapTextWithAnsi(text, renderWidth - prefixWidth);
      const continuation = " ".repeat(prefixWidth);
      for (let i = 0; i < wrapped.length; i++) {
        lines.push(`${i === 0 ? prefix : continuation}${wrapped[i] ?? ""}`);
      }
    };

    lines.push(theme.fg("accent", "─".repeat(renderWidth)));

    if (!this.hideSubmitTab) {
      lines.push(this.renderNavBar(renderWidth, this.allAnswered()));
      lines.push("");
    }

    const footerParts: string[] = [];

    if (this.isSubmitTab()) {
      addWrappedWithPrefix(" ", theme.fg("text", theme.bold("Review your answers")));
      lines.push("");
      const allAnswered = this.allAnswered();
      if (!allAnswered) {
        addWrappedWithPrefix(" ", theme.fg("warning", "⚠ You have not answered all questions"));
        lines.push("");
      }
      const answeredQuestions = this.questions.filter((question) =>
        Boolean(this.progressFor(question).answer),
      );
      if (answeredQuestions.length === 0) {
        addWrappedWithPrefix(" ", theme.fg("dim", "No answers yet"));
      } else {
        for (const question of answeredQuestions) {
          const progress = this.progressFor(question);
          addWrappedWithPrefix(" ", theme.fg("text", `• ${question.question}`));
          addWrappedWithPrefix("   ", theme.fg("success", `→ ${progress.answer ?? ""}`));
          if (progress.notes.trim()) {
            addWrappedWithPrefix("   ", theme.fg("dim", `Notes: ${progress.notes.trim()}`));
          }
        }
      }
      lines.push("");
      addWrappedWithPrefix(" ", theme.fg("muted", "Ready to submit your answers?"));
      footerParts.push(...(allAnswered ? ["Enter to submit"] : []), "Esc to cancel");
      footerParts.push("Tab/←→ to switch tabs");
    } else {
      const question = this.currentQuestion();
      if (question) {
        const progress = this.progressFor(question);
        const previewQuestion = hasOptionPreview(question);
        const items = this.displayItems(question);
        progress.cursor = clamp(progress.cursor, 0, Math.max(0, items.length - 1));

        addWrappedWithPrefix(" ", theme.fg("text", theme.bold(question.question)));
        lines.push("");

        if (previewQuestion) {
          const sideBySide = renderWidth >= SIDE_BY_SIDE_MIN_WIDTH;
          if (sideBySide) {
            const leftWidth = Math.min(
              LEFT_PANEL_WIDTH,
              Math.max(16, Math.floor((renderWidth - PANEL_GAP) * 0.38)),
            );
            const rightWidth = renderWidth - leftWidth - PANEL_GAP;
            const leftLines: string[] = question.options.map((option, index) => {
              const focused = index === progress.cursor;
              const selected = progress.answer === option.label;
              const pointer = focused ? theme.fg("accent", "❯") : " ";
              const number = theme.fg("dim", `${index + 1}.`);
              const color = selected ? "success" : focused ? "accent" : "text";
              const label = theme.fg(color, option.label);
              const check = selected ? ` ${theme.fg("success", "✓")}` : "";
              return truncateToWidth(`${pointer} ${number} ${label}${check}`, leftWidth, "…");
            });
            const focused = question.options[progress.cursor];
            const rightLines = this.renderPreviewBox(
              focused?.preview,
              rightWidth,
              this.previewMaxLines(),
            );
            lines.push(...this.combinePanels(leftLines, leftWidth, rightLines, rightWidth));
          } else {
            for (let i = 0; i < question.options.length; i++) {
              const option = question.options[i]!;
              const focused = i === progress.cursor;
              const selected = progress.answer === option.label;
              const pointer = focused ? theme.fg("accent", "❯ ") : "  ";
              const color = selected ? "success" : focused ? "accent" : "text";
              const label = theme.fg(color, `${i + 1}. ${option.label}`);
              const check = selected ? ` ${theme.fg("success", "✓")}` : "";
              addWrappedWithPrefix(pointer, `${label}${check}`);
              if (option.description) {
                addWrappedWithPrefix("     ", theme.fg("muted", option.description));
              }
            }
            lines.push("");
            const focused = question.options[progress.cursor];
            lines.push(
              ...this.renderPreviewBox(focused?.preview, renderWidth, this.previewMaxLines()),
            );
          }

          lines.push("");
          if (this.editing === "notes") {
            addWrappedWithPrefix(" ", theme.fg("muted", "Notes:"));
            lines.push(...this.renderEditorLines(renderWidth));
          } else {
            const notes = progress.notes.trim();
            addWrappedWithPrefix(
              " ",
              notes
                ? `${theme.fg("muted", "Notes: ")}${theme.fg("text", notes)}`
                : theme.fg("dim", "Notes: press n to add notes"),
            );
          }

          footerParts.push("Enter to select", "n to add notes", "↑/↓ to navigate");
          if (!this.hideSubmitTab) footerParts.push("Tab/←→ to switch questions");
          footerParts.push("Esc to cancel");
        } else {
          for (let i = 0; i < items.length; i++) {
            const item = items[i]!;
            const focused = i === progress.cursor;
            const isOther = item.kind === "other";
            const pointer = focused ? theme.fg("accent", "❯ ") : "  ";
            if (isOther) {
              const otherValue = progress.otherValue.trim();
              const multiSelected = question.multiSelect && otherValue.length > 0;
              const singleSelected =
                !question.multiSelect &&
                Boolean(progress.answer) &&
                !question.options.some((option) => option.label === progress.answer);
              const selected = multiSelected || singleSelected;
              const editingOther = this.editing === "other";
              const color = focused || editingOther ? "accent" : selected ? "success" : "text";
              const checkbox = question.multiSelect
                ? `${theme.fg(selected ? "success" : "dim", selected ? "[x]" : "[ ]")} `
                : "";
              let text = `${i + 1}. ${item.label}`;
              if (singleSelected) text += ":";
              if (editingOther) text += " ✎";
              addWrappedWithPrefix(pointer, `${checkbox}${theme.fg(color, text)}`);
              const value = singleSelected ? progress.answer : multiSelected ? otherValue : undefined;
              if (value && !editingOther) {
                addWrappedWithPrefix("     ", theme.fg("muted", value));
              }
            } else {
              const option = item.option;
              const selected = question.multiSelect
                ? progress.multiSelected.has(option.label)
                : progress.answer === option.label;
              const color = selected ? "success" : focused ? "accent" : "text";
              if (question.multiSelect) {
                const checkbox = theme.fg(selected ? "success" : "dim", selected ? "[x]" : "[ ]");
                addWrappedWithPrefix(
                  pointer,
                  `${checkbox} ${theme.fg(color, `${i + 1}. ${option.label}`)}`,
                );
              } else {
                const check = selected ? ` ${theme.fg("success", "✓")}` : "";
                addWrappedWithPrefix(
                  pointer,
                  `${theme.fg(color, `${i + 1}. ${option.label}`)}${check}`,
                );
              }
              if (option.description) {
                addWrappedWithPrefix("     ", theme.fg("muted", option.description));
              }
            }
          }

          if (this.editing === "other") {
            lines.push("");
            addWrappedWithPrefix(" ", theme.fg("muted", "Your answer:"));
            lines.push(...this.renderEditorLines(renderWidth));
          }

          if (this.editing !== "none") {
            footerParts.push("Enter to submit", "Esc to go back");
          } else if (question.multiSelect) {
            footerParts.push("Space to toggle", "Enter to confirm", "↑/↓ to navigate");
            if (!this.hideSubmitTab) footerParts.push("Tab/←→ to switch questions");
            footerParts.push("Esc to cancel");
          } else {
            footerParts.push("Enter to select", "↑/↓ to navigate");
            if (!this.hideSubmitTab) footerParts.push("Tab/←→ to switch questions");
            footerParts.push("Esc to cancel");
          }
        }
      }
    }

    lines.push("");
    addWrappedWithPrefix(" ", theme.fg("dim", footerParts.join(" · ")));
    lines.push(theme.fg("accent", "─".repeat(renderWidth)));

    this.cachedWidth = width;
    this.cachedLines = lines;
    return lines;
  }
}

export async function askUserQuestionsTui(
  ctx: { ui: ExtensionUIContext },
  questions: Question[],
  signal?: AbortSignal,
): Promise<AskAnswersResult> {
  if (signal?.aborted) return { answers: {}, cancelled: true };

  let component: AskUserQuestionComponent | undefined;
  const onAbort = (): void => {
    component?.cancel();
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    return await ctx.ui.custom<AskAnswersResult>(
      (tui, theme, keybindings, done) => {
        let finished = false;
        const finish = (result: AskAnswersResult): void => {
          if (finished) return;
          finished = true;
          done(result);
        };
        component = new AskUserQuestionComponent({
          tui,
          theme,
          keybindings,
          questions,
          finish,
        });
        if (signal?.aborted) queueMicrotask(() => component?.cancel());
        return component;
      },
      {
        blocked: { kind: "question", message: "Waiting for your answers" },
      },
    );
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
}

/** Graceful fallback for dialog-capable non-TUI modes (RPC). */
export async function askUserQuestionsFallback(
  ui: ExtensionUIContext,
  questions: Question[],
  signal?: AbortSignal,
): Promise<AskAnswersResult> {
  const options = signal ? { signal } : undefined;
  const answers: Record<string, string> = {};

  for (const question of questions) {
    if (signal?.aborted) return { answers: {}, cancelled: true };

    if (question.multiSelect) {
      const selected = new Set<string>();
      let other = "";
      for (;;) {
        const entries: Array<{ kind: "option"; label: string } | { kind: "other" } | { kind: "done" }> = [
          ...question.options.map((option) => ({
            kind: "option" as const,
            label: option.label,
          })),
          { kind: "other" as const },
          { kind: "done" as const },
        ];
        const labels = entries.map((entry, index) => {
          if (entry.kind === "done") return "Done";
          if (entry.kind === "other") {
            return `${other ? "[x]" : "[ ]"} ${index + 1}. Other${other ? `: ${other}` : ""}`;
          }
          return `${selected.has(entry.label) ? "[x]" : "[ ]"} ${index + 1}. ${entry.label}`;
        });
        const choice = await ui.select(
          `${question.header}: ${question.question} (select all that apply)`,
          labels,
          options,
        );
        if (choice === undefined) return { answers: {}, cancelled: true };
        const entry = entries[labels.indexOf(choice)];
        if (!entry || entry.kind === "done") break;
        if (entry.kind === "option") {
          if (selected.has(entry.label)) selected.delete(entry.label);
          else selected.add(entry.label);
          continue;
        }
        const custom = await ui.input(question.question, "Other (leave empty to clear)", options);
        if (custom === undefined) return { answers: {}, cancelled: true };
        other = custom.trim();
      }
      const values: string[] = [];
      for (const option of question.options) {
        if (selected.has(option.label)) values.push(option.label);
      }
      if (other) values.push(other);
      answers[question.question] = values.length > 0 ? values.join(", ") : "(no response)";
      continue;
    }

    const optionLabels = question.options.map((option, index) => `${index + 1}. ${option.label}`);
    const labels = [...optionLabels, `${question.options.length + 1}. Other`];
    const choice = await ui.select(`${question.header}: ${question.question}`, labels, options);
    if (choice === undefined) return { answers: {}, cancelled: true };
    const index = labels.indexOf(choice);
    const option = question.options[index];
    if (option) {
      answers[question.question] = option.label;
      continue;
    }
    const custom = await ui.input(question.question, "Type something.", options);
    if (custom === undefined) return { answers: {}, cancelled: true };
    answers[question.question] = custom.trim() || "(no response)";
  }

  return { answers, cancelled: false };
}
