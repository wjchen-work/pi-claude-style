/**
 * Types shared by the `TodoWrite` tool, its branch-aware store, renderers and
 * session widget. Mirrors Claude Code's `utils/todo/types.ts` and
 * `TodoWriteTool` output schema.
 */

export type TodoStatus = "pending" | "in_progress" | "completed";

export interface TodoItem {
  /** Imperative description of the task (e.g. "Run tests"). */
  content: string;
  status: TodoStatus;
  /** Present continuous form shown while the task is in progress. */
  activeForm: string;
}

export interface TodoWriteDetails {
  oldTodos: TodoItem[];
  newTodos: TodoItem[];
}
