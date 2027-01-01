/**
 * Tools and tool rendering registered by pi-claude-style.
 *
 * Role-based entry point: `registerTool` / `registerToolRenderer` providers
 * live under this directory. The background task framework and `local_bash`
 * task type live in `./tasks/`; tool call/result styling lives in
 * `./tool-style/`.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerTasks } from "./tasks/index.ts";
import { registerToolStyle } from "./tool-style/index.ts";

export function registerTools(pi: ExtensionAPI): void {
  registerTasks(pi);
  registerToolStyle(pi);
}
