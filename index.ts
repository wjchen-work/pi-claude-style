/**
 * pi-claude-style — a pi extension.
 *
 * This file is intentionally thin: it only wires the role-based extension
 * directories (commands / tools / rendering), mirroring how each feature is
 * registered with pi.
 *
 * Common entry points on `pi`:
 *   - `pi.registerTool({ ... })`      custom tool callable by the LLM
 *   - `pi.registerCommand("x", { ... })`  slash command
 *   - `pi.on("event", handler)`       lifecycle / tool / input events
 *
 * See the pi extension docs for the full API.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerCommands } from "./extensions/commands/index.ts";
import { registerPermissions } from "./extensions/permissions/index.ts";
import { registerRendering } from "./extensions/rendering/index.ts";
import { registerTools } from "./extensions/tools/index.ts";

export default function claudeStyleExtension(pi: ExtensionAPI) {
  registerCommands(pi);
  registerTools(pi);
  registerPermissions(pi);
  registerRendering(pi);
}
