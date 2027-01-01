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

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { builtInRenderers } from "./renderers/index.ts";
import { codemodeRenderers } from "./renderers/codemode.ts";
import { createGenericRenderers, displayToolName } from "./renderers/generic.ts";
import type { SlotRenderers } from "./types.ts";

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
      builtInRenderers.get(toolName) ??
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
