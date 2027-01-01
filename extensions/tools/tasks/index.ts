/**
 * Background task tools and feature wiring.
 *
 * Mirrors Claude Code's task layer: `TaskManager` owns task ids, state
 * persistence, completion notifications, waiting/stopping and session-branch
 * rebuild; task types plug in as `TaskImplementation`s. `local_bash` (the
 * background-capable bash tool) is the first task type.
 *
 * Registers the task tools (`bash` replacement, `TaskOutput`, `TaskStop`),
 * the shared task notification renderer, `Ctrl+Shift+B` and session lifecycle
 * hooks. The `/tasks` command lives in `extensions/commands/tasks.ts` and
 * shares the same runtime.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { plural } from "../../shared/text.ts";
import { registerBashTool } from "./local-shell/bash-tool.ts";
import {
  LEGACY_TASK_NOTIFICATION_TYPE,
  renderTaskNotification,
  TASK_NOTIFICATION_TYPE,
} from "./messages.ts";
import { getTaskRuntime } from "./runtime.ts";
import { registerTaskTools } from "./tools.ts";

export function registerTasks(pi: ExtensionAPI): void {
  const { manager, localShell } = getTaskRuntime(pi);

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
}
