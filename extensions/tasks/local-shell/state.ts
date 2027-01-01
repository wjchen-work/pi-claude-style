/**
 * State shape for `local_bash` tasks (Claude Code's LocalShellTask).
 */

import type { TaskStateBase } from "../types.ts";

export interface LocalShellTaskState extends TaskStateBase {
  type: "local_bash";
  /** Shell command that produced this task. */
  command: string;
}
