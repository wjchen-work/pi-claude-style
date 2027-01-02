/**
 * Permission mode state shared by the permission guard and `/permissions`.
 *
 * The mode is session-scoped and branch-aware: every change is persisted with
 * `pi.appendEntry()` (a custom entry that never reaches the model), and state
 * is rebuilt from the active branch on `session_start` / `session_tree`, so
 * `/tree`, resume and reload restore the mode that was active on that branch.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { safeSetStatus } from "../shared/ui.ts";

export type PermissionMode = "ask" | "read-only" | "accept-edits" | "bypass";

export const PERMISSION_MODES: readonly PermissionMode[] = [
  "ask",
  "read-only",
  "accept-edits",
  "bypass",
];

export const PERMISSION_MODE_ENTRY_TYPE = "pi-claude-style.permission-mode";
const PERMISSION_STATUS_KEY = "permissions";

export const PERMISSION_MODE_INFO: Record<PermissionMode, { description: string }> = {
  ask: { description: "Confirm shell commands that are not read-only" },
  "read-only": { description: "Block shell commands that are not read-only" },
  "accept-edits": { description: "Allow filesystem edits, confirm everything else" },
  bypass: { description: "Allow all shell commands without confirmation" },
};

export function isPermissionMode(value: unknown): value is PermissionMode {
  return typeof value === "string" && (PERMISSION_MODES as readonly string[]).includes(value);
}

/** Map user-facing aliases to a permission mode. */
export function parsePermissionMode(value: string): PermissionMode | undefined {
  switch (value.trim().toLowerCase()) {
    case "ask":
    case "default":
      return "ask";
    case "read-only":
    case "readonly":
    case "ro":
    case "plan":
      return "read-only";
    case "accept-edits":
    case "accept":
    case "edits":
      return "accept-edits";
    case "bypass":
    case "off":
    case "none":
      return "bypass";
    default:
      return undefined;
  }
}

export class PermissionStore {
  private mode: PermissionMode = "ask";

  getMode(): PermissionMode {
    return this.mode;
  }

  setMode(mode: PermissionMode): void {
    this.mode = mode;
  }

  /** Rebuild the mode from the active session branch's mode entries. */
  rebuild(ctx: ExtensionContext): void {
    this.mode = "ask";
    for (const entry of ctx.sessionManager.getBranch()) {
      if (entry.type !== "custom" || entry.customType !== PERMISSION_MODE_ENTRY_TYPE) continue;
      const data = entry.data as { mode?: unknown } | undefined;
      if (isPermissionMode(data?.mode)) this.mode = data.mode;
    }
  }

  reset(): void {
    this.mode = "ask";
  }
}

export interface PermissionRuntime {
  store: PermissionStore;
  /** Non-preapproved WebFetch hosts approved during this session. */
  approvedFetchHosts: Set<string>;
  /** Exact shell commands approved during this session, keyed by trimmed command text. */
  approvedCommands: Set<string>;
  /** Set the mode, persist it to the session and update the footer status. */
  setMode(mode: PermissionMode, ctx: ExtensionContext): void;
}

let runtime: PermissionRuntime | undefined;

export function getPermissionRuntime(pi: ExtensionAPI): PermissionRuntime {
  if (!runtime) {
    const store = new PermissionStore();
    runtime = {
      store,
      approvedFetchHosts: new Set(),
      approvedCommands: new Set(),
      setMode(mode, ctx) {
        store.setMode(mode);
        try {
          pi.appendEntry(PERMISSION_MODE_ENTRY_TYPE, { mode });
        } catch {
          // Print/single-shot contexts may not have a session bound; mode still applies in memory.
        }
        syncPermissionStatus(ctx, mode);
      },
    };
  }
  return runtime;
}

/** Show the mode in the footer status bar unless it is the default `ask`. */
export function syncPermissionStatus(ctx: ExtensionContext | undefined, mode: PermissionMode): void {
  safeSetStatus(ctx, PERMISSION_STATUS_KEY, mode === "ask" ? undefined : `permissions: ${mode}`);
}
