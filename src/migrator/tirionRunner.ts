import fs from "node:fs";
import path from "node:path";
import { Ledger } from "../store/ledger.js";
import { MODEL_NAME, MODEL_PROVIDER } from "../config/model.js";
import {
  SandboxRunner,
  DockerSandboxRunner,
  TirionRunResult,
  BrownoutOutcome
} from "../sandbox/runner.js";
import { TIME_LIMIT_MS, runCommand } from "../util/exec.js";
import { AgentRuns } from "./agentRuns.js";
import { RUN_LIMIT_SECS } from "../sandbox/agentWatch.js";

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
    const { stdout } = await runCommand(command, args, { timeoutMs: TIME_LIMIT_MS.version });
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
  /** The run limit and cost this call shares with the rest of the migration. */
  runs?: AgentRuns;
  ledger?: Ledger;
  runner?: SandboxRunner;
  env?: Record<string, string>;
}

/** Exactly one paid run, counted before it starts. Whether another follows is the supervisor's decision. */
export async function runTirionSubagent(options: RunTirionSubagentOptions): Promise<TirionRunResult> {
  const {
    workDir,
    taskFilePath,
    runKey,
    snapshotDir,
    provider = MODEL_PROVIDER,
    model = MODEL_NAME,
    timeoutSecs = RUN_LIMIT_SECS,
    runs = AgentRuns.inMemory(),
    ledger,
    runner
  } = options;

  const actualRunner: SandboxRunner = runner ?? new DockerSandboxRunner();
  const attemptOptions = { workDir, taskFilePath, runKey, snapshotDir, provider, model, timeoutSecs, ledger, env: options.env };

  runs.start();
  const result = await actualRunner.runAttempt({ ...attemptOptions, attempt: runs.used });
  runs.finish(result.costMicros ?? 0);
  return result;
}
