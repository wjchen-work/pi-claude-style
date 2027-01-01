/**
 * Claude Code style `/btw` command.
 *
 * Asks a quick side question about the current conversation without
 * interrupting the main agent or adding anything to the transcript. The
 * question runs as a single-turn request on the active model and its answer is
 * shown in a dismissible view above the editor: `/btw <question>`.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { runSideQuestion } from "./side-question.ts";
import { BtwSideQuestionComponent } from "./ui.ts";

/** Maximum note length recorded with the side question's usage entry. */
const USAGE_NOTE_LIMIT = 80;

export function registerBtwCommand(pi: ExtensionAPI): void {
  pi.registerCommand("btw", {
    description: "Ask a quick side question without interrupting the main conversation",
    handler: async (args, ctx) => {
      const question = args.trim();
      if (!question) {
        ctx.ui.notify("Usage: /btw <your question>", "warning");
        return;
      }

      if (ctx.mode !== "tui") {
        ctx.ui.notify("/btw requires interactive mode", "error");
        return;
      }

      const model = ctx.model;
      if (!model) {
        ctx.ui.notify("No model selected", "error");
        return;
      }

      await ctx.ui.custom<void>((tui, theme, _keybindings, done) => {
        return new BtwSideQuestionComponent({
          tui,
          theme,
          question,
          ask: async (signal) => {
            const result = await runSideQuestion(ctx, model, question, signal);
            if (!signal.aborted) {
              pi.appendUsage({
                kind: "btw",
                provider: result.provider,
                model: result.model,
                usage: result.usage,
                note: question.slice(0, USAGE_NOTE_LIMIT),
              });
            }
            return result.response;
          },
          onDismiss: () => done(undefined),
        });
      });
    },
  });
}
