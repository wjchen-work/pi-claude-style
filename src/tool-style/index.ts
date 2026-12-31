/**
 * Claude Code style tool rendering for pi.
 *
 * Pi wraps tool rows in a `Box` whose background color signals the execution
 * state (`toolPendingBg` / `toolSuccessBg` / `toolErrorBg`). This module
 * re-registers pi's built-in tools with the same execution behavior but
 * `renderShell: "self"` and Claude Code style renderers: a plain `●` bullet
 * colored by state, `● Tool(args)` call lines, and `  ⎿  ` result blocks with
 * Claude Code's summary wording and truncation hints.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  createBashToolDefinition,
  createEditToolDefinition,
  createFindToolDefinition,
  createGrepToolDefinition,
  createLsToolDefinition,
  createPowerShellToolDefinition,
  createReadToolDefinition,
  createWriteToolDefinition,
} from "@earendil-works/pi-coding-agent";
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

export function registerToolStyle(pi: ExtensionAPI): void {
  const cwd = process.cwd();

  // Built-in renderer inheritance is per slot, but the default shell (the
  // colored background Box) is only bypassed with `renderShell: "self"`, so
  // every built-in tool is re-registered with the original definition spread
  // in and both renderer slots replaced.
  const read = createReadToolDefinition(cwd);
  pi.registerTool({
    ...read,
    renderShell: "self",
    renderCall: renderReadCall,
    renderResult: renderReadResult,
  });

  const bash = createBashToolDefinition(cwd);
  const bashRenderers = createShellRenderers("Bash");
  pi.registerTool({
    ...bash,
    renderShell: "self",
    renderCall: bashRenderers.renderCall,
    renderResult: bashRenderers.renderResult,
  });

  const powershell = createPowerShellToolDefinition(cwd);
  const powershellRenderers = createShellRenderers("PowerShell");
  pi.registerTool({
    ...powershell,
    renderShell: "self",
    renderCall: powershellRenderers.renderCall,
    renderResult: powershellRenderers.renderResult,
  });

  const edit = createEditToolDefinition(cwd);
  pi.registerTool({
    ...edit,
    renderShell: "self",
    renderCall: editRenderers.renderCall,
    renderResult: editRenderers.renderResult,
  });

  const write = createWriteToolDefinition(cwd);
  pi.registerTool({
    ...write,
    renderShell: "self",
    renderCall: writeRenderers.renderCall,
    renderResult: writeRenderers.renderResult,
  });

  const grep = createGrepToolDefinition(cwd);
  pi.registerTool({
    ...grep,
    renderShell: "self",
    renderCall: renderGrepCall,
    renderResult: renderGrepResult,
  });

  const find = createFindToolDefinition(cwd);
  pi.registerTool({
    ...find,
    renderShell: "self",
    renderCall: renderFindCall,
    renderResult: renderFindResult,
  });

  const ls = createLsToolDefinition(cwd);
  pi.registerTool({
    ...ls,
    renderShell: "self",
    renderCall: renderLsCall,
    renderResult: renderLsResult,
  });
}
