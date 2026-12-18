import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  CommandSubagentRunner,
  createShellSubagentProfile,
  InMemoryTraceSink,
  LocalSandbox
} from "@future-agi/omega-core";
import { Ledger } from "../store/ledger.js";

const execFileAsync = promisify(execFile);

let tirionVersionCache: string | null = null;

export async function getTirionVersion(tirionBin = process.env.BROWNOUT_TIRION_BIN || "tirion"): Promise<string> {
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
    tirionVersionCache = ver || "unknown";
  } catch {
    tirionVersionCache = "unknown";
  }
  return tirionVersionCache;
}

export function resetTirionVersionCache(): void {
  tirionVersionCache = null;
}

export interface BrownoutOutcome {
  brownout: "done" | "no-forward-fix";
  changed?: string[];
  summary?: string;
  reason?: string;
}

export interface TirionRunResult {
  status: "succeeded" | "failed" | "timed_out" | "cancelled";
  exitCode: number;
  exitClassification?: string;
  sessionId?: string;
  costMicros?: number;
  durationMs?: number;
  finalText?: string;
  stdout: string;
  stderr: string;
  outcome?: BrownoutOutcome;
  attempts: number;
}

export interface RunTirionSubagentOptions {
  repoDir: string;
  taskContent: string;
  provider?: string;
  model?: string;
  timeoutSecs?: number;
  maxAttempts?: number;
  ledger?: Ledger;
}

export async function runTirionSubagent(options: RunTirionSubagentOptions): Promise<TirionRunResult> {
  const {
    repoDir,
    taskContent,
    provider = "google",
    model = "gemini-3.5-flash",
    timeoutSecs = 1800,
    maxAttempts = 2,
    ledger
  } = options;

  const tirionBin = process.env.BROWNOUT_TIRION_BIN || "tirion";

  // Build task file outside repo dir
  const taskFilePath = path.resolve(repoDir, "..", "task.md");
  fs.mkdirSync(path.dirname(taskFilePath), { recursive: true });
  fs.writeFileSync(taskFilePath, taskContent, "utf8");

  const isWin = process.platform === "win32";
  const passEnv: Record<string, string> = {};

  if (isWin) {
    for (const k of ["USERPROFILE", "APPDATA", "LOCALAPPDATA", "SystemRoot", "PATH"]) {
      if (process.env[k]) {
        passEnv[k] = process.env[k]!;
      }
    }
  } else {
    for (const k of ["HOME", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_RUNTIME_DIR", "PATH"]) {
      if (process.env[k]) {
        passEnv[k] = process.env[k]!;
      }
    }
  }

  if (process.env.TIRION_GOOGLE_KEY) {
    passEnv.TIRION_GOOGLE_KEY = process.env.TIRION_GOOGLE_KEY;
  }

  for (const [k, v] of Object.entries(process.env)) {
    if (k.startsWith("FAKE_TIRION_") && v !== undefined) {
      passEnv[k] = v;
    }
  }

  const args = [
    "--prompt",
    `@${taskFilePath}`,
    "--format",
    "result-json",
    "--mode",
    "build",
    "--access",
    "workspace",
    "--allow-network=registry.npmjs.org",
    "--prompt-permission-mode",
    "fail-on-ask",
    "--build-provider-profile",
    provider,
    "--build-base-model",
    model,
    "--timeout",
    String(timeoutSecs),
    "-C",
    repoDir
  ];

  let command = tirionBin;
  let finalArgs = args;

  if (tirionBin.endsWith(".js") || tirionBin.endsWith(".ts")) {
    command = process.execPath;
    finalArgs = [tirionBin, ...args];
  }

  const profile = createShellSubagentProfile({
    id: "tirion-migrator",
    name: "Tirion Subagent",
    command,
    args: finalArgs,
    env: passEnv,
    timeoutMs: timeoutSecs * 1000
  });

  const sandbox = new LocalSandbox({ mode: "local", root: repoDir, inheritEnv: false });

  let attempt = 0;

  while (attempt <= maxAttempts) {
    attempt++;
    const startTime = Date.now();

    ledger?.append("tirion.started", "started", {
      attempt,
      repoDir,
      provider,
      model,
      timeoutSecs
    });

    const trace = new InMemoryTraceSink();
    const runner = new CommandSubagentRunner();
    const runnerRes = await runner.run({
      task: taskContent,
      profile,
      sandbox,
      trace,
      parent: { agentId: "brownout-migrator" }
    });

    const durationMs = Date.now() - startTime;

    let parsedJson: any = null;
    try {
      parsedJson = JSON.parse(runnerRes.stdout);
    } catch {
      const match = /\{[\s\S]*"exit_code"[\s\S]*\}/.exec(runnerRes.stdout);
      if (match) {
        try {
          parsedJson = JSON.parse(match[0]);
        } catch {
          // ignore
        }
      }
    }

    const exitCode = parsedJson?.exit_code !== undefined ? Number(parsedJson.exit_code) : runnerRes.exitCode;
    const exitClassification =
      parsedJson?.exit_classification ?? (exitCode === 143 ? "timeout" : exitCode === 0 ? "succeeded" : "failed");
    const sessionId = parsedJson?.session_id ?? `session-${Date.now()}`;
    const costMicros =
      parsedJson?.usage?.turn?.estimated_usd_micros ?? parsedJson?.usage?.total?.estimated_usd_micros ?? 0;
    const finalText = parsedJson?.final_text ?? runnerRes.stdout;

    let outcome: BrownoutOutcome | undefined;
    const brownoutMatch =
      /\{"brownout"\s*:\s*"(?:done|no-forward-fix)"[^\}]*\}/.exec(finalText) ??
      /\{"brownout"\s*:\s*"(?:done|no-forward-fix)"[^\}]*\}/.exec(runnerRes.stdout);

    if (brownoutMatch) {
      try {
        outcome = JSON.parse(brownoutMatch[0]);
      } catch {
        // ignore
      }
    }

    ledger?.append("tirion.finished", "completed", {
      attempt,
      sessionId,
      exitCode,
      exitClassification,
      costMicros,
      durationMs,
      outcome
    });

    const runResult: TirionRunResult = {
      status: runnerRes.status as TirionRunResult["status"],
      exitCode,
      exitClassification,
      sessionId,
      costMicros,
      durationMs,
      finalText,
      stdout: runnerRes.stdout,
      stderr: runnerRes.stderr,
      outcome,
      attempts: attempt
    };

    if (exitCode === 75 && attempt <= maxAttempts) {
      await new Promise((resolve) => setTimeout(resolve, attempt * 1000));
      continue;
    }

    return runResult;
  }

  throw new Error("Tirion subagent execution failed after maximum retries");
}
