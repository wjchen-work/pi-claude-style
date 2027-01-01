/**
 * Claude Code visual primitives shared across pi-claude-style features.
 *
 * The tool renderers, thinking display and background-task notifications all
 * imitate Claude Code's transcript glyphs. Keeping the glyphs in one module
 * ensures the surfaces stay consistent.
 */

/**
 * Plain bullet used by message renderers and task lists (`●`).
 *
 * Distinct from `TOOL_BULLET`, which keeps Claude Code's macOS `⏺` variant;
 * message renderers have always used the plain bullet on every platform.
 */
export const BULLET = "●";

/** Claude Code's bullet glyph (`BLACK_CIRCLE` in `figures.ts`). */
export const TOOL_BULLET = process.platform === "darwin" ? "⏺" : BULLET;

/** Claude Code's result gutter (`MessageResponse`): 2 spaces, `⎿`, 2 spaces. */
export const RESULT_GUTTER = "  ⎿  ";
