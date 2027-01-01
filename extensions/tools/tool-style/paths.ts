/**
 * Path display, linking and skill-name helpers shared by the Claude Code
 * style tool renderers.
 */

import { homedir } from "node:os";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { getCapabilities, hyperlink } from "@earendil-works/pi-tui";
import { str } from "./text.ts";

/** Cached home directory; used to shorten paths on every render. */
const HOME_DIR = homedir();

/**
 * Shorten a path the way Claude Code's `getDisplayPath` does: relative to the
 * working directory when inside it, `~`-prefixed when inside the home
 * directory, otherwise as typed.
 */
export function displayPath(rawPath: string, cwd: string): string {
  if (!rawPath) return rawPath;
  const absolute = isAbsolute(rawPath) ? rawPath : resolve(cwd, rawPath);
  const rel = relative(cwd, absolute);
  if (rel === "") return ".";
  if (!rel.startsWith("..") && !isAbsolute(rel)) return rel;
  const home = HOME_DIR;
  if (absolute === home) return "~";
  if (absolute.startsWith(home + sep)) return `~${absolute.slice(home.length)}`;
  return rawPath;
}

/** Wrap styled path text in an OSC 8 file link when the terminal supports it. */
export function linkPath(styledText: string, rawPath: string, cwd: string): string {
  if (!getCapabilities().hyperlinks) return styledText;
  const absolute = isAbsolute(rawPath) ? rawPath : resolve(cwd, rawPath);
  return hyperlink(styledText, pathToFileURL(absolute).href);
}

/** Render a path argument, handling invalid and missing values like pi does. */
export function pathArg(
  rawPath: string | null,
  theme: Theme,
  cwd: string,
  fallback = "...",
): string {
  if (rawPath === null) return theme.fg("error", "[invalid arg]");
  if (!rawPath) return theme.fg("toolOutput", fallback);
  return linkPath(displayPath(rawPath, cwd), rawPath, cwd);
}

/**
 * Skill name when a path points at a `SKILL.md`, using the same rule as pi's
 * read classification: the parent directory name.
 */
export function skillNameFromPath(rawPath: string | null, cwd: string): string | undefined {
  if (!rawPath) return undefined;
  const absolute = isAbsolute(rawPath) ? rawPath : resolve(cwd, rawPath);
  if (basename(absolute) !== "SKILL.md") return undefined;
  return basename(dirname(absolute)) || "SKILL.md";
}

/** Skill name when a `read`-style args object points at a `SKILL.md`. */
export function skillNameFromArgs(args: unknown, cwd: string): string | undefined {
  if (args === null || typeof args !== "object" || Array.isArray(args)) return undefined;
  const record = args as { file_path?: unknown; path?: unknown };
  return skillNameFromPath(str(record.file_path ?? record.path), cwd);
}
