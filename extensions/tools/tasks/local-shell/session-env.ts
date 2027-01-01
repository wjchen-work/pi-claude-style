/**
 * Environment variables passed to background-capable shell jobs.
 *
 * Mirrors pi's built-in bash tool: PI_* session variables are refreshed for
 * the current session and pi's agent bin directory is prepended to PATH.
 */

import { delimiter, join } from "node:path";
import {
  getAgentDir,
  type ExtensionToolContext,
} from "@earendil-works/pi-coding-agent";

/** Environment passed to every shell command, including pi's PI_* session variables. */
export function buildSessionEnv(ctx: ExtensionToolContext): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.PI_SESSION_ID;
  delete env.PI_SESSION_FILE;
  delete env.PI_PROVIDER;
  delete env.PI_MODEL;
  delete env.PI_REASONING_LEVEL;

  const pathKey = Object.keys(env).find((key) => key.toLowerCase() === "path") ?? "PATH";
  const binDir = join(getAgentDir(), "bin");
  const currentPath = env[pathKey] ?? "";
  const entries = currentPath.split(delimiter).filter(Boolean);
  if (!entries.includes(binDir)) {
    env[pathKey] = [binDir, currentPath].filter(Boolean).join(delimiter);
  }

  env.PI_SESSION_ID = ctx.sessionManager.getSessionId();
  const sessionFile = ctx.sessionManager.getSessionFile();
  if (sessionFile) env.PI_SESSION_FILE = sessionFile;
  if (ctx.model) {
    env.PI_PROVIDER = ctx.model.provider;
    env.PI_MODEL = ctx.model.id;
  }
  if (ctx.thinkingLevel) env.PI_REASONING_LEVEL = ctx.thinkingLevel;
  return env;
}
