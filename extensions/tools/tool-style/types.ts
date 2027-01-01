/**
 * Shared types for the Claude Code style tool renderers.
 *
 * The renderer context mirrors pi's `ToolRenderContext`, widened so the
 * renderers can be passed directly to `registerTool()` regardless of the
 * tool's parameter/result generics.
 */

import type { Component } from "@earendil-works/pi-tui";
import type { ToolRenderers } from "@earendil-works/pi-coding-agent";

/** The pair of renderer slots every registered tool renderer provides. */
export type SlotRenderers = Required<Pick<ToolRenderers, "renderCall" | "renderResult">>;

/** Context handed to `renderCall` / `renderResult`. */
export interface RenderContext {
  args: unknown;
  toolCallId: string;
  cwd: string;
  executionStarted: boolean;
  argsComplete: boolean;
  isPartial: boolean;
  expanded: boolean;
  showImages: boolean;
  isError: boolean;
  /** Milliseconds the tool took, from the final result; undefined while it runs. */
  durationMs?: number;
  /** Horizontal padding from the outputPad setting. */
  outputPad?: number;
  lastComponent: Component | undefined;
  state: Record<string, unknown>;
  invalidate: () => void;
}

/** Result options handed to `renderResult`. */
export interface RenderOptions {
  expanded: boolean;
  isPartial: boolean;
}

/** Minimal shape of a tool result used by the renderers. */
export interface RenderResult {
  content: ReadonlyArray<{ type: string; text?: string }>;
  details?: unknown;
}

export interface ReadArgs {
  path?: string;
  file_path?: string;
  offset?: number;
  limit?: number;
}

export interface ShellArgs {
  command?: string;
  timeout?: number;
  description?: string;
  run_in_background?: boolean;
}

export interface EditArgs {
  path?: string;
  file_path?: string;
  edits?: Array<{ oldText?: string; newText?: string }>;
  oldText?: string;
  newText?: string;
}

export interface WriteArgs {
  path?: string;
  file_path?: string;
  content?: string;
}

export interface GrepArgs {
  pattern?: string;
  path?: string;
  glob?: string;
  limit?: number;
}

export interface FindArgs {
  pattern?: string;
  path?: string;
  limit?: number;
}

export interface LsArgs {
  path?: string;
  limit?: number;
}

/** One nested tool call made by a codemode script. */
export interface CodemodeCall {
  name: string;
  args?: string;
  status: "running" | "ok" | "error" | "cancelled";
  durationMs?: number;
  error?: string;
  cost?: number;
}

export interface CodemodeDetails {
  calls?: CodemodeCall[];
  fullOutputPath?: string;
}

/** Details shared by MCP tools and other tools that spill long output to a file. */
export interface GenericDetails {
  fullOutputPath?: string;
}
