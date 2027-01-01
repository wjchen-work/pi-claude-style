/**
 * Claude Code style `TodoWrite` tool.
 *
 * Mirrors Claude Code's `TodoWriteTool`: the model submits the complete todo
 * list (`content`, `status`, `activeForm`); all-completed lists clear the
 * stored state. The tool result carries `oldTodos` / `newTodos` so the active
 * session branch can rebuild state after `/tree`, resume or reload.
 */

import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  TODO_WRITE_DESCRIPTION,
  TODO_WRITE_PROMPT,
  TODO_WRITE_PROMPT_GUIDELINES,
  TODO_WRITE_PROMPT_SNIPPET,
  TODO_WRITE_TOOL_NAME,
} from "./prompt.ts";
import { renderTodoWriteCall, renderTodoWriteResult } from "./rendering.ts";
import { cloneTodos, type TodoStore } from "./store.ts";
import type { TodoItem, TodoStatus, TodoWriteDetails } from "./types.ts";
import { syncTodoWidget } from "./widget.ts";

const VALID_STATUSES = new Set<TodoStatus>(["pending", "in_progress", "completed"]);

const todoItemSchema = Type.Object({
  content: Type.String({
    minLength: 1,
    description:
      'The imperative form describing what needs to be done (e.g., "Run tests", "Build the project")',
  }),
  status: Type.Union(
    [Type.Literal("pending"), Type.Literal("in_progress"), Type.Literal("completed")],
    {
      description:
        "Task status: pending (not started), in_progress (currently working on, one at a time), or completed (finished successfully)",
    },
  ),
  activeForm: Type.String({
    minLength: 1,
    description:
      'The present continuous form shown while the task is in progress (e.g., "Running tests", "Building the project")',
  }),
});

const todoWriteSchema = Type.Object({
  todos: Type.Array(todoItemSchema, { description: "The updated todo list" }),
});

/** Model-facing success text from Claude Code's `TodoWriteTool.mapToolResultToToolResultBlockParam`. */
const TODO_WRITE_SUCCESS_TEXT =
  "Todos have been modified successfully. Ensure that you continue to use the todo list to track your progress. Please proceed with the current tasks if applicable";

function validateTodos(raw: unknown): TodoItem[] | string {
  if (!Array.isArray(raw)) return "todos must be an array";
  const todos: TodoItem[] = [];
  for (let i = 0; i < raw.length; i++) {
    const entry = raw[i];
    if (!entry || typeof entry !== "object") return `todos[${i}] must be an object`;
    const item = entry as Record<string, unknown>;
    const content = item.content;
    const activeForm = item.activeForm;
    const status = item.status;
    if (typeof content !== "string" || !content.trim()) {
      return `todos[${i}].content must be a non-empty string`;
    }
    if (typeof activeForm !== "string" || !activeForm.trim()) {
      return `todos[${i}].activeForm must be a non-empty string`;
    }
    if (typeof status !== "string" || !VALID_STATUSES.has(status as TodoStatus)) {
      return `todos[${i}].status must be one of: pending, in_progress, completed`;
    }
    todos.push({ content, status: status as TodoStatus, activeForm });
  }
  return todos;
}

export function registerTodoWriteTool(pi: ExtensionAPI, store: TodoStore): void {
  pi.registerTool<typeof todoWriteSchema, TodoWriteDetails>({
    name: TODO_WRITE_TOOL_NAME,
    label: "TodoWrite",
    description: `${TODO_WRITE_DESCRIPTION}\n\n${TODO_WRITE_PROMPT}`,
    promptSnippet: TODO_WRITE_PROMPT_SNIPPET,
    promptGuidelines: TODO_WRITE_PROMPT_GUIDELINES,
    parameters: todoWriteSchema,
    renderShell: "self",
    executionMode: "sequential",
    constrainedSampling: { type: "json_schema", strict: "prefer" },

    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const rawTodos = (params as { todos?: unknown } | undefined)?.todos;
      const validated = validateTodos(rawTodos);
      if (typeof validated === "string") {
        const current = cloneTodos(store.getTodos());
        return {
          content: [{ type: "text", text: `Error: ${validated}` }],
          details: { oldTodos: current, newTodos: current },
          isError: true,
        };
      }

      const details = store.apply(validated);
      syncTodoWidget(ctx, store.getTodos());
      return {
        content: [{ type: "text", text: TODO_WRITE_SUCCESS_TEXT }],
        details,
      };
    },

    renderCall(args, theme, context) {
      return renderTodoWriteCall(args, theme, context);
    },

    renderResult(result, options, theme, context) {
      return renderTodoWriteResult(result, options, theme, context);
    },
  });
}
