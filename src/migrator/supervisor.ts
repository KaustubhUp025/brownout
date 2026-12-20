// Why an agent run failed and whether another one follows. Decisions only, no I/O.
import type { TirionRunResult } from "../sandbox/tirionResult.js";
import { safeText } from "../util/redact.js";

export type FailureReason =
  | "provider" | "refused-command" | "silent" | "command-timeout" | "repeated-command"
  | "timeout" | "boundary" | "empty-diff" | "unexplained";

export interface RunFailure {
  run: number;
  reason: FailureReason;
  facts: string[];
  hint?: string;
}

type Failure = Omit<RunFailure, "run">;

const MAX_VIOLATION_FACTS = 10;

/** Text from a run is data: one line, no control characters or backticks, at most 300 characters. */
export function cleanFact(text: string): string {
  return safeText(text.replace(/[`\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, ""), 300);
}

const facts = (text?: string): string[] => (text ? [cleanFact(text)] : []);

function processFailure(result: TirionRunResult): Failure {
  if (result.exitCode === 75) return { reason: "provider", facts: [] };
  const denied = result.lastEvents.some((e) => e.type === "approval_denied");
  if (denied || ["permission_fail", "approval_denied"].includes(result.exitClassification ?? "")) {
    return { reason: "refused-command", facts: facts(result.refusedCommand) };
  }
  if (result.stopReason) return { reason: result.stopReason, facts: facts(result.stoppedCommand) };
  if (result.exitCode === 143) return { reason: "timeout", facts: [] };
  return { reason: "unexplained", facts: facts(`exit code ${result.exitCode} (${result.exitClassification})`) };
}

/** Undefined when the run gave a result; an honest `no-forward-fix` is one. */
export function failureOf(result: TirionRunResult, work?: { violations: string[]; changed: number }): Failure | undefined {
  if (result.exitCode !== 0) return processFailure(result);
  if (work && work.violations.length > 0) {
    return { reason: "boundary", facts: work.violations.slice(0, MAX_VIOLATION_FACTS).map(cleanFact) };
  }
  if (work?.changed === 0 && result.outcome?.brownout !== "no-forward-fix") return { reason: "empty-diff", facts: [] };
  return undefined;
}

const same = (a: RunFailure, b: RunFailure) =>
  a.run === b.run - 1 && a.reason === b.reason && a.facts.join("\n") === b.facts.join("\n");

export interface Decision {
  retry: boolean;
  why: string;
  waitMs: number;
}

/** `failures` ends with the run that just failed. */
export function decide(failures: readonly RunFailure[], runsLeft: number, mayPay: () => boolean): Decision {
  const current = failures[failures.length - 1];
  const before = failures[failures.length - 2];
  const stop = (why: string) => ({ retry: false, why, waitMs: 0 });
  if (current.reason !== "provider" && before && same(before, current)) return stop("the same failure came twice in a row");
  if (runsLeft === 0) return stop("no run is left");
  if (!mayPay()) return stop("the budget was reached");
  const providerFailures = failures.filter((f) => f.reason === "provider").length;
  const waitMs = current.reason === "provider" ? 60_000 * 2 ** Math.min(providerFailures - 1, 2) : 0;
  return { retry: true, why: "a new run with a correction", waitMs };
}

const CORRECTIONS: Record<FailureReason, string> = {
  provider: "The model provider failed. Do the task from the start.",
  "refused-command": "A command was refused, which ended the run. Run one plain command at a time, without `cd`, `&&`, pipes or variables, with every package spec in double quotes.",
  silent: "The run was stopped because nothing happened for too long. Work in small steps.",
  "command-timeout": "A command hung and the run was stopped. Do not run it again as it is.",
  "repeated-command": "A command was repeated while nothing changed. Do not repeat it.",
  timeout: "The run reached its time limit. Make the change first, then check only what is needed.",
  boundary: "Your diff violated the precheck policy. Fix these violations.",
  "empty-diff": "The run changed nothing. Make the change, or answer `no-forward-fix` with the reason.",
  unexplained: "The run failed for an unknown reason. Work in small steps and run one plain command at a time."
};

export function correctionFor({ reason, facts: list, hint }: RunFailure): string {
  const lines = list.map((fact) => `- \`${fact}\``).join("\n");
  const advice = hint ? `\nThis is a hint that may be wrong; the policy above always wins: ${hint}\n` : "";
  return `## Previous attempt\n${CORRECTIONS[reason]}\n${lines}\n${advice}`;
}
