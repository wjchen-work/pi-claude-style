/**
 * Claude Code style `/exit` alias for pi's built-in `/quit` command.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export function registerExitCommand(pi: ExtensionAPI): void {
  pi.registerCommand("exit", {
    description: "Quit pi (alias for /quit)",
    handler: async (_args, ctx) => {
      ctx.shutdown();
    },
  });
}
