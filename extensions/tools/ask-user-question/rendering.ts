/**
 * Claude Code style renderers for `AskUserQuestion`.
 *
 * The call row summarizes the questions; the result block mirrors Claude
 * Code's `AskUserQuestionResultMessage`: `User answered Claude's questions:`
 * followed by `· question → answer` lines in muted text, or a warning when
 * the user declined to answer.
 */

import type { Component } from "@earendil-works/pi-tui";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { plural } from "../../shared/text.ts";
import { getResultComponent } from "../tool-style/components.ts";
import {
  COLLAPSED_OUTPUT_LINES,
  collapseSpec,
  pendingOrError,
  resultGutter,
  setCallLines,
} from "../tool-style/render-kit.ts";
import type { RenderContext, RenderOptions, RenderResult } from "../tool-style/types.ts";
import type { AskUserQuestionDetails } from "./types.ts";

function formatCallArgs(rawArgs: unknown): string | null {
  if (!rawArgs || typeof rawArgs !== "object") return null;
  const questions = (rawArgs as { questions?: unknown }).questions;
  if (!Array.isArray(questions)) return null;
  if (questions.length === 0) return "0 questions";
  if (questions.length === 1) {
    const first = questions[0] as { question?: unknown } | undefined;
    return typeof first?.question === "string" ? first.question : "...";
  }
  const headers = questions
    .map((entry) => {
      const question = entry as { header?: unknown } | undefined;
      return typeof question?.header === "string" && question.header.trim()
        ? question.header.trim()
        : undefined;
    })
    .filter((header): header is string => Boolean(header));
  const count = `${questions.length} ${plural(questions.length, "question")}`;
  return headers.length > 0 ? `${count} (${headers.join(", ")})` : count;
}

export function renderAskUserQuestionCall(
  rawArgs: unknown,
  theme: Theme,
  context: RenderContext,
): Component {
  const argsText = formatCallArgs(rawArgs);
  return setCallLines(
    context,
    theme,
    "AskUserQuestion",
    argsText ?? theme.fg("error", "[invalid arg]"),
  );
}

export function renderAskUserQuestionResult(
  result: RenderResult,
  options: RenderOptions,
  theme: Theme,
  context: RenderContext,
): Component {
  const component = getResultComponent(context);
  const gutter = resultGutter(theme);
  const pending = pendingOrError(
    component,
    result,
    options,
    theme,
    context,
    gutter,
    "Waiting for your answer…",
  );
  if (pending) return pending;

  const details = result.details as AskUserQuestionDetails | undefined;
  if (details?.cancelled) {
    component.setLines([theme.fg("warning", "User declined to answer questions")], gutter);
    return component;
  }

  const entries = Object.entries(details?.answers ?? {});
  const lines: string[] = [theme.fg("toolOutput", "User answered Claude's questions:")];
  if (entries.length === 0) {
    lines.push(theme.fg("dim", "(No answers)"));
  } else {
    for (const [questionText, answer] of entries) {
      lines.push(theme.fg("muted", `· ${questionText} → ${answer}`));
    }
  }
  component.setLines(
    lines,
    gutter,
    options.expanded ? undefined : collapseSpec(theme, 1, 0, COLLAPSED_OUTPUT_LINES, "line"),
  );
  return component;
}
