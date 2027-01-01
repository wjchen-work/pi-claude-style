/**
 * Wires the `WebFetch` tool into pi.
 *
 * The fetching/caching/conversion pipeline lives in `./fetch.ts` and
 * `./html.ts`; the tool schema, model summarization and renderers live in
 * `./tool.ts` and `./rendering.ts`. The URL cache is cleared on session
 * shutdown so no cross-session state survives `/reload`.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { clearWebFetchCache } from "./fetch.ts";
import { registerWebFetchTool } from "./tool.ts";

export function registerWebFetch(pi: ExtensionAPI): void {
  pi.on("session_shutdown", () => {
    clearWebFetchCache();
  });
  registerWebFetchTool(pi);
}
