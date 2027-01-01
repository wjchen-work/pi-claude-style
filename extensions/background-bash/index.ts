/**
 * Claude Code style background bash support for pi.
 *
 * Replaces the built-in `bash` tool with a version that supports
 * `run_in_background`, moves foreground commands to the background on
 * timeout/interruption/Ctrl+B instead of killing them, and adds
 * `bash_output` / `bash_kill` / `/tasks`. Background tasks notify the model
 * with a `<task_notification>` message when they finish (or stall on an
 * interactive prompt), mirroring Claude Code.
 */

import {
  CustomEditor,
  type ExtensionAPI,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { matchesKey } from "@earendil-works/pi-tui";
import { registerBashTool } from "./bash-tool.ts";
import { BashTaskManager } from "./manager.ts";
import { renderTaskNotification, TASK_NOTIFICATION_TYPE } from "./messages.ts";
import { registerBackgroundTaskTools, registerTasksCommands } from "./task-tools.ts";

/**
 * Intercept Ctrl+B like Claude Code's `task:background` context binding: only
 * when a foreground command is running does Ctrl+B background it; otherwise
 * the key keeps its normal editor behavior (cursor left).
 */
function installBackgroundEditor(manager: BashTaskManager, ctx: ExtensionContext): void {
  if (ctx.mode !== "tui") return;
  try {
    ctx.ui.setEditorComponent((tui, theme, keybindings) => {
      const editor = new CustomEditor(tui, theme, keybindings);
      const originalHandleInput = editor.handleInput.bind(editor);
      editor.handleInput = (data: string) => {
        if (matchesKey(data, "ctrl+b") && manager.hasForegroundJobs()) {
          if (manager.backgroundAllForeground() > 0) return;
        }
        originalHandleInput(data);
      };
      return editor;
    });
  } catch {
    // No editable UI (e.g. non-TUI mode).
  }
}

export function registerBackgroundBash(pi: ExtensionAPI): void {
  const manager = new BashTaskManager(pi);

  pi.registerMessageRenderer(TASK_NOTIFICATION_TYPE, renderTaskNotification);

  pi.on("session_start", (_event, ctx) => {
    manager.resetSession();
    manager.restoreFromSession(ctx);
    manager.setUiContext(ctx);
    installBackgroundEditor(manager, ctx);
  });
  pi.on("session_shutdown", () => {
    manager.shutdown();
  });

  registerBashTool(pi, manager);
  registerBackgroundTaskTools(pi, manager);
  registerTasksCommands(pi, manager);
}
