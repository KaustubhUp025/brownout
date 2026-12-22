import { sanitizeTerminalOutput } from "../util/sanitize.js";

export type JobVerdict =
  | "environment-regression"
  | "both-fail"
  | "pass"
  | "canary-only-pass"
  | "incomplete"
  | "missing-in-canary"
  | "missing-in-control";

export interface JobExecutionResult {
  workflowName: string;
  name: string;
  conclusion: string | null;
  durationS: number;
  url: string;
  failedStep?: string;
  logExcerptPath?: string;
}

export interface CanaryJobComparison {
  workflowName: string;
  name: string;
  verdict: JobVerdict;
  canary: JobExecutionResult | null;
  control: JobExecutionResult | null;
}

export interface CanaryResult {
  repo: string;
  baseSha: string;
  sha7: string;
  from: string;
  to: string;
  timestamp: string;
  canaryPrUrl?: string;
  controlPrUrl?: string;
  canaryRunUrl?: string;
  controlRunUrl?: string;
  jobs: CanaryJobComparison[];
}

export function classifyVerdict(
  controlConclusion: string | null,
  canaryConclusion: string | null,
  controlPresent = true,
  canaryPresent = true
): JobVerdict {
  if (!controlPresent) {
    return "missing-in-control";
  }
  if (!canaryPresent) {
    return "missing-in-canary";
  }
  if (
    !controlConclusion ||
    !canaryConclusion ||
    controlConclusion === "cancelled" ||
    controlConclusion === "timed_out" ||
    canaryConclusion === "cancelled" ||
    canaryConclusion === "timed_out"
  ) {
    return "incomplete";
  }

  if (controlConclusion === "success" && canaryConclusion === "failure") {
    return "environment-regression";
  }
  if (controlConclusion === "failure" && canaryConclusion === "failure") {
    return "both-fail";
  }
  if (controlConclusion === "success" && canaryConclusion === "success") {
    return "pass";
  }
  if (controlConclusion === "failure" && canaryConclusion === "success") {
    return "canary-only-pass";
  }

  return "incomplete";
}

const MAX_EXCERPT_LINES = 60;
const MAX_EXCERPT_BYTES = 8192;

/** The index of the line the failure is reported on: the first exit code error, else the last `##[error]` line. */
function findErrorLine(lines: string[]): number {
  const exitIndex = lines.findIndex((line) => line.includes("##[error]Process completed with exit code"));
  if (exitIndex >= 0) return exitIndex;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].includes("##[error]")) return i;
  }
  return -1;
}

/**
 * The lines of the failing step, ending at the error line: from the nearest `##[group]Run ` line above it, at most 60 lines.
 * When the text is over 8192 bytes, lines are dropped from the start, so that the error at the end stays.
 */
function excerptEndingAtError(lines: string[], errorIndex: number): string {
  let start = Math.max(0, errorIndex - (MAX_EXCERPT_LINES - 1));
  for (let i = errorIndex; i >= start; i--) {
    if (lines[i].includes("##[group]Run ")) {
      start = i;
      break;
    }
  }

  const kept = lines.slice(start, errorIndex + 1).map((line) => sanitizeTerminalOutput(line));
  while (kept.length > 1 && Buffer.byteLength(kept.join("\n"), "utf8") > MAX_EXCERPT_BYTES) {
    kept.shift();
  }
  const text = kept.join("\n");
  const buf = Buffer.from(text, "utf8");
  return buf.length > MAX_EXCERPT_BYTES ? buf.subarray(buf.length - MAX_EXCERPT_BYTES).toString("utf8") : text;
}

export function extractLogExcerpt(rawLog: string, failedStepName?: string): string {
  if (!rawLog) return "";
  const lines = rawLog.split(/\r?\n/);

  const errorIndex = findErrorLine(lines);
  if (errorIndex >= 0) return excerptEndingAtError(lines, errorIndex);

  let stepLines: string[] = [];
  if (failedStepName) {
    let capturing = false;
    for (const line of lines) {
      if (line.includes(`##[group]Run ${failedStepName}`) || line.includes(failedStepName)) {
        capturing = true;
      } else if (capturing && line.includes("##[group]")) {
        break;
      }
      if (capturing) {
        stepLines.push(line);
      }
    }
  }

  if (stepLines.length === 0) {
    stepLines = lines;
  }

  const last60 = stepLines.slice(-60);
  const sanitized = last60.map((line) => sanitizeTerminalOutput(line)).join("\n");

  const buf = Buffer.from(sanitized, "utf8");
  if (buf.length > 8192) {
    return buf.subarray(0, 8192).toString("utf8");
  }
  return sanitized;
}
