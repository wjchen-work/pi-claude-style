/**
 * Wires the `TodoWrite` tool into pi.
 *
 * State follows pi's session tree: rebuilt from the active branch on
 * `session_start` / `session_tree`, and cleared on `session_shutdown` along
 * with the TUI todo widget.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { TodoStore } from "./store.ts";
import { registerTodoWriteTool } from "./tool.ts";
import { syncTodoWidget } from "./widget.ts";

export function registerTodoWrite(pi: ExtensionAPI): void {
  const store = new TodoStore();

  pi.on("session_start", (_event, ctx) => {
    store.rebuild(ctx);
    syncTodoWidget(ctx, store.getTodos());
  });
  pi.on("session_tree", (_event, ctx) => {
    store.rebuild(ctx);
    syncTodoWidget(ctx, store.getTodos());
  });
  pi.on("session_shutdown", (_event, ctx) => {
    // Clear our state and hide the widget for the closing session runtime.
    store.reset();
    syncTodoWidget(ctx, []);
  });

  registerTodoWriteTool(pi, store);
}
