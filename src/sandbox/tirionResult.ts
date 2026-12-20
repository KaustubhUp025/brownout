import fs from "node:fs";
import { createShellSubagentProfile } from "@future-agi/omega-core";
import { Ledger } from "../store/ledger.js";
import { safeData, safeText } from "../util/redact.js";
import { AgentReport, takeReport } from "./agentReport.js";
import { runWatched, WatchedRun } from "./agentRun.js";
import { ShortEvent } from "./agentStream.js";
import { StopReason, WatchLimits } from "./agentWatch.js";

/** How much of the end of each output a result keeps. */
const KEPT_OUTPUT_CHARS = 64 * 1024;
/** What a run without a reported cost counts as against a budget: $0.01 a model request, at least $0.05. */
const ASSUMED_MICROS_PER_REQUEST = 10_000;
const ASSUMED_MICROS_MINIMUM = 50_000;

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
  /** The reported cost; 0 when none was reported. */
  costMicros?: number;
  /** Set only when no cost was reported; never added to the reported cost. */
  assumedCostMicros?: number;
  durationMs?: number;
  finalText?: string;
  stdout: string;
  stderr: string;
  outcome?: BrownoutOutcome;
  attempts: number;
  /** Set when the watch stopped the run. */
  stopReason?: StopReason;
  /** The command that hung or was repeated. */
  stoppedCommand?: string;
  refusedCommand?: string;
  /** Model requests of the run. */
  requests: number;
  lastEvents: ShortEvent[];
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
  attempt?: number;
  ledger?: Ledger;
  subagentId: string;
  subagentName: string;
  /** Overrides of the watch's limits. */
  limits?: Partial<WatchLimits>;
}

/** The end of stderr, where the error is, safe to store. */
export function stderrTail(stderr: string): string {
  return safeText(stderr, Infinity).slice(-500);
}

/** The last outcome object in the text. */
function parseOutcome(text: string): BrownoutOutcome | undefined {
  const match = text.match(/\{"brownout"\s*:\s*"(?:done|no-forward-fix)"[^\}]*\}/g)?.at(-1);
  if (!match) return undefined;
  try {
    return safeData(JSON.parse(match)) as BrownoutOutcome;
  } catch {
    return undefined;
  }
}

/** The report's word for how the run ended, unless it calls a failed run a success. */
function classify({ result, stream }: WatchedRun, report: AgentReport): string {
  const reported = report.exitClassification;
  const failed = result.exitCode !== 0;
  if (reported && !(failed && reported.startsWith("succe"))) return reported;
  if (!failed) return "succeeded";
  if (stream.refused) return "permission_fail";
  return result.exitCode === 143 || result.status === "timed_out" ? "timeout" : "failed";
}

function summarize(run: WatchedRun, durationMs: number): TirionRunResult {
  const { result, stream, stopReason, stoppedCommand } = run;
  const { stderr, report } = takeReport(result.stderr);
  const reportedMicros = report.costMicros ?? stream.costMicros ?? 0;
  // A run that was stopped did not succeed, whatever its process says.
  const exitCode = stopReason && result.exitCode === 0 ? 1 : result.exitCode;
  const exitClassification = stopReason ?? classify(run, report);
  const finalText = report.finalText ?? stream.text;

  return {
    status: stopReason ? "cancelled" : result.status,
    exitCode,
    exitClassification,
    stopReason,
    stoppedCommand: stoppedCommand === undefined ? undefined : safeText(stoppedCommand),
    refusedCommand: exitCode !== 0 && report.exitClassification === "permission_fail" ? report.refusedCommand : undefined,
    sessionId: report.sessionId ?? stream.sessionId ?? `session-${Date.now()}`,
    costMicros: reportedMicros,
    assumedCostMicros:
      reportedMicros > 0 ? undefined : Math.max(ASSUMED_MICROS_MINIMUM, ASSUMED_MICROS_PER_REQUEST * stream.requests),
    durationMs,
    finalText,
    outcome: parseOutcome(finalText),
    requests: stream.requests,
    lastEvents: stream.lastEvents,
    stdout: result.stdout.slice(-KEPT_OUTPUT_CHARS),
    stderr: stderr.slice(-KEPT_OUTPUT_CHARS),
    attempts: 1
  };
}

function finishedData(attempt: number, run: TirionRunResult): unknown {
  const { status, stdout, stderr, finalText, attempts, ...recorded } = run;
  return safeData({ attempt, ...recorded, stderr: stderrTail(stderr) });
}

/** Exactly one agent run. Retrying is the supervisor's job, which holds the limit. */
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
    attempt = 1,
    ledger,
    subagentId,
    subagentName,
    limits
  } = options;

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

  const run = await runWatched({ profile, task: fs.readFileSync(taskFilePath, "utf8"), workDir, limits });
  const summary = summarize(run, Date.now() - startTime);
  ledger?.append("tirion.finished", "completed", finishedData(attempt, summary));
  return summary;
}
