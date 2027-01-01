/**
 * Safe UI context helpers shared by features that update the status line.
 *
 * Extension contexts become stale after a session switch (`/new`, `/resume`,
 * `/fork`), so status updates after an await must not throw.
 */

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

/** Update a status key, ignoring missing UI or stale contexts after a session switch. */
export function safeSetStatus(
  ctx: ExtensionContext | undefined,
  key: string,
  text: string | undefined,
): void {
  try {
    ctx?.ui?.setStatus(key, text);
  } catch {
    // Context may be stale after a session switch or unavailable in print/RPC mode.
  }
}

/** Update or clear a widget, ignoring missing UI or stale contexts after a session switch. */
export function safeSetWidget(
  ctx: ExtensionContext | undefined,
  key: string,
  lines: string[] | undefined,
): void {
  try {
    ctx?.ui?.setWidget(key, lines);
  } catch {
    // Context may be stale after a session switch or unavailable in print/RPC mode.
  }
}
