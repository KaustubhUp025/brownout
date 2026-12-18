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

export function extractLogExcerpt(rawLog: string, failedStepName?: string): string {
  if (!rawLog) return "";
  const lines = rawLog.split(/\r?\n/);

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
