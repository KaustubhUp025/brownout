// The replay's local repository: a bare git repository that stands in for the fork on github.com.
// Everything here is git plumbing run with an argument array, never through a shell.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { readyBranchName } from "../github/ready.js";

const MAX_GIT_OUTPUT_BYTES = 64 * 1024 * 1024;

/** The file in the replay folder that tells the child where the local server is. */
export const SETTINGS_FILE = "replay-settings.json";

/** One recorded job: where it ran on GitHub, and how it ended. */
export interface RecordedJob {
  workflowName: string;
  name: string;
  conclusion: string;
  durationS?: number;
  url: string;
  failedStep?: string;
}

/** What `data/replay/<name>/recording.json` holds. Only the parts the replay serves are typed. */
export interface Recording {
  repo: string;
  baseSha: string;
  from: string;
  to: string;
  canary: {
    old: RecordedJob[];
    new: RecordedJob[];
    failureLog?: { job: string; source: string; lines: string[] };
  };
  fix: { source: string; sha: string; changedFiles: string[] };
  verify: { old: { jobs: RecordedJob[] }; new: { jobs: RecordedJob[] } };
  sonar: { status: string; source: string };
  agent: { costMicros: number; source: string };
}

export interface GitOptions {
  env?: NodeJS.ProcessEnv;
  input?: string | Buffer;
}

/** An absolute path: on Windows with a drive letter or a UNC prefix, so that no current drive or folder is involved. */
function isAbsoluteEntry(entry: string): boolean {
  if (process.platform === "win32") return /^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/])/.test(entry);
  return path.isAbsolute(entry);
}

function isGitFile(file: string): boolean {
  try {
    if (!fs.statSync(file).isFile()) return false;
    if (process.platform !== "win32") fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * The absolute path of git: the first `PATH` entry, in order, that is absolute and holds `git` (`git.exe` on Windows)
 * as an existing regular file. Empty and relative entries are skipped, so neither the current folder nor the order of
 * relative entries decides what runs.
 */
export function findGit(env: NodeJS.ProcessEnv = process.env): string {
  const key = Object.keys(env).find((k) => k === "PATH") ?? Object.keys(env).find((k) => k.toUpperCase() === "PATH");
  const entries = (key === undefined ? "" : (env[key] ?? "")).split(path.delimiter);
  const name = process.platform === "win32" ? "git.exe" : "git";
  for (const raw of entries) {
    const entry = process.platform === "win32" ? raw.trim().replace(/^"(.*)"$/, "$1") : raw;
    if (entry === "" || !isAbsoluteEntry(entry)) continue;
    const candidate = path.join(entry, name);
    if (isGitFile(candidate)) return candidate;
  }
  throw new Error("git was not found in PATH");
}

let gitPath: string | undefined;

/** The output of one git command, untouched. A failing command throws. */
export function gitRaw(cwd: string, args: string[], options: GitOptions = {}): string {
  gitPath ??= findGit();
  return execFileSync(gitPath, args, {
    cwd,
    env: options.env ?? process.env,
    input: options.input,
    encoding: "utf8",
    maxBuffer: MAX_GIT_OUTPUT_BYTES,
    stdio: ["pipe", "pipe", "pipe"]
  });
}

/** The output of one git command without its final newline. */
export function git(cwd: string, args: string[], options: GitOptions = {}): string {
  return gitRaw(cwd, args, options).trim();
}

/**
 * The environment that makes git use `bare` for `https://github.com/<repo>.git`, and only local repositories at all.
 * It carries no credentials.
 */
export function gitEnv(bare: string, repo: string): Record<string, string> {
  const config: Array<[string, string]> = [
    [`url.${bare}.insteadOf`, `https://github.com/${repo}.git`],
    ["core.autocrlf", "false"],
    ["commit.gpgsign", "false"],
    ["user.name", "Replay"],
    ["user.email", "replay@example.com"]
  ];
  const env: Record<string, string> = { GIT_ALLOW_PROTOCOL: "file", GIT_CONFIG_COUNT: String(config.length) };
  config.forEach(([key, value], i) => {
    env[`GIT_CONFIG_KEY_${i}`] = key;
    env[`GIT_CONFIG_VALUE_${i}`] = value;
  });
  return env;
}

export function loadRecording(dataDir: string): Recording {
  return JSON.parse(fs.readFileSync(path.join(dataDir, "recording.json"), "utf8")) as Recording;
}

export interface LocalRemote {
  /** The bare repository, with forward slashes so that git accepts it as a URL rewrite target. */
  bare: string;
  repo: string;
  /** The commit made here from `base/`. It is not the recorded one. */
  baseSha: string;
  /** The commit the recording was made on, kept for reference only. */
  recordedBaseSha: string;
  readyBranch: string;
  readySha: string;
  recording: Recording;
}

/** `remote.git` with the files of `base/` as one commit on `main`, and `ready/<label>` on that commit. */
export function createRemote(dir: string, dataDir: string): LocalRemote {
  const recording = loadRecording(dataDir);
  const bare = path.join(dir, "remote.git").replace(/\\/g, "/");
  const seed = path.join(dir, "seed");
  const env = { ...process.env, ...gitEnv(bare, recording.repo) };

  git(dir, ["init", "--bare", "-b", "main", bare], { env });
  git(dir, ["init", "-b", "main", seed], { env });
  fs.cpSync(path.join(dataDir, "base"), seed, { recursive: true });
  git(seed, ["add", "-A"], { env });
  git(seed, ["commit", "-m", `Base of ${path.basename(dir)}`], { env });
  git(seed, ["push", bare, "main"], { env });
  const baseSha = git(seed, ["rev-parse", "HEAD"], { env });

  const readyBranch = readyBranchName(recording.to);
  git(bare, ["update-ref", `refs/heads/${readyBranch}`, baseSha], { env });
  return {
    bare,
    repo: recording.repo,
    baseSha,
    recordedBaseSha: recording.baseSha,
    readyBranch,
    readySha: baseSha,
    recording
  };
}
