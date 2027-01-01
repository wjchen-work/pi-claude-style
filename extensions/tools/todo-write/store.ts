/**
 * Branch-aware in-memory todo state for `TodoWrite`.
 *
 * Mirrors Claude Code's `AppState.todos` + session restore behavior: the
 * model's list is stored while it has active items; submitting a list where
 * every item is completed clears the stored list. State is rebuilt from the
 * active session branch (`getBranch()`) by replaying successful `TodoWrite`
 * results, so `/tree` navigation restores the list for that branch.
 */

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { TodoItem, TodoStatus, TodoWriteDetails } from "./types.ts";
import { TODO_WRITE_TOOL_NAME } from "./prompt.ts";

const VALID_STATUSES = new Set<TodoStatus>(["pending", "in_progress", "completed"]);

export function cloneTodos(todos: readonly TodoItem[]): TodoItem[] {
  return todos.map((todo) => ({
    content: todo.content,
    status: todo.status,
    activeForm: todo.activeForm,
  }));
}

/** Coerce persisted/unknown todo entries back into valid `TodoItem`s. */
function sanitizeTodos(value: unknown): TodoItem[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const todos: TodoItem[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") return undefined;
    const raw = entry as Record<string, unknown>;
    const content = typeof raw.content === "string" ? raw.content : undefined;
    const activeForm = typeof raw.activeForm === "string" ? raw.activeForm : undefined;
    const status =
      typeof raw.status === "string" && VALID_STATUSES.has(raw.status as TodoStatus)
        ? (raw.status as TodoStatus)
        : undefined;
    if (!content || !activeForm || !status) return undefined;
    todos.push({ content, status, activeForm });
  }
  return todos;
}

/** All-completed lists clear the stored state, matching Claude Code's TodoWrite. */
function storedTodos(submitted: readonly TodoItem[]): TodoItem[] {
  return submitted.every((todo) => todo.status === "completed") ? [] : cloneTodos(submitted);
}

export class TodoStore {
  private todos: TodoItem[] = [];

  /** Current active todo list (already cleared when the last task completed). */
  getTodos(): readonly TodoItem[] {
    return this.todos;
  }

  /**
   * Apply the model's updated list. Returns Claude Code's `oldTodos` /
   * `newTodos` details: `newTodos` is the submitted list (including completed
   * items), while the stored state clears once everything is completed.
   */
  apply(submitted: readonly TodoItem[]): TodoWriteDetails {
    const oldTodos = cloneTodos(this.todos);
    const newTodos = cloneTodos(submitted);
    this.todos = storedTodos(newTodos);
    return { oldTodos, newTodos };
  }

  /** Rebuild state from the active session branch's `TodoWrite` results. */
  rebuild(ctx: ExtensionContext): void {
    this.todos = [];
    for (const entry of ctx.sessionManager.getBranch()) {
      if (entry.type !== "message") continue;
      const message = entry.message;
      if (message.role !== "toolResult") continue;
      if (message.toolName !== TODO_WRITE_TOOL_NAME || message.isError) continue;
      const details = message.details as Partial<TodoWriteDetails> | undefined;
      const newTodos = sanitizeTodos(details?.newTodos);
      if (!newTodos) continue;
      this.todos = storedTodos(newTodos);
    }
  }

  /** Drop all state; called on session shutdown. */
  reset(): void {
    this.todos = [];
  }
}
