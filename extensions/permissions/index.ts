/**
 * Permission and read-only guard for shell tool calls.
 *
 * Registers the `tool_call` hook that enforces the session permission mode
 * (see `/permissions` in `extensions/commands/permissions.ts`). State is
 * branch-aware and cleaned up on `session_shutdown`, so `/reload` does not
 * duplicate handlers or leak approved WebFetch hosts/commands.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { guardToolCall } from "./guard.ts";
import { getPermissionRuntime, syncPermissionStatus } from "./runtime.ts";

export function registerPermissions(pi: ExtensionAPI): void {
  const runtime = getPermissionRuntime(pi);

  pi.on("session_start", (_event, ctx) => {
    runtime.approvedFetchHosts.clear();
    runtime.approvedCommands.clear();
    runtime.store.rebuild(ctx);
    syncPermissionStatus(ctx, runtime.store.getMode());
  });
  pi.on("session_tree", (_event, ctx) => {
    runtime.approvedFetchHosts.clear();
    runtime.approvedCommands.clear();
    runtime.store.rebuild(ctx);
    syncPermissionStatus(ctx, runtime.store.getMode());
  });
  pi.on("session_shutdown", (_event, ctx) => {
    runtime.store.reset();
    runtime.approvedFetchHosts.clear();
    runtime.approvedCommands.clear();
    syncPermissionStatus(ctx, "ask");
  });

  pi.on("tool_call", (event, ctx) => guardToolCall(event, ctx, runtime));
}
