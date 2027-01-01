/**
 * pi-claude-style — a pi extension.
 *
 * This file is intentionally thin: it only wires up tools, commands, and
 * event handlers. Feature implementation belongs in `./extensions/*`.
 *
 * Common entry points on `pi`:
 *   - `pi.registerTool({ ... })`      custom tool callable by the LLM
 *   - `pi.registerCommand("x", { ... })`  slash command
 *   - `pi.on("event", handler)`       lifecycle / tool / input events
 *
 * See the pi extension docs for the full API.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerMarkdownTransforms } from "./extensions/markdown.ts";
import { registerThinkingDisplay } from "./extensions/thinking.ts";
import { registerToolStyle } from "./extensions/tool-style/index.ts";
import { registerUserMessageStyle } from "./extensions/user-style.ts";

export default function claudeStyleExtension(pi: ExtensionAPI) {
  registerMarkdownTransforms(pi);
  registerThinkingDisplay(pi);
  registerUserMessageStyle(pi);
  registerToolStyle(pi);
}
