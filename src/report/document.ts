// Turns the facts into blocks of text and links. Escaping happens only in render.ts.
import { GUARD_CONTEXT, SONAR_INTEGRATION_ID } from "../github/ready.js";
import { MergedProvenance, Provenance, mergeHolds, pinnedSonarCheck } from "../guard/provenance.js";
import { UNKNOWN_COST_USD } from "../night/cost.js";
import type { RecheckSummary, ReportFacts, StageEntry, TargetResult } from "./facts.js";
import { forAPerson } from "./forAPerson.js";
import type { FirstPage, PageRow } from "./firstPage.js";

export interface Link {
  url: unknown;
  label: unknown;
}

export type Part = string | Link;

export interface Block {
  type: "lead" | "warning" | "heading" | "subheading" | "item" | "text";
  parts: Part[];
}

const block = (type: Block["type"]) => (...parts: Part[]): Block => ({ type, parts });
const heading = block("heading");
const item = block("item");
const text = block("text");

const value = (v: unknown): string => (v === undefined || v === null || v === "" ? "not recorded" : String(v));
const link = (label: unknown, url: unknown): Part => (url ? { label, url } : `${value(label)} (no link recorded)`);
const dollars = (v: number) => `$${v.toFixed(4)}`;

function duration(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

const VERDICT_NOTES: Record<string, (repo: string) => string> = {
  block: (repo) => `the Merge Guard blocked the fix for ${repo}`,
  review: (repo) => `the Merge Guard asks you to review the fix for ${repo}`,
  pass: (repo) => `the fix pull request for ${repo} is waiting for your review`
};

export function verdictOf(result: TargetResult): string | undefined {
  return result.stages.guard?.data?.verdict;
}

/** The note for a Guard pass, by what the report knows of the merge, as `armState` does. */
function passNote(result: TargetResult): string | undefined {
  const { repo, fix } = result;
  if (fix?.outcome === "merged") {
    return mergeHolds(fix) ? undefined : `the merge of the fix for ${repo} needs a look`;
  }
  if (fix?.outcome === "closed") return `the fix pull request for ${repo} was closed without a merge`;
  if (result.stages.guard?.data?.armed !== true) return VERDICT_NOTES.pass(repo);
  if (!fix || fix.outcome === "unknown") return `the fix pull request for ${repo} is armed; its merge state was not read from GitHub`;
  return `the fix pull request for ${repo} is armed and GitHub has not merged it yet`;
}

/** For a result without a Merge Guard verdict: what keeps it from counting as "no regression". */
function unguardedNote({ repo, stages }: TargetResult): string | undefined {
  const canary = stages.canary?.data;
  // null is an unreadable file, which `problems` reports already.
  if (canary === null) return undefined;
  if (!canary) return `the canary result for ${repo} is not recorded`;
  const regressed = (canary.jobs ?? []).filter((j: any) => j.verdict === "environment-regression").length;
  if (regressed === 0) return undefined;
  const fix = stages.migrate?.data?.prUrl ? "its fix pull request was not checked to the end" : "there is no fix";
  return `${regressed} job(s) regressed in ${repo} and ${fix}`;
}

export function attentionLine(facts: ReportFacts): string {
  const notes: string[] = [];
  if (facts.problems.length > 0) notes.push("the ledger of this night is incomplete");
  for (const result of facts.results) {
    const verdict = verdictOf(result);
    const verdictNote = VERDICT_NOTES[verdict ?? ""];
    const note = verdict === "pass" ? passNote(result) : verdictNote ? verdictNote(result.repo) : unguardedNote(result);
    if (note) notes.push(note);
  }
  notes.push(...facts.recheckRegressions);
  if (facts.needsHuman) notes.push("a human is needed");
  if (facts.stageFailures > 0) notes.push(`${facts.stageFailures} stage failure(s)`);
  if (facts.budgetReached) notes.push("the budget was reached");
  if (facts.gaps.length > 0) notes.push(`${facts.gaps.length} gap(s) of more than 10 minutes`);
  if (notes.length === 0 && facts.wrong.length > 0) notes.push("problems were recorded (see What went wrong)");
  return notes.length > 0 ? `Needs your attention: ${notes.join("; ")}.` : "Nothing needs your attention.";
}

function runFacts(facts: ReportFacts): Block[] {
  const gaps = facts.gaps.map((g) => item(`Gap: no heartbeat from ${g.from} to ${g.to}`));
  return [
    heading("Run facts"),
    item(`Night: ${facts.nightId}`),
    item(`Start: ${value(facts.startedAt)}`),
    item(`End: ${value(facts.finishedAt)}`),
    ...(facts.finishedAt ? [] : [item(`Last recorded event: ${value(facts.lastEventAt)}`)]),
    item(`Time alive (from ${facts.heartbeats} heartbeats): ${duration(facts.aliveMs)}`),
    item(`Gaps over 10 minutes: ${facts.gaps.length}`),
    ...gaps,
    item(`Resumes: ${facts.resumes}`),
    item(`Cycles with work: ${facts.workCycles}`),
    item(`Unchanged cycles: ${facts.unchangedCycles}`),
    item(`Failed cycles: ${facts.failedCycles}`)
  ];
}

function reuseNote(entry: StageEntry | undefined): Block[] {
  if (!entry?.reused) return [];
  return [item(`Reused: this result was saved at ${value(entry.producedAt)}, before this night started`)];
}

function regressions({ stages }: TargetResult): Block[] {
  const canary = stages.canary;
  if (!canary?.data) return [item("Regressed jobs: not recorded")];
  const regressed = (canary.data.jobs ?? []).filter((j: any) => j.verdict === "environment-regression");
  const runLinks = (j: any): Part[] => [
    link(`${value(canary.data?.from)} run`, j.control?.url),
    ", ",
    link(`${value(canary.data?.to)} run`, j.canary?.url)
  ];
  const rows = regressed.map((j: any) => item(`Regressed job: ${j.workflowName} / ${j.name}: `, ...runLinks(j)));
  const unjudged = (canary.data.jobs ?? []).filter((j: any) => j.verdict !== "pass" && j.verdict !== "environment-regression");
  const none = unjudged.length > 0 ? "none among the judged jobs." : "none.";
  return [
    ...reuseNote(canary),
    ...(rows.length > 0 ? rows : [item(`Regressed jobs: ${none} ${canary.detail}`)]),
    ...unjudged.flatMap((j: any) => [
      item(`Not judged: ${j.workflowName} / ${j.name}: ${j.verdict}: `, ...runLinks(j)),
      ...failedSteps(j, canary.data?.from, canary.data?.to)
    ])
  ];
}

/** For a job that failed on both images: the step of each, and a warning when they differ. */
function failedSteps(job: any, from: unknown, to: unknown): Block[] {
  if (job.verdict !== "both-fail") return [];
  const [before, after] = [job.control?.failedStep, job.canary?.failedStep];
  const rows = [item(`Failed steps: ${value(from)}: ${value(before)}; ${value(to)}: ${value(after)}`)];
  const differ = before && after && before !== after;
  return differ ? [...rows, item("The failed steps differ, so a problem of the new image may be hidden here.")] : rows;
}

function causes({ stages }: TargetResult): Block[] {
  return (stages.diagnose?.data?.diagnoses ?? []).flatMap((d: any) => [
    item(`Cause for ${d.workflow} / ${d.job}: ${d.component} (${d.kind}), found by ${d.method}, confidence ${d.confidence}`),
    ...(d.evidence ?? []).slice(0, 5).map((line: string) => item(`Evidence: ${line}`))
  ]);
}

function fixPr({ stages }: TargetResult): Block[] {
  const migration = stages.migrate?.data;
  if (!migration) return [item("Fix pull request: none recorded")];
  const pr = migration.prUrl
    ? item("Fix pull request: ", link(`#${migration.prNumber}`, migration.prUrl))
    : item(`Fix pull request: none. Outcome ${value(migration.outcome)}: ${value(migration.reason ?? migration.summary)}`);
  return [pr, ...reuseNote(stages.migrate)];
}

function jobResults({ stages }: TargetResult): Block[] {
  const verification = stages.verify?.data;
  if (!verification) return [item("Job results on both images: not recorded")];
  const rows = (["old", "new"] as const).flatMap((lane) =>
    (verification.jobs?.[lane] ?? []).map((job: any) =>
      item(
        `${lane === "old" ? verification.from : verification.to}: ${job.workflowName} / ${job.name}: ${value(job.conclusion)} `,
        link("run", job.url)
      )
    )
  );
  const gate = verification.gate;
  return [
    item(`Verified fix SHA: ${value(verification.fixSha)}`),
    ...reuseNote(stages.verify),
    ...rows,
    item(`SonarQube gate: ${value(gate?.status)} (analysed ${value(gate?.analysedSha)})`)
  ];
}

function guardResult({ stages }: TargetResult): Block[] {
  const record = stages.guard?.data;
  if (!record) return [item("Merge Guard: no verdict recorded")];
  const failed = (record.checks ?? []).filter((c: any) => c.status !== "pass");
  return [
    item(`Merge Guard: ${value(record.verdict).toUpperCase()}`),
    ...failed.map((c: any) => item(`Check ${c.id}: ${c.status}: ${c.detail}`))
  ];
}

function sonarKey(gate: any): Part {
  if (!gate) return "SonarQube gate not recorded";
  const label = `SonarQube gate ${value(gate.status)}`;
  if (!gate.projectKey || !gate.pullRequest) return `${label} (no link recorded)`;
  const [id, pr] = [gate.projectKey, gate.pullRequest].map((v) => encodeURIComponent(String(v)));
  return { label, url: `https://sonarcloud.io/dashboard?id=${id}&pullRequest=${pr}` };
}

/** What GitHub merged, and what held on the fix SHA. */
function mergedState(record: Record<string, any>, fix: MergedProvenance): string {
  const sonar = pinnedSonarCheck(fix.checksAtMerge)?.conclusion;
  const guard = fix.statusesAtMerge.find((s) => s.context === GUARD_CONTEXT)?.state;
  const head = fix.headMatches ? "matches" : "DOES NOT MATCH";
  const main = fix.forkMainUnchanged ? "unchanged" : "MOVED";
  return [
    `merged into ${fix.base} by GitHub at ${value(fix.mergedAt)} as ${value(fix.mergeCommit?.slice(0, 7))}`,
    `at merge: SonarCloud (app ${SONAR_INTEGRATION_ID}) ${value(sonar)}, ${GUARD_CONTEXT} ${value(guard)}`,
    `head ${head} the armed SHA`,
    `fork main ${main}`,
    `diff sha256 ${value(record.receipt?.diffSha256?.slice(0, 12))}`
  ].join("; ");
}

/** Armed, merged (as GitHub says now) or not armed and why. */
function armState(record: Record<string, any>, fix: Provenance | undefined): string {
  if (fix?.outcome === "merged") return mergedState(record, fix);
  if (fix?.outcome === "closed") return fix.closedAt ? `closed without a merge at ${fix.closedAt}` : "closed without a merge";
  if (record.armed !== true) return `not armed: ${value(record.notArmedReason)}`;
  if (!fix) return "armed";
  return fix.outcome === "unknown" ? "armed (merge state not read from GitHub)" : "armed, not merged yet";
}

/** The two keys GitHub needs before it merges into `ready/<label>`. */
function twoKeys({ stages, fix }: TargetResult): Block[] {
  const record = stages.guard?.data;
  if (!record) return [];
  const guard = `brownout/guard ${value(record.verdict).toUpperCase()}`;
  return [item("Two keys: ", sonarKey(stages.verify?.data?.gate), ", ", guard, ", ", armState(record, fix))];
}

function targetResult(result: TargetResult): Block[] {
  return [
    block("subheading")(`${result.repo} at ${value(result.baseSha).slice(0, 7)}`),
    ...[regressions, causes, fixPr, jobResults, guardResult, twoKeys].flatMap((section) => section(result))
  ];
}

/** One entry per target that needs a person; no section when none does. */
function forAPersonSection(results: TargetResult[]): Block[] {
  const entries = results.flatMap(forAPerson);
  if (entries.length === 0) return [];
  return [
    heading("For a person"),
    ...entries.flatMap((e) => [
      block("subheading")(`${e.repo} at ${value(e.baseSha).slice(0, 7)}`),
      ...e.broke.map((line) => item(`What broke: ${line}`)),
      item(`Why Brownout stopped: ${e.why}`),
      item("Next step: ", ...e.next)
    ])
  ];
}

function listSection(title: string, lines: string[], empty: string): Block[] {
  return [heading(title), ...(lines.length > 0 ? lines.map((line) => item(line)) : [text(empty)])];
}

/** The last result of a re-check on one image, naming every job that did not pass. */
function imageResult({ jobs }: RecheckSummary, side: "fromResult" | "toResult"): string {
  const failed = jobs.filter((job) => job[side] !== "success").map((job) => `${job.name}: ${job[side]}`);
  const passed = `${jobs.length - failed.length} of ${jobs.length} jobs success`;
  return failed.length > 0 ? `${passed} (${failed.join(", ")})` : passed;
}

function recheckLine(summary: RecheckSummary): string {
  const { repo, ref, count, from, to } = summary;
  const head = `${repo} ${ref}: ${count} re-check(s)`;
  if (count === 0) return `${head}; no result`;
  const results = `${value(from)} ${imageResult(summary, "fromResult")}; ${value(to)} ${imageResult(summary, "toResult")}`;
  return `${head}; last result: ${results}`;
}

function costSection({ cost, maxUsd }: ReportFacts): Block[] {
  return [
    heading("Cost"),
    item(`Recorded cost: ${dollars(cost.recordedUsd)}`),
    item(`Runs with unknown cost: ${cost.unknownRuns}`),
    ...(cost.calculatedUsd === undefined
      ? []
      : [item(`Calculated from tokens at list price: ${dollars(cost.calculatedUsd)} (not billed; not part of the recorded cost or the budget count)`)]),
    item(`Counted against the budget: ${dollars(cost.countedUsd)} (a run with unknown cost counts as its assumed cost, at least ${dollars(UNKNOWN_COST_USD)})`),
    item(`Budget: ${maxUsd === undefined ? "not recorded" : dollars(maxUsd)}`),
    text("The budget is checked before a run starts, so a single attempt can go over the limit.")
  ];
}

const rowItem = ({ repo, status, what, next }: PageRow): Block =>
  item(`${repo}: ${status}. `, ...what, ...(next ? [" ", ...next] : []));

function rowSection(title: string, rows: PageRow[]): Block[] {
  return rows.length > 0 ? [heading(title), ...rows.map(rowItem)] : [];
}

/** The first page as Markdown blocks, ending with the heading above the evidence. */
export function pageBlocks(page: FirstPage): Block[] {
  return [
    heading("Good morning"),
    text(page.sentence),
    ...page.warnings.map((w) => block("warning")(w)),
    ...rowSection("Needs you", page.needsYou),
    ...rowSection("The other repositories", page.others),
    heading("About the run"),
    text(page.run),
    heading("Full evidence")
  ];
}

export function buildDocument(facts: ReportFacts): Block[] {
  const nothingWrong =
    facts.problems.length > 0 ? "No problem entry was found, but the ledger is incomplete." : "Nothing was recorded.";
  const results = facts.results.flatMap(targetResult);
  const attention = attentionLine(facts);
  return [
    block("lead")(attention),
    ...facts.problems.map((p) => block("warning")(`Incomplete record: ${p}`)),
    ...runFacts(facts),
    heading("Result per target"),
    ...(results.length > 0 ? results : [text("No stage result is recorded.")]),
    ...forAPersonSection(facts.results),
    ...((facts.remediations ?? []).length > 0
      ? [heading("SonarQube remediation"), ...facts.remediations.map((line) => item(line))]
      : []),
    ...listSection("Re-checks", facts.rechecks.map(recheckLine), "No re-check is recorded."),
    ...listSection("Omega handoffs", facts.handoffs, "No handoff is recorded."),
    ...listSection("What went wrong", [...facts.wrong], nothingWrong),
    ...costSection(facts),
    ...listSection("Not covered", facts.notCovered, "No skipped work is recorded.")
  ];
}
