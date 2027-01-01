/**
 * Claude Code style renderers for `TodoWrite`.
 *
 * Calls render as `● TodoWrite(N tasks)`; results render as a Claude Code
 * task list with status glyphs (completed / in progress / pending), matching
 * the persistent todo widget and Claude Code's `TaskListV2` rows.
 */

import type { Component } from "@earendil-works/pi-tui";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { plural } from "../../shared/text.ts";
import { getResultComponent } from "../tool-style/components.ts";
import { memoBy, themeKey } from "../tool-style/memo.ts";
import {
  collapseSpec,
  pendingOrError,
  resultGutter,
  setCallLines,
} from "../tool-style/render-kit.ts";
import type { RenderContext, RenderOptions, RenderResult } from "../tool-style/types.ts";
import type { TodoWriteDetails } from "./types.ts";
import { formatTodoRow, formatTodoSummary } from "./widget.ts";

function formatCallArgs(rawArgs: unknown): string | null {
  if (!rawArgs || typeof rawArgs !== "object") return null;
  const todos = (rawArgs as { todos?: unknown }).todos;
  if (todos === undefined) return "...";
  if (!Array.isArray(todos)) return null;
  return `${todos.length} ${plural(todos.length, "task")}`;
}

export function renderTodoWriteCall(
  rawArgs: unknown,
  theme: Theme,
  context: RenderContext,
): Component {
  const argsText = formatCallArgs(rawArgs);
  return setCallLines(context, theme, "TodoWrite", argsText ?? theme.fg("error", "[invalid arg]"));
}

function buildTodoResultLines(todos: TodoWriteDetails["newTodos"], theme: Theme): string[] {
  if (todos.length === 0) return [theme.fg("dim", "(No todos)")];
  const lines = [formatTodoSummary(todos, theme)];
  for (const todo of todos) lines.push(formatTodoRow(todo, theme));
  return lines;
}

export function renderTodoWriteResult(
  result: RenderResult,
  options: RenderOptions,
  theme: Theme,
  context: RenderContext,
): Component {
  const component = getResultComponent(context);
  const gutter = resultGutter(theme);
  const pending = pendingOrError(component, result, options, theme, context, gutter);
  if (pending) return pending;

  const details = result.details as TodoWriteDetails | undefined;
  const todos = Array.isArray(details?.newTodos) ? details.newTodos : [];
  const lines = memoBy(
    context.state,
    "todoResultLines",
    [todos, themeKey(theme)],
    () => buildTodoResultLines(todos, theme),
  );
  component.setLines(
    lines,
    gutter,
    options.expanded ? undefined : collapseSpec(theme, 1, 0, 8, "line"),
  );
  return component;
}
