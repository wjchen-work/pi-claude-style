/**
 * Central Markdown transformer for pi-claude-style.
 *
 * Pi allows one Markdown transformer per extension, so the per-surface
 * formatters (thinking blocks, user prompts) are dispatched from here.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { formatThinkingMarkdown } from "./thinking.ts";
import { formatUserMarkdown } from "./user-style.ts";

export function registerMarkdownTransforms(pi: ExtensionAPI): void {
  pi.registerMarkdownTransformer((markdown, { messageType, availableWidth }) => {
    switch (messageType) {
      case "assistant-thinking":
        return formatThinkingMarkdown(markdown, availableWidth);
      case "user":
        return formatUserMarkdown(markdown);
      default:
        return markdown;
    }
  });
}
