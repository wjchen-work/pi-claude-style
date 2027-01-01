/**
 * Keybinding lookup shared by features that render key hints.
 *
 * Pi exposes configured keybindings through `keyText()`, but it can fail or
 * return an empty string in non-interactive modes or before bindings load on
 * `/reload`. Every caller needs the same fallback behavior, so the try/catch
 * lives here once.
 */

import { keyText } from "@earendil-works/pi-coding-agent";

/** Read a keybinding, falling back to pi's default when it cannot be resolved. */
export function resolveKeybinding(
  binding: Parameters<typeof keyText>[0],
  fallback: string,
): string {
  try {
    return keyText(binding) || fallback;
  } catch {
    return fallback;
  }
}
