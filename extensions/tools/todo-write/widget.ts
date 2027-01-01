/**
 * Todo progress widget for the TUI, mirroring Claude Code's `TaskListV2`
 * rows: status glyph (completed/pending/in-progress), dim strikethrough for
 * completed items, bold accent for the active item, plus a compact summary.
 *
 * The widget lives above the editor while the list has active items and is
 * cleared once every task completes or the session shuts down.
 */

import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { safeSetWidget } from "../../shared/ui.ts";
import { plural } from "../../shared/text.ts";
import type { TodoItem } from "./types.ts";

export const TODO_WIDGET_KEY = "claude-todos";

const MAX_VISIBLE_TASKS = 8;

export function todoStatusCounts(todos: readonly TodoItem[]): {
  done: number;
  active: number;
  pending: number;
} {
  let done = 0;
  let active = 0;
  let pending = 0;
  for (const todo of todos) {
    if (todo.status === "completed") done++;
    else if (todo.status === "in_progress") active++;
    else pending++;
  }
  return { done, active, pending };
}

/** One task row shared by the widget and the tool result renderer. */
export function formatTodoRow(todo: TodoItem, theme: Theme): string {
  const content = todo.content;
  switch (todo.status) {
    case "completed":
      return `${theme.fg("success", "✓")} ${theme.fg("dim", theme.strikethrough(content))}`;
    case "in_progress":
      return `${theme.fg("accent", "■")} ${theme.bold(content)}`;
    case "pending":
      return `${theme.fg("muted", "□")} ${content}`;
  }
}

/** Summary line like `4 tasks (1 done, 1 in progress, 2 open)`. */
export function formatTodoSummary(todos: readonly TodoItem[], theme: Theme): string {
  const { done, active, pending } = todoStatusCounts(todos);
  const details = [`${done} done`];
  if (active > 0) details.push(`${active} in progress`);
  details.push(`${pending} open`);
  return theme.fg(
    "muted",
    `${todos.length} ${plural(todos.length, "task")} (${details.join(", ")})`,
  );
}

export function todoWidgetLines(todos: readonly TodoItem[], theme: Theme): string[] {
  if (todos.length === 0) return [];
  const lines: string[] = [formatTodoSummary(todos, theme)];
  const visible = todos.slice(0, MAX_VISIBLE_TASKS);
  for (const todo of visible) {
    lines.push(formatTodoRow(todo, theme));
    if (todo.status === "in_progress" && todo.activeForm !== todo.content) {
      lines.push(`  ${theme.fg("dim", `${todo.activeForm}…`)}`);
    }
  }
  const hidden = todos.length - visible.length;
  if (hidden > 0) {
    lines.push(theme.fg("dim", `… +${hidden} more ${plural(hidden, "task")}`));
  }
  return lines;
}

/** Refresh (or clear) the todo widget for the given context. */
export function syncTodoWidget(
  ctx: ExtensionContext | undefined,
  todos: readonly TodoItem[],
): void {
  if (!ctx) return;
  let lines: string[] | undefined;
  try {
    lines = todos.length > 0 ? todoWidgetLines(todos, ctx.ui.theme) : undefined;
  } catch {
    // Theme/UI may be unavailable in non-interactive modes or stale contexts.
    lines = undefined;
  }
  safeSetWidget(ctx, TODO_WIDGET_KEY, lines);
}
