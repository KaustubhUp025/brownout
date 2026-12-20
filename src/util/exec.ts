// Every host subprocess is started here, each with a time limit, so that none can hang for ever.
import { execFile, type ExecFileOptions } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const MINUTE_MS = 60_000;

export const TIME_LIMIT_MS = {
  gh: 2 * MINUTE_MS,
  git: 5 * MINUTE_MS,
  lockfile: 5 * MINUTE_MS,
  dockerBuild: 20 * MINUTE_MS,
  docker: MINUTE_MS,
  version: MINUTE_MS
} as const;

/** Names the command and the limit, never the arguments. */
export class CommandTimeoutError extends Error {
  constructor(command: string, limitMs: number) {
    super(`${command} timed out after ${limitMs / 1000} s`);
    this.name = "CommandTimeoutError";
  }
}

export interface RunCommandOptions extends ExecFileOptions {
  timeoutMs: number;
  /** Written to the command's standard input. */
  input?: string;
}

export async function runCommand(
  command: string,
  args: string[],
  { timeoutMs, input, ...options }: RunCommandOptions
): Promise<{ stdout: string; stderr: string }> {
  const running = execFileAsync(command, args, { ...options, encoding: "utf8", timeout: timeoutMs });
  if (input !== undefined) {
    // A command that is gone before it read everything reports that through its exit.
    running.child.stdin?.on("error", () => {});
    running.child.stdin?.end(input);
  }
  try {
    return await running;
  } catch (err: unknown) {
    // Node also kills a command that writes more than `maxBuffer`, which is not a timeout.
    const { killed, code } = err as { killed?: boolean; code?: unknown };
    if (killed && code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") throw new CommandTimeoutError(command, timeoutMs);
    throw err;
  }
}

/** Git never asks for a login: without one it fails instead of waiting. */
export function runGit(args: string[], cwd?: string): Promise<{ stdout: string; stderr: string }> {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  return runCommand("git", args, { cwd, env, timeoutMs: TIME_LIMIT_MS.git });
}

export function runDocker(
  args: string[],
  options: Partial<RunCommandOptions> = {}
): Promise<{ stdout: string; stderr: string }> {
  const timeoutMs = args[0] === "build" ? TIME_LIMIT_MS.dockerBuild : TIME_LIMIT_MS.docker;
  // SIGKILL: the docker CLI passes SIGTERM on to the container and can go on waiting for it.
  return runCommand("docker", args, { timeoutMs, killSignal: "SIGKILL", ...options });
}
