/**
 * Non-tool rendering features registered by pi-claude-style.
 *
 * Role-based entry point for display-only modules (thinking block display,
 * Markdown transforms). Tool-specific rendering lives under `../tools/`.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerMarkdownTransforms } from "./markdown.ts";
import { registerThinkingDisplay } from "./thinking.ts";

export function registerRendering(pi: ExtensionAPI): void {
  registerMarkdownTransforms(pi);
  registerThinkingDisplay(pi);
}
