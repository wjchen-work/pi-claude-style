/**
 * Claude Code style tool rendering for pi.
 *
 * Pi wraps tool rows in a `Box` whose background color signals the execution
 * state (`toolPendingBg` / `toolSuccessBg` / `toolErrorBg`). This module
 * installs a global tool renderer resolver so every tool row — pi's built-in
 * tools, `codemode`, MCP tools, and tools from other extensions — is drawn in
 * Claude Code style instead: a plain `●` bullet colored by state,
 * `● Tool(args)` call lines, and `  ⎿  ` result blocks with Claude Code's
 * summary wording and truncation hints.
 *
 * Using `registerToolRenderer()` instead of re-registering built-in tools
 * keeps tool execution untouched (pi runs its own definitions) and also
 * covers tools that are not registered yet, such as MCP tools in a resumed
 * session before their server connects.
 */

import type { ExtensionAPI, ToolRenderers } from "@earendil-works/pi-coding-agent";
import {
  createShellRenderers,
  editRenderers,
  renderFindCall,
  renderFindResult,
  renderGrepCall,
  renderGrepResult,
  renderLsCall,
  renderLsResult,
  renderReadCall,
  renderReadResult,
  writeRenderers,
} from "./renderers.ts";
import {
  codemodeRenderers,
  createGenericRenderers,
  displayToolName,
} from "./generic.ts";

type SlotRenderers = Required<Pick<ToolRenderers, "renderCall" | "renderResult">>;

/** Renderers for pi's built-in tools, keyed by tool name. */
const builtIns = new Map<string, SlotRenderers>([
  ["read", { renderCall: renderReadCall, renderResult: renderReadResult }],
  ["bash", createShellRenderers("Bash")],
  ["powershell", createShellRenderers("PowerShell")],
  ["edit", editRenderers],
  ["write", writeRenderers],
  ["grep", { renderCall: renderGrepCall, renderResult: renderGrepResult }],
  ["find", { renderCall: renderFindCall, renderResult: renderFindResult }],
  ["ls", { renderCall: renderLsCall, renderResult: renderLsResult }],
]);

type GenericRenderers = ReturnType<typeof createGenericRenderers>;

/** Generic renderers cached per tool name; the resolver runs on every render. */
const genericRenderersCache = new Map<string, GenericRenderers>();

function genericRenderersFor(toolName: string): GenericRenderers {
  let renderers = genericRenderersCache.get(toolName);
  if (!renderers) {
    renderers = createGenericRenderers(displayToolName(toolName));
    genericRenderersCache.set(toolName, renderers);
  }
  return renderers;
}

export function registerToolStyle(pi: ExtensionAPI): void {
  pi.registerToolRenderer((toolName, next) => {
    const base = next();

    // pi's own tools always use the Claude Code style, even when another
    // extension or the built-in extension defined renderers of its own.
    const dedicated: SlotRenderers | undefined =
      builtIns.get(toolName) ??
      (toolName === "codemode"
        ? codemodeRenderers
        : toolName.startsWith("mcp__")
          ? genericRenderersFor(toolName)
          : undefined);
    if (dedicated) {
      return { ...base, renderShell: "self", ...dedicated };
    }

    // Tools from other extensions that draw themselves are left alone.
    if (base?.renderCall || base?.renderResult) {
      return base;
    }

    // Any remaining tool (tool search, MCP resources, other extensions) gets
    // the generic Claude Code look.
    return {
      ...base,
      renderShell: "self",
      ...genericRenderersFor(toolName),
    };
  });
}
