/**
 * Small text helpers shared by features that render Claude Code style output.
 */

/** Singular/plural wording used by summaries and hints. */
export function plural(count: number, singular: string, pluralForm = `${singular}s`): string {
  return count === 1 ? singular : pluralForm;
}

/** Message of an unknown thrown value, preserving pi's plain `String(error)` fallback. */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** User-facing error text: prefers a non-empty Error/string message, then `fallback`. */
export function errorText(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "string" && error) return error;
  return fallback;
}
