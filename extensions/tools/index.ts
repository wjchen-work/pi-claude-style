/**
 * Tools and tool rendering registered by pi-claude-style.
 *
 * Role-based entry point: `registerTool` / `registerToolRenderer` providers
 * live under this directory. The background task framework and `local_bash`
 * task type live in `./tasks/`; `AskUserQuestion`, `TodoWrite` and `WebFetch`
 * live in `./ask-user-question/`, `./todo-write/` and `./web-fetch/`; tool
 * call/result styling lives in `./tool-style/`.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerAskUserQuestion } from "./ask-user-question/index.ts";
import { registerTasks } from "./tasks/index.ts";
import { registerTodoWrite } from "./todo-write/index.ts";
import { registerToolStyle } from "./tool-style/index.ts";
import { registerWebFetch } from "./web-fetch/index.ts";

export function registerTools(pi: ExtensionAPI): void {
  registerTasks(pi);
  registerAskUserQuestion(pi);
  registerTodoWrite(pi);
  registerWebFetch(pi);
  registerToolStyle(pi);
}
