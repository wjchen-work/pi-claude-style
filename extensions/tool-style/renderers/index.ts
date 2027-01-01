/**
 * Registry of Claude Code style renderers for pi's built-in tools.
 */

import type { SlotRenderers } from "../types.ts";
import { editRenderers } from "./edit.ts";
import {
  renderFindCall,
  renderFindResult,
  renderGrepCall,
  renderGrepResult,
  renderLsCall,
  renderLsResult,
} from "./list.ts";
import { renderReadCall, renderReadResult } from "./read.ts";
import { createShellRenderers } from "./shell.ts";
import { writeRenderers } from "./write.ts";

/** Renderers for pi's built-in tools, keyed by tool name. */
export const builtInRenderers = new Map<string, SlotRenderers>([
  ["read", { renderCall: renderReadCall, renderResult: renderReadResult }],
  ["bash", createShellRenderers("Bash")],
  ["powershell", createShellRenderers("PowerShell")],
  ["edit", editRenderers],
  ["write", writeRenderers],
  ["grep", { renderCall: renderGrepCall, renderResult: renderGrepResult }],
  ["find", { renderCall: renderFindCall, renderResult: renderFindResult }],
  ["ls", { renderCall: renderLsCall, renderResult: renderLsResult }],
]);
