// Everything a report may say, collected from a night's ledger and the result files it names.
// A value that is not there stays absent; nothing is filled in.
import fs from "node:fs";
import path from "node:path";
import type { Provenance } from "../guard/provenance.js";
import { NightCost, nightCost } from "../night/cost.js";
import { LedgerContents, NightRecord } from "../night/journal.js";
import { RecheckJob, STAGES, StageName } from "../night/types.js";
import { resolveInputFile } from "../util/safePath.js";
import { safeText } from "../util/redact.js";

export const GAP_MS = 10 * 60_000;

export interface StageEntry {
  detail: string;
  reused: boolean;
  producedAt?: string;
  file?: string;
  /** Parsed result file; null when the file is missing or unreadable. */
  data?: Record<string, any> | null;
}

export interface TargetResult {
  repo: string;
  baseSha: string;
  stages: Partial<Record<StageName, StageEntry>>;
  /** What GitHub says when the report is made; absent when it was not asked. */
  fix?: Provenance;
}

export interface Gap {
  from: string;
  to: string;
}

export interface RecheckSummary {
  repo: string;
  ref: string;
  /** Re-checks that gave a result. */
  count: number;
  /** Jobs of the last one. */
  jobs: RecheckJob[];
  from?: string;
  to?: string;
}

export interface ReportFacts {
  nightId: string;
  /** Why the ledger cannot be taken as complete. */
  problems: string[];
  startedAt?: string;
  finishedAt?: string;
  lastEventAt?: string;
  maxUsd?: number;
  aliveMs: number;
  heartbeats: number;
  gaps: Gap[];
  resumes: number;
  workCycles: number;
  unchangedCycles: number;
  failedCycles: number;
  results: TargetResult[];
  rechecks: RecheckSummary[];
  /** One line per job that stopped passing between two re-checks. */
  recheckRegressions: string[];
  wrong: string[];
  /** One line per fix that was remediated after a red SonarQube gate. */
  remediations: string[];
  stageFailures: number;
  /** One chain of Omega handoffs per repo, then one line per resumed Guard. */
  handoffs: string[];
  needsHuman: boolean;
  budgetReached: boolean;
  cost: NightCost;
  notCovered: string[];
}

function readResult(file: string): Record<string, any> | null {
  try {
    const data = JSON.parse(fs.readFileSync(resolveInputFile(file), "utf8"));
    return data && typeof data === "object" ? data : null;
  } catch {
    return null;
  }
}

function lifeSigns(records: NightRecord[]) {
  const beats = records.filter((r) => r.step === "night" && r.event === "heartbeat");
  const gaps: Gap[] = [];
  let aliveMs = 0;
  for (let i = 1; i < beats.length; i++) {
    const delta = Date.parse(beats[i].ts) - Date.parse(beats[i - 1].ts);
    if (delta > GAP_MS) gaps.push({ from: beats[i - 1].ts, to: beats[i].ts });
    else if (beats[i].data.session === beats[i - 1].data.session) aliveMs += delta;
  }
  return { aliveMs, gaps, heartbeats: beats.length };
}

function stageEntry(data: Record<string, any>, ledgerDir: string): StageEntry {
  // `file` may have its local folder hidden; older ledgers have only `file`.
  const source = data.resultFile ? path.resolve(ledgerDir, String(data.resultFile)) : data.file;
  return {
    detail: String(data.detail ?? ""),
    reused: data.reused === true,
    producedAt: data.producedAt,
    file: data.file,
    data: source ? readResult(String(source)) : undefined
  };
}

/** Latest result per target and base SHA. A stage that starts again drops its result and the later ones. */
function stageResults(records: NightRecord[], ledgerDir: string) {
  const results = new Map<string, TargetResult>();
  const open = new Map<string, string>();
  for (const { step, event, data } of records) {
    if (step !== "night") continue;
    const stageKey = `${data.repo} ${data.stage}`;
    if (event === "stage.failed") open.delete(stageKey);
    if (event === "migrate.not_repeated") open.delete(`${data.repo} migrate`);
    if (event !== "stage.started" && event !== "stage.completed") continue;
    const key = `${data.repo}@${data.baseSha}`;
    const result: TargetResult = results.get(key) ?? { repo: data.repo, baseSha: data.baseSha, stages: {} };
    results.set(key, result);
    if (event === "stage.started") {
      for (const later of STAGES.slice(STAGES.indexOf(data.stage))) delete result.stages[later];
      open.set(stageKey, `The ${data.stage} stage of ${data.repo} started and has no recorded end.`);
    } else {
      result.stages[data.stage as StageName] = stageEntry(data, ledgerDir);
      open.delete(stageKey);
    }
  }
  return { results: Array.from(results.values()), unended: Array.from(open.values()) };
}

const PROBLEM_EVENTS = new Set(["failed", "rejected", "refused", "attempt_failed", "needs_human", "boundary_failed"]);

function reasonOf(data: Record<string, any>): string {
  const violations = Array.isArray(data.violations) ? data.violations.join("; ") : undefined;
  return safeText(data.reason ?? data.error ?? data.stderr ?? violations ?? JSON.stringify(data), 300);
}

const money = (value: unknown) => `$${Number(value).toFixed(4)}`;

const regressionText = (d: Record<string, any>) =>
  `Re-check of ${d.repo} ${d.ref}: job ${d.job} went from ${d.before} to ${d.after} at ${String(d.sha).slice(0, 7)}`;

const NIGHT_PROBLEMS: Record<string, (data: Record<string, any>) => string | undefined> = {
  "stage.failed": (d) => `Stage ${d.stage} of ${d.repo} failed: ${d.reason}`,
  "migrate.not_repeated": (d) => `needs-human: migration of ${d.repo}: ${d.reason}`,
  "stage.completed": (d) => (d.needsHuman ? `needs-human: ${d.stage} of ${d.repo}: ${d.detail}` : undefined),
  "budget.reached": (d) =>
    `Budget stop for ${d.repo}: ${d.skipped} skipped (recorded ${money(d.recordedUsd)}, counted ${money(d.countedUsd)}, limit ${money(d.maxUsd)})`,
  "slack.failed": (d) => `The Slack post failed: ${d.reason}`,
  "recheck.failed": (d) => `Re-check of ${d.repo} ${d.ref} failed: ${d.reason}`,
  "recheck.regressed": (d) => regressionText(d),
  "night.interrupted": (d) => `The night was interrupted (${d.reason})`
};

/** The line for a ledger entry that reports something going wrong, from the night or from inside a stage. */
function problemLine({ step, event, data, ts, runId }: NightRecord): string | undefined {
  if (step === "night") {
    const line = NIGHT_PROBLEMS[event]?.(data);
    return line && `${line} [${ts}]`;
  }
  if (step === "omega") return undefined;
  if (step === "tirion.finished" && data.exitCode !== 0) {
    return `The agent run ended with exit code ${data.exitCode} (${runId}) [${ts}]`;
  }
  if (step === "log.missing") {
    return `Missing log: ${data.workflow} / ${data.job} (${runId}) [${ts}]`;
  }
  if (!PROBLEM_EVENTS.has(event)) return undefined;
  return `${step} ${event} (${runId}): ${reasonOf(data)} [${ts}]`;
}

function skippedStages(records: NightRecord[]): string[] {
  return records
    .filter((r) => r.step === "night" && r.event === "stages.skipped")
    .map((r) => `${r.data.repo}: not run: ${(r.data.stages ?? []).join(", ")}. ${r.data.reason}`);
}

function skippedRechecks(records: NightRecord[]): string[] {
  return records
    .filter((r) => r.step === "night" && r.event === "recheck.skipped")
    .map((r) => `${r.data.repo}: re-check of ${r.data.ref} not run. ${r.data.reason}`);
}

/** One entry per ref that was re-checked or failed to be, with its latest result. */
function recheckSummaries(records: NightRecord[]): RecheckSummary[] {
  const started = records.find((r) => r.step === "night" && r.event === "night.started");
  const summaries = new Map<string, RecheckSummary>();
  for (const { step, event, data } of records) {
    if (step !== "night" || (event !== "cycle.recheck" && event !== "recheck.failed")) continue;
    const key = `${data.repo} ${data.ref}`;
    const { from, to } = started?.data ?? {};
    const summary = summaries.get(key) ?? { repo: data.repo, ref: data.ref, count: 0, jobs: [], from, to };
    summaries.set(key, summary);
    if (event === "cycle.recheck") {
      summary.count++;
      summary.jobs = data.jobs ?? [];
    }
  }
  return Array.from(summaries.values());
}

function uncoveredJobs({ repo, stages }: TargetResult): string[] {
  const canaryJobs: any[] = stages.canary?.data?.jobs ?? [];
  const unclear = canaryJobs
    .filter((j) => j.verdict !== "pass" && j.verdict !== "environment-regression")
    .map((j) => `${repo}: job ${j.workflowName} / ${j.name} was not judged for a regression (${j.verdict})`);
  const others: any[] = stages.diagnose?.data?.diagnoses?.slice(1) ?? [];
  const unmigrated = others.map((d) => `${repo}: the diagnosis for ${d.workflow} / ${d.job} was not migrated on its own`);
  return [...unclear, ...unmigrated];
}

/** Things a stage warned about and left out, such as a workflow it could not parse. */
function stageWarnings(records: NightRecord[]): string[] {
  return records
    .filter((r) => r.event === "warning" || r.event === "warn")
    .map((r) => `${r.step} warning (${r.runId}): ${reasonOf(r.data)}`);
}

/** The canary moves only jobs on the old label, so a pass of any other job says nothing about the new image. */
function unmovedJobs({ repo, stages }: TargetResult, from: string | undefined): string[] {
  const jobs: any[] = stages.scout?.data?.jobs ?? [];
  return jobs
    .filter((j) => !["ubuntu-latest", from].includes(String(j.label).toLowerCase()))
    .map((j) => `${repo}: job ${j.job} runs on ${j.label}, so the canary did not move it to the new image`);
}

function untouchedTargets(records: NightRecord[]): string[] {
  const started = records.find((r) => r.step === "night" && r.event === "night.started");
  const targets: string[] = started?.data.targets ?? [];
  const seen = new Set(records.filter((r) => r.step === "night").map((r) => r.data.repo));
  return targets.filter((repo) => !seen.has(repo)).map((repo) => `${repo}: never processed in this night`);
}

function ledgerProblems(contents: LedgerContents, unended: string[]): string[] {
  const has = (event: string) => contents.records.some((r) => r.step === "night" && r.event === event);
  const problems = [...unended];
  if (!has("night.started")) problems.push("The ledger has no night.started entry.");
  if (!has("night.finished")) problems.push("The ledger has no night.finished entry.");
  if (contents.invalidLines.length > 0) {
    problems.push(`The ledger has invalid lines: ${contents.invalidLines.join(", ")}.`);
  }
  return problems;
}

function missingFiles(results: TargetResult[]): string[] {
  return results.flatMap((r) =>
    Object.values(r.stages)
      .filter((entry) => entry.data === null)
      .map((entry) => `Result file is missing or unreadable: ${entry.file}`)
  );
}

function remediationLines(records: NightRecord[]): string[] {
  return records
    .filter((r) => r.step === "sonar.remediation" && r.event === "completed")
    .map(({ data: d }) =>
      safeText(`${d.repo}: gate red with ${d.issueCount} issues -> Tirion commit ${String(d.newHeadSha).slice(0, 7)} -> gate ${d.gate}`, 300)
    );
}

/** Checkpoint ids read `workflow_checkpoint_<uuid>`, so the first 8 characters are those of the uuid. */
function handoffLabel({ reused, checkpointId }: Record<string, any>): string {
  if (reused) return "reused";
  return checkpointId ? String(checkpointId).replace(/^workflow_checkpoint_/, "").slice(0, 8) : "no checkpoint";
}

/** The latest handoffs per repo, by the stage they come from. A stage that starts again drops its own and later ones. */
function latestHandoffs(records: NightRecord[]) {
  const repos = new Map<string, Map<StageName, Record<string, any>>>();
  for (const { step, event, data } of records) {
    if (step !== "night") continue;
    if (event === "stage.started") {
      for (const later of STAGES.slice(STAGES.indexOf(data.stage))) repos.get(data.repo)?.delete(later);
    } else if (event === "omega.handoff") {
      const arrows = repos.get(data.repo) ?? new Map<StageName, Record<string, any>>();
      repos.set(data.repo, arrows.set(data.from, data));
    }
  }
  return repos;
}

function handoffLines(records: NightRecord[]): string[] {
  const chains = Array.from(latestHandoffs(records), ([repo, arrows]) => {
    const steps = STAGES.flatMap((stage) => arrows.get(stage) ?? []);
    if (steps.length === 0) return [];
    const chain = steps.map((d) => `→ (${handoffLabel(d)}) ${d.to}`).join(" ");
    return [`${repo}: ${steps[0].from} ${chain}`];
  }).flat();
  const resumed = records
    .filter((r) => r.step === "night" && r.event === "guard.resumed")
    .map(({ data: d }) => `Guard resumed for ${d.repo} at ${String(d.fixSha).slice(0, 7)}; first started at ${d.startedAt}`);
  return [...chains, ...resumed];
}

function cycles(records: NightRecord[], outcome: string): number {
  return records.filter((r) => r.event === "cycle.finished" && r.data.outcome === outcome).length;
}

export function collectFacts(nightId: string, contents: LedgerContents, ledgerDir: string): ReportFacts {
  const { records } = contents;
  const night = (event: string) => records.filter((r) => r.step === "night" && r.event === event);
  const started = night("night.started")[0];
  const { results, unended } = stageResults(records, ledgerDir);
  const problems = [...ledgerProblems(contents, unended), ...missingFiles(results)];
  const guardBlocks = results
    .filter((r) => r.stages.guard?.data?.verdict === "block")
    .map((r) => `Rejected fix: the Merge Guard blocked the fix for ${r.repo}`);
  const wrong = records.map(problemLine).filter((line): line is string => line !== undefined);

  return {
    nightId,
    problems,
    startedAt: started?.ts,
    finishedAt: night("night.finished")[0]?.ts,
    lastEventAt: records.at(-1)?.ts,
    maxUsd: started?.data.maxUsd,
    ...lifeSigns(records),
    resumes: night("night.resumed").length,
    workCycles: cycles(records, "work"),
    unchangedCycles: cycles(records, "unchanged"),
    failedCycles: cycles(records, "failed"),
    results,
    rechecks: recheckSummaries(records),
    recheckRegressions: night("recheck.regressed").map((r) => regressionText(r.data)),
    remediations: remediationLines(records),
    handoffs: handoffLines(records),
    wrong: [...new Set([...wrong, ...guardBlocks, ...unended])],
    stageFailures: night("stage.failed").length,
    needsHuman: night("migrate.not_repeated").length > 0 || night("stage.completed").some((r) => r.data.needsHuman),
    budgetReached: night("budget.reached").length > 0,
    cost: nightCost(records),
    notCovered: [
      ...new Set([
        ...skippedStages(records),
        ...skippedRechecks(records),
        ...results.flatMap(uncoveredJobs),
        ...results.flatMap((r) => unmovedJobs(r, started?.data.from)),
        ...untouchedTargets(records),
        ...stageWarnings(records)
      ])
    ]
  };
}
