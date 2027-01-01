/**
 * Claude Code style background task framework for pi.
 *
 * Mirrors Claude Code's task layer: `TaskManager` owns task ids, state
 * persistence, completion notifications, waiting/stopping and session-branch
 * rebuild; task types plug in as `TaskImplementation`s. `local_bash` (the
 * background-capable bash tool) is the first task type.
 *
 * Replaces pi's built-in `bash` tool with one that supports
 * `run_in_background`, moves foreground commands to the background on
 * timeout/Ctrl+Shift+B instead of killing them, and adds `TaskOutput` /
 * `TaskStop` / `/tasks`. Background tasks notify the model with a plain-text
 * message when they finish (or stall on an interactive prompt).
 *
 * Tasks are session-scoped: `session_shutdown` kills every remaining process
 * tree, and task state is reconstructed from the active session branch.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { plural } from "../shared/text.ts";
import { registerTasksCommands } from "./command.ts";
import { LocalShellTasks } from "./local-shell/index.ts";
import { registerBashTool } from "./local-shell/bash-tool.ts";
import { TaskManager } from "./manager.ts";
import {
  LEGACY_TASK_NOTIFICATION_TYPE,
  renderTaskNotification,
  TASK_NOTIFICATION_TYPE,
} from "./messages.ts";
import { registerTaskTools } from "./tools.ts";

export function registerTasks(pi: ExtensionAPI): void {
  const manager = new TaskManager(pi);
  const localShell = new LocalShellTasks(manager);
  manager.registerImplementation(localShell);

  pi.registerMessageRenderer(TASK_NOTIFICATION_TYPE, renderTaskNotification);
  pi.registerMessageRenderer(LEGACY_TASK_NOTIFICATION_TYPE, renderTaskNotification);

  pi.registerShortcut("ctrl+shift+b", {
    description: "Move running foreground bash command(s) to the background",
    handler: (ctx) => {
      const count = localShell.backgroundAllForeground();
      if (count > 0) {
        ctx.ui.notify(`Moved ${count} ${plural(count, "command")} to the background`, "info");
      } else {
        ctx.ui.notify("No foreground command to background", "info");
      }
    },
  });

  pi.on("session_start", (_event, ctx) => {
    manager.setUiContext(ctx);
    manager.rebuildFromBranch(ctx);
  });
  pi.on("session_tree", (_event, ctx) => {
    manager.setUiContext(ctx);
    manager.rebuildFromBranch(ctx);
  });
  pi.on("session_shutdown", async () => {
    await manager.shutdown();
  });

  registerBashTool(pi, manager, localShell);
  registerTaskTools(pi, manager);
  registerTasksCommands(pi, manager);
}
