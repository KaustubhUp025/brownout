import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Ledger } from "../store/ledger.js";
import { MODEL_NAME, MODEL_PROVIDER } from "../config/model.js";
import {
  SandboxRunner,
  DockerSandboxRunner,
  TirionRunResult,
  BrownoutOutcome
} from "../sandbox/runner.js";

const execFileAsync = promisify(execFile);

let tirionVersionCache: string | null = null;

export async function getTirionVersion(tirionBin = "tirion"): Promise<string> {
  if (tirionVersionCache) {
    return tirionVersionCache;
  }
  try {
    let command = tirionBin;
    let args = ["--version"];
    if (tirionBin.endsWith(".js") || tirionBin.endsWith(".ts")) {
      command = process.execPath;
      args = [tirionBin, "--version"];
    }
    const { stdout } = await execFileAsync(command, args);
    const ver = stdout.trim().replace(/^tirion\s*/i, "");
    tirionVersionCache = ver || "0.5.0.983";
  } catch (err: unknown) {
    tirionVersionCache = "0.5.0.983";
  }
  return tirionVersionCache;
}

export function resetTirionVersionCache(): void {
  tirionVersionCache = null;
}

export type { TirionRunResult, BrownoutOutcome };

export interface RunTirionSubagentOptions {
  workDir: string;
  taskFilePath: string;
  runKey: string;
  snapshotDir?: string;
  provider?: string;
  model?: string;
  timeoutSecs?: number;
  maxAttempts?: number;
  ledger?: Ledger;
  runner?: SandboxRunner;
  env?: Record<string, string>;
}

export async function runTirionSubagent(options: RunTirionSubagentOptions): Promise<TirionRunResult> {
  const {
    workDir,
    taskFilePath,
    runKey,
    snapshotDir,
    provider = MODEL_PROVIDER,
    model = MODEL_NAME,
    timeoutSecs = 1800,
    maxAttempts = 2,
    ledger,
    runner
  } = options;

  const actualRunner: SandboxRunner = runner ?? new DockerSandboxRunner();

  return actualRunner.runAttempt({
    workDir,
    taskFilePath,
    runKey,
    snapshotDir,
    provider,
    model,
    timeoutSecs,
    maxAttempts,
    ledger,
    env: options.env
  });
}
