/**
 * Central Markdown transformer for pi-claude-style.
 *
 * Pi allows one Markdown transformer per extension, so the per-surface
 * formatters (thinking blocks) are dispatched from here.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { formatThinkingMarkdown } from "./thinking.ts";

export function registerMarkdownTransforms(pi: ExtensionAPI): void {
  pi.registerMarkdownTransformer((markdown, { messageType, availableWidth }) => {
    switch (messageType) {
      case "assistant-thinking":
        return formatThinkingMarkdown(markdown, availableWidth);
      default:
        return markdown;
    }
  });
}
