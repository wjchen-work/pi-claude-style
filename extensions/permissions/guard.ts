/**
 * `tool_call` guard implementing the permission modes.
 *
 * Strictly adapted from Claude Code's bash permission flow: read-only commands
 * are auto-allowed, mutating/dangerous commands require confirmation, and
 * `accept-edits` auto-allows Claude Code's filesystem command allowlist. The
 * guard runs on `tool_call` (pi's public extension point) so it covers pi's
 * built-in `bash`/`powershell` tools as well as this package's `local_bash`
 * replacement, and also adds per-domain confirmation for `WebFetch`.
 */

import type {
  ExtensionContext,
  ToolCallEvent,
  ToolCallEventResult,
} from "@earendil-works/pi-coding-agent";
import { isToolCallEventType } from "@earendil-works/pi-coding-agent";
import { isPreapprovedHost } from "../tools/web-fetch/preapproved.ts";
import { classifyShellCommand, type ShellClassification } from "./classify.ts";
import type { PermissionMode, PermissionRuntime } from "./runtime.ts";

const BLOCKED_BY_DECLINE = "User declined to run this command (blocked by pi-claude-style permission guard).";

function canConfirm(ctx: ExtensionContext): boolean {
  return ctx.hasUI && typeof ctx.ui.confirm === "function";
}

function formatConfirmationMessage(
  command: string,
  classification: ShellClassification,
  mode: PermissionMode,
  cwd: string,
): string {
  const lines = [command, "", `Permission mode: ${mode}`, `cwd: ${cwd}`];
  if (!classification.readOnly && classification.readOnlyReason) {
    lines.push(`Not read-only: ${classification.readOnlyReason}`);
  }
  if (classification.warnings.length > 0) {
    lines.push("", ...classification.warnings);
  }
  lines.push("", "Approving remembers this exact command for the rest of this session.");
  lines.push("Run /permissions to change mode.");
  return lines.join("\n");
}

async function confirmShellCommand(
  command: string,
  classification: ShellClassification,
  mode: PermissionMode,
  ctx: ExtensionContext,
  runtime: PermissionRuntime,
): Promise<ToolCallEventResult | undefined> {
  if (!canConfirm(ctx)) {
    // `ask` is the default mode: without a dialog UI fall back to pi's default
    // behavior so print/JSON runs keep working. Explicit restrictive modes
    // fail closed when they need a confirmation they cannot show.
    if (mode === "ask") return undefined;
    return {
      block: true,
      reason: `Permission mode "${mode}" requires confirmation for this command, but no dialog UI is available. Run /permissions ask to use pi's default behavior or /permissions bypass to disable checks.`,
    };
  }

  const title =
    classification.warnings.length > 0 ? "Allow potentially destructive command?" : "Allow command?";
  const message = formatConfirmationMessage(command, classification, mode, ctx.cwd);
  let allowed = false;
  try {
    allowed = await ctx.ui.confirm(title, message);
  } catch {
    if (mode === "ask") return undefined;
    return { block: true, reason: `Permission confirmation failed to open in "${mode}" mode; command blocked.` };
  }
  if (allowed) {
    runtime.approvedCommands.add(command.trim());
    return undefined;
  }
  return { block: true, reason: BLOCKED_BY_DECLINE };
}

async function guardShellCommand(
  command: string,
  ctx: ExtensionContext,
  runtime: PermissionRuntime,
): Promise<ToolCallEventResult | undefined> {
  const mode = runtime.store.getMode();
  if (mode === "bypass") return undefined;

  const classification = classifyShellCommand(command, ctx.cwd);

  if (mode === "read-only") {
    if (classification.readOnly && classification.warnings.length === 0) return undefined;
    const reason = classification.readOnly
      ? classification.warnings.join("; ")
      : (classification.readOnlyReason ?? "command is not read-only");
    return {
      block: true,
      reason: `Blocked by read-only permission mode: ${reason}. Run /permissions ask to allow commands that modify files.`,
    };
  }

  let needsConfirmation: boolean;
  if (mode === "ask") {
    needsConfirmation = !classification.readOnly || classification.warnings.length > 0;
  } else {
    // accept-edits: allow read-only commands and plain filesystem edits, but
    // confirm anything else or anything with destructive/path warnings.
    needsConfirmation =
      classification.warnings.length > 0 ||
      (!classification.readOnly && !classification.filesystemEditOnly);
  }

  if (!needsConfirmation) return undefined;
  if (runtime.approvedCommands.has(command.trim())) return undefined;
  return confirmShellCommand(command, classification, mode, ctx, runtime);
}

function isPreapprovedUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return isPreapprovedHost(parsed.hostname, parsed.pathname);
  } catch {
    return false;
  }
}

async function guardWebFetch(
  url: string,
  ctx: ExtensionContext,
  runtime: PermissionRuntime,
): Promise<ToolCallEventResult | undefined> {
  const mode = runtime.store.getMode();
  // WebFetch is read-only: read-only mode allows it, bypass skips prompts.
  if (mode === "read-only" || mode === "bypass") return undefined;

  let hostname: string;
  try {
    hostname = new URL(url).hostname.toLowerCase();
  } catch {
    return undefined;
  }
  if (!hostname || isPreapprovedUrl(url)) return undefined;
  if (runtime.approvedFetchHosts.has(hostname)) return undefined;
  if (!canConfirm(ctx)) return undefined;

  let allowed = false;
  try {
    allowed = await ctx.ui.confirm(
      `Allow WebFetch access to ${hostname}?`,
      `URL: ${url}\n\nThis domain is not preapproved. Approving allows WebFetch to access ${hostname} for the rest of this session.\n\nRun /permissions to change mode.`,
    );
  } catch {
    return undefined;
  }
  if (!allowed) {
    return { block: true, reason: `User declined WebFetch access to ${hostname}.` };
  }
  runtime.approvedFetchHosts.add(hostname);
  return undefined;
}

/** Main `tool_call` handler for the permission guard. */
export async function guardToolCall(
  event: ToolCallEvent,
  ctx: ExtensionContext,
  runtime: PermissionRuntime,
): Promise<ToolCallEventResult | undefined> {
  if (isToolCallEventType("bash", event) || isToolCallEventType("powershell", event)) {
    const command = event.input.command;
    if (typeof command !== "string" || !command.trim()) return undefined;
    return guardShellCommand(command, ctx, runtime);
  }

  if (event.toolName === "WebFetch") {
    const url = (event.input as Record<string, unknown>).url;
    if (typeof url === "string" && url.trim()) {
      return guardWebFetch(url, ctx, runtime);
    }
  }

  return undefined;
}
