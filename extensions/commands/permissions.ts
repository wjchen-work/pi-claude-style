/**
 * Claude Code style `/permissions` command for the shell permission guard.
 *
 * Mirrors Claude Code's permission-mode switching: `/permissions` without
 * arguments opens a mode selector in the TUI (or prints status in other
 * modes), `/permissions <mode>` sets the session mode and persists it on the
 * active session branch. The guard itself lives in `extensions/permissions/`.
 */

import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import {
  getPermissionRuntime,
  parsePermissionMode,
  PERMISSION_MODES,
  PERMISSION_MODE_INFO,
  type PermissionMode,
} from "../permissions/runtime.ts";

function modeLabel(mode: PermissionMode): string {
  return `${mode} — ${PERMISSION_MODE_INFO[mode].description}`;
}

export function registerPermissionsCommand(pi: ExtensionAPI): void {
  const applyMode = (mode: PermissionMode, ctx: ExtensionCommandContext): void => {
    const runtime = getPermissionRuntime(pi);
    runtime.setMode(mode, ctx);
    ctx.ui.notify(`Permission mode: ${modeLabel(mode)}`, "info");
  };

  pi.registerCommand("permissions", {
    description: "Show or change the shell permission mode (ask | read-only | accept-edits | bypass)",
    handler: async (args: string, ctx: ExtensionCommandContext): Promise<void> => {
      const runtime = getPermissionRuntime(pi);
      const action = args.trim().split(/\s+/).filter(Boolean)[0]?.toLowerCase();

      if (action === "status") {
        ctx.ui.notify(`Permission mode: ${modeLabel(runtime.store.getMode())}`, "info");
        return;
      }

      if (action) {
        const mode = parsePermissionMode(action);
        if (!mode) {
          ctx.ui.notify(
            `Unknown permission mode "${action}". Usage: /permissions [ask|read-only|accept-edits|bypass]`,
            "warning",
          );
          return;
        }
        applyMode(mode, ctx);
        return;
      }

      if (ctx.hasUI && ctx.mode === "tui") {
        const current = runtime.store.getMode();
        const labels = PERMISSION_MODES.map(
          (mode) => `${modeLabel(mode)}${mode === current ? " (current)" : ""}`,
        );
        const choice = await ctx.ui.select("Permission mode", labels);
        if (!choice) return;
        const index = labels.indexOf(choice);
        const mode = PERMISSION_MODES[index];
        if (!mode) return;
        applyMode(mode, ctx);
        return;
      }

      ctx.ui.notify(
        `Permission mode: ${modeLabel(runtime.store.getMode())}\nUsage: /permissions [ask|read-only|accept-edits|bypass]`,
        "info",
      );
    },
  });
}
