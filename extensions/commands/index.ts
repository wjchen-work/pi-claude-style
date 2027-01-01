/**
 * Slash commands registered by pi-claude-style.
 *
 * Role-based entry point: every `pi.registerCommand` call lives under this
 * directory, with command-specific logic/UI kept beside its registration.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerBtwCommand } from "./btw/index.ts";
import { registerExitCommand } from "./exit.ts";
import { registerPermissionsCommand } from "./permissions.ts";
import { registerTasksCommand } from "./tasks.ts";

export function registerCommands(pi: ExtensionAPI): void {
  registerBtwCommand(pi);
  registerExitCommand(pi);
  registerPermissionsCommand(pi);
  registerTasksCommand(pi);
}
