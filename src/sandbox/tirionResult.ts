import fs from "node:fs";
import {
  CommandSubagentRunner,
  createShellSubagentProfile,
  InMemoryTraceSink,
  LocalSandbox
} from "@future-agi/omega-core";
import { Ledger } from "../store/ledger.js";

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

export interface ExecuteTirionSubagentAttemptOptions {
  command: string;
  args: string[];
  env: Record<string, string>;
  workDir: string;
  taskFilePath: string;
  provider: string;
  model: string;
  timeoutSecs: number;
  maxAttempts: number;
  ledger?: Ledger;
  subagentId: string;
  subagentName: string;
}

export async function executeTirionSubagentAttempt(
  options: ExecuteTirionSubagentAttemptOptions
): Promise<TirionRunResult> {
  const {
    command,
    args,
    env,
    workDir,
    taskFilePath,
    provider,
    model,
    timeoutSecs,
    maxAttempts,
    ledger,
    subagentId,
    subagentName
  } = options;

  let attempt = 0;

  while (attempt <= maxAttempts) {
    attempt++;
    const startTime = Date.now();

    ledger?.append("tirion.started", "started", {
      attempt,
      workDir,
      provider,
      model,
      timeoutSecs
    });

    const profile = createShellSubagentProfile({
      id: subagentId,
      name: subagentName,
      command,
      args,
      env,
      timeoutMs: timeoutSecs * 1000
    });

    const trace = new InMemoryTraceSink();
    const runner = new CommandSubagentRunner();
    const sandbox = new LocalSandbox({ mode: "local", root: workDir, inheritEnv: false });
    const runnerRes = await runner.run({
      task: fs.readFileSync(taskFilePath, "utf8"),
      profile,
      sandbox,
      trace,
      parent: { agentId: "brownout-migrator" }
    });

    const durationMs = Date.now() - startTime;

    let parsedJson: Record<string, unknown> | null = null;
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
      typeof parsedJson?.exit_classification === "string"
        ? parsedJson.exit_classification
        : exitCode === 143
        ? "timeout"
        : exitCode === 0
        ? "succeeded"
        : "failed";
    const sessionId = typeof parsedJson?.session_id === "string" ? parsedJson.session_id : `session-${Date.now()}`;
    const usageObj =
      typeof parsedJson?.usage === "object" && parsedJson?.usage !== null
        ? (parsedJson.usage as Record<string, Record<string, unknown>>)
        : null;
    const turnCost = usageObj?.turn?.estimated_usd_micros;
    const sessionCost = usageObj?.session?.estimated_usd_micros;
    const costMicros =
      typeof turnCost === "number"
        ? turnCost
        : typeof sessionCost === "number"
        ? sessionCost
        : 0;
    const finalText = typeof parsedJson?.final_text === "string" ? parsedJson.final_text : runnerRes.stdout;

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
