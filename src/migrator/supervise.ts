// The loop around the agent runs: the one place that retries.
import type { ModelProvider } from "@future-agi/omega-core";
import type { BoundaryResult } from "../boundary/index.js";
import type { TirionRunResult } from "../sandbox/tirionResult.js";
import { stderrTail } from "../sandbox/tirionResult.js";
import type { Ledger } from "../store/ledger.js";
import type { AgentRuns } from "./agentRuns.js";
import { askForHint, defaultHintModel } from "./askForHint.js";
import { RunFailure, correctionFor, decide, failureOf } from "./supervisor.js";

export interface SupervisorHooks {
  /** Asked before every agent run and before the model question. */
  mayPay?: () => boolean;
  wait?: (ms: number) => Promise<void>;
  /** Answers the one question about an unexplained failure; by default the model of the key. */
  hintModel?: ModelProvider;
}

export interface SuperviseOptions extends SupervisorHooks {
  runs: AgentRuns;
  ledger: Ledger;
  writeTask: (correction?: string) => void;
  run: () => Promise<TirionRunResult>;
  cleanUp: () => void;
  checkWork: () => Promise<BoundaryResult>;
  needsPerson: (boundary: BoundaryResult) => boolean;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function gaveUp(failures: readonly RunFailure[], why: string): Error {
  const runs = failures.map((f) => `run ${f.run}: ${f.reason}`).join(", ");
  const last = failures[failures.length - 1]?.facts.join("; ") ?? "";
  return new Error(`The supervisor gave up: ${why}. ${runs}. ${last}`);
}

function changedCount({ changeSet }: BoundaryResult): number {
  if (!changeSet) return 0;
  return Object.keys(changeSet.added).length + Object.keys(changeSet.modified).length + changeSet.deleted.length;
}

async function oneRun(options: SuperviseOptions) {
  const { runs, ledger, mayPay = () => true } = options;
  if (runs.left > 0 && !mayPay()) throw gaveUp(runs.failures, "the budget was reached");
  const last = runs.failures[runs.failures.length - 1];
  if (last) options.cleanUp();
  options.writeTask(last && correctionFor(last));
  const result = await options.run();
  if (result.exitCode !== 0) {
    const { exitCode, exitClassification: classification } = result;
    ledger.append("run_tirion", "failed", { exitCode, classification, stderr: stderrTail(result.stderr) });
  }
  const boundary = result.exitCode === 0 ? await options.checkWork() : undefined;
  return { result, boundary };
}

/** Asks the model about an unexplained failure, once per fix. Returns whether it asked. */
async function askAbout(options: SuperviseOptions, failure: RunFailure, result: TirionRunResult): Promise<boolean> {
  const { runs, ledger, mayPay = () => true } = options;
  if (failure.reason !== "unexplained" || runs.asked) return false;
  const model = options.hintModel ?? defaultHintModel();
  if (!model || !mayPay()) return false;
  runs.markAsked();
  const hint = await askForHint(model, result, ledger);
  if (hint) runs.addHint(failure.run, hint);
  return true;
}

export async function supervise(options: SuperviseOptions) {
  const { runs, ledger, mayPay = () => true, wait = sleep } = options;
  for (;;) {
    const { result, boundary } = await oneRun(options);
    const work = boundary && { violations: boundary.violations, changed: changedCount(boundary) };
    const failure = failureOf(result, work);
    const person = boundary !== undefined && options.needsPerson(boundary);
    const record = (retry: boolean, why: string, askedModel = false) =>
      ledger.append("supervisor.decision", "completed", {
        run: runs.used,
        reason: failure?.reason ?? "none",
        facts: failure?.facts ?? [],
        decision: retry ? "retry" : "stop",
        why,
        askedModel
      });
    if (boundary && !failure) {
      record(false, person ? "a person is needed" : "the run gave a result");
      return { result, boundary };
    }
    if (!failure) throw new Error("The run ended without a result.");
    const failed = { run: runs.used, ...failure };
    runs.addFailure(failed);
    const decision = decide(runs.failures, runs.left, mayPay);
    record(decision.retry, decision.why, decision.retry && (await askAbout(options, failed, result)));
    if (!decision.retry) {
      // Work that still needs a person is a result: the migration ends as needs-human.
      if (boundary && person) return { result, boundary };
      throw gaveUp(runs.failures, decision.why);
    }
    if (decision.waitMs > 0) await wait(decision.waitMs);
  }
}
