import type { ChildProcess, SpawnOptions } from "node:child_process";

export interface CascadeLaunchOptions extends SpawnOptions {
  /** Show the window. Default: only when the script was run with `--visible` or CASCADE_TEST_VISIBLE=1. */
  visible?: boolean;
  /** A live check that needs the person's own sign-ins: the real profile, hidden all the same. */
  realProfile?: boolean;
}

export const HIDDEN_PRELOAD: string;
export const HIDDEN_FLAG: string;
/** Whether the build folder among `args` has hidden mode in it; null when there is nothing to read. */
export function buildKnowsHidden(args?: readonly string[], cwd?: string): boolean | null;
export function visibleAsked(argv?: readonly string[], env?: Record<string, string | undefined>): boolean;
export function cascadeLaunch(
  program: string,
  args?: readonly string[],
  options?: CascadeLaunchOptions,
  script?: { argv: readonly string[]; env: Record<string, string | undefined>; pid: number },
): { args: string[]; env: Record<string, string | undefined>; visible: boolean };
export function spawnCascade(program: string, args?: readonly string[], options?: CascadeLaunchOptions): ChildProcess;
