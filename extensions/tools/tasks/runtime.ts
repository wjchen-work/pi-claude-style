/**
 * Lazily created runtime shared by the background task tools and `/tasks`.
 *
 * The task manager and the `local_bash` implementation are one per extension
 * load. `/reload` re-imports extension modules (resetting this module-level
 * cache) while `session_shutdown` cleans up the previous runtime, so the
 * manager and its live shell jobs never get duplicated.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { LocalShellTasks } from "./local-shell/index.ts";
import { TaskManager } from "./manager.ts";

export interface TaskRuntime {
  manager: TaskManager;
  localShell: LocalShellTasks;
}

let runtime: TaskRuntime | undefined;

export function getTaskRuntime(pi: ExtensionAPI): TaskRuntime {
  if (!runtime) {
    const manager = new TaskManager(pi);
    const localShell = new LocalShellTasks(manager);
    manager.registerImplementation(localShell);
    runtime = { manager, localShell };
  }
  return runtime;
}
