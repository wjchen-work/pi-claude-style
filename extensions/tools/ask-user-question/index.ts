/**
 * Wires the `AskUserQuestion` tool into pi.
 *
 * The interactive dialog and fallback live in `./ui.ts`; the tool schema,
 * validation and model-facing result text live in `./tool.ts`.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerAskUserQuestionTool } from "./tool.ts";

export function registerAskUserQuestion(pi: ExtensionAPI): void {
  registerAskUserQuestionTool(pi);
}
