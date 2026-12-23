// The first page of the report: what a busy engineer reads, one row per result. Pure and data only:
// every value comes from the facts, there is no HTML and no escaping (render.ts does that).
import { mergeHolds } from "../guard/provenance.js";
import type { Part } from "./document.js";
import type { ReportFacts, TargetResult } from "./facts.js";
import { diagnosisOf, exampleFor, regressedJobs } from "./forAPerson.js";

export interface PageRow {
  repo: string;
  status: string;
  tone: "pass" | "block" | "review" | "quiet";
  /** Parts, not a string, because a merged row links its pull request. */
  what: Part[];
  next?: Part[];
}

export interface FirstPage {
  date: string;
  scope: string[];
  sentence: string;
  warnings: string[];
  needsYou: PageRow[];
  others: PageRow[];
  run: string;
}

type Data = Record<string, any>;

/** What a rule says about one result, before the repo name is known. */
type Verdict = Omit<PageRow, "repo"> & { where: "needsYou" | "others" };
type Rule = (result: TargetResult) => Verdict | undefined;

const GITHUB = "https://github.com/";
const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December"
];
const NO_CAUSE = "The cause is not known.";
const NO_SUGGESTION = "Decide; there is no tested suggestion.";
const OTHERS_ORDER = ["Merged", "No regression", "Not judged"];
const TEST_CHECKS = new Set(["runs", "jobs_success", "regression_fixed"]);

const plural = (n: number, one: string, many: string): string => (n === 1 ? one : many);
const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() !== "" ? v.trim() : undefined);
const shortName = (repo: string): string => repo.slice(repo.lastIndexOf("/") + 1);
const guardVerdict = (result: TargetResult): unknown => result.stages.guard?.data?.verdict;
const jobsOf = (result: TargetResult): Data[] => {
  const jobs = result.stages.canary?.data?.jobs;
  return Array.isArray(jobs) ? jobs.filter((j) => j && typeof j === "object") : [];
};

function parsedTime(timestamp: string | undefined): Date | undefined {
  if (!timestamp) return undefined;
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

const two = (n: number): string => String(n).padStart(2, "0");
const clock = (date: Date): string => `${two(date.getUTCHours())}:${two(date.getUTCMinutes())}`;

function duration(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

function dateOf({ startedAt, nightId }: ReportFacts): string {
  const date = parsedTime(startedAt);
  if (!date) return nightId;
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}

/** The images of the first canary result that can be read. */
function imagesOf({ results }: ReportFacts): string | undefined {
  for (const { stages } of results) {
    const from = str(stages.canary?.data?.from);
    const to = str(stages.canary?.data?.to);
    if (from && to) return `${from} to ${to}`;
  }
  return undefined;
}

function scopeOf(facts: ReportFacts): string[] {
  const count = new Set(facts.results.map((r) => r.repo)).size;
  const repos = count > 0 ? [`${count} ${plural(count, "repository", "repositories")}`] : [];
  const images = imagesOf(facts);
  return images ? [...repos, images] : repos;
}

/** `#3`, or `the fix` without a number; a link only to github.com. */
function fixRef(result: TargetResult, atStart = false): Part {
  const migration = result.stages.migrate?.data;
  const number = migration?.prNumber;
  const known = number !== undefined && number !== null && number !== "";
  const label = known ? `#${String(number)}` : atStart ? "The fix" : "the fix";
  const url = migration?.prUrl;
  return typeof url === "string" && url.startsWith(GITHUB) ? { label, url } : label;
}

const hasFixPullRequest = (result: TargetResult): boolean => str(result.stages.migrate?.data?.prUrl) !== undefined;

function signatureTool(diagnosis: Data): string | undefined {
  const signature = str(diagnosis.signatureId);
  return signature?.startsWith("removed-tool-") ? signature.slice("removed-tool-".length) : undefined;
}

function isRemovedTool(diagnosis: Data): boolean {
  return diagnosis.kind === "removed-tool" || signatureTool(diagnosis) !== undefined;
}

/** One sentence for the diagnosis of a regressed job. */
function causeSentence(diagnosis: Data | undefined, to: string): string {
  const component = str(diagnosis?.component);
  if (!diagnosis || !component || component === "unknown") return NO_CAUSE;
  if (diagnosis.kind === "os-support") return `${component} does not support ${to}.`;
  if (diagnosis.kind === "removed-tool") return `${signatureTool(diagnosis) ?? component} is no longer installed on ${to}.`;
  const model = diagnosis.method === "llm" ? " Read from the log by a model." : "";
  return `Likely cause: ${component} (${str(diagnosis.kind) ?? "unknown"}).${model}`;
}

/** The `what` of a row that needs a person: each different sentence once. */
function causes(result: TargetResult): Part[] {
  const jobs = regressedJobs(result);
  const to = str(result.stages.canary?.data?.to) ?? "the new image";
  const sentences = [...new Set(jobs.map((job) => causeSentence(diagnosisOf(result, job), to)))];
  const text = sentences.length > 0 ? sentences.join(" ") : NO_CAUSE;
  // The count goes at the end, inside the last sentence: `x does not support y (2 jobs).`
  return [jobs.length > 1 ? `${text.replace(/\.$/, "")} (${jobs.length} jobs).` : text];
}

function runStepSuggestion(diagnosis: Data): string | undefined {
  const item = (Array.isArray(diagnosis.fixSurface) ? diagnosis.fixSurface : []).find((f: Data) => f?.kind === "run-step");
  const tool = signatureTool(diagnosis);
  const example = item && tool ? exampleFor(item.declared, tool) : undefined;
  return example ? `Change ${item.path}:${item.line} to ${example.replace(/^run:\s+/, "")} (not tested).` : undefined;
}

function packageSuggestion(diagnosis: Data): string | undefined {
  const surface: Data[] = Array.isArray(diagnosis.fixSurface) ? diagnosis.fixSurface : [];
  const component = str(diagnosis.component);
  const onlyScripts = surface.length > 0 && surface.every((f) => f?.kind === "npm-script");
  const undeclared = String(diagnosis.reason ?? "").includes("does not declare");
  return component && onlyScripts && undeclared ? `Add ${component} to package.json (not tested).` : undefined;
}

/** Always from data: a tested example is never invented. */
function suggestion(result: TargetResult): string {
  for (const job of regressedJobs(result)) {
    const diagnosis = diagnosisOf(result, job);
    if (diagnosis && isRemovedTool(diagnosis)) {
      const found = runStepSuggestion(diagnosis) ?? packageSuggestion(diagnosis);
      if (found) return found;
    }
  }
  return NO_SUGGESTION;
}

/** Why a blocked fix must not be merged. */
function blockReason(result: TargetResult): string {
  const checks: Data[] = Array.isArray(result.stages.guard?.data?.checks) ? result.stages.guard?.data?.checks : [];
  const failing = checks.filter((c) => c && c.status !== "pass").map((c) => String(c.id));
  if (failing.some((id) => TEST_CHECKS.has(id))) return "its jobs do not all pass.";
  return failing.length > 0 ? `the Merge Guard blocked it (${failing.join(", ")}).` : "the Merge Guard blocked it.";
}

const needs = (result: TargetResult, status: string, tone: PageRow["tone"], next: Part[]): Verdict => ({
  where: "needsYou",
  status,
  tone,
  what: causes(result),
  next
});

const other = (status: string, tone: PageRow["tone"], what: Part[]): Verdict => ({ where: "others", status, tone, what });

const mergedRule: Rule = (result) => {
  const { fix } = result;
  if (fix?.outcome !== "merged") return undefined;
  if (guardVerdict(result) === "pass" && mergeHolds(fix)) {
    const earlier = result.stages.migrate?.reused === true ? ", a fix from an earlier run" : "";
    return other("Merged", "pass", [fixRef(result), ` into ${fix.base}${earlier}`]);
  }
  return needs(result, "Check the merge", "block", [fixRef(result, true), " was merged, but not every proof holds."]);
};

function blockedRow(result: TargetResult): Verdict {
  const earlier = result.stages.migrate?.reused === true ? ", a fix from an earlier run: " : ": ";
  return needs(result, "Blocked", "block", ["Do not merge ", fixRef(result), earlier, blockReason(result)]);
}

const closedRow = (result: TargetResult): Verdict => needs(result, "Closed", "review", [fixRef(result, true), " was closed without a merge."]);

function passedRow(result: TargetResult): Verdict {
  const { fix } = result;
  if (fix?.outcome === "closed") return closedRow(result);
  const unread = !fix || fix.outcome === "unknown";
  const next = unread ? " passed; its merge state was not read." : " passed, but GitHub has not merged it yet.";
  return needs(result, "Not merged", "review", [fixRef(result, true), next]);
}

const guardRule: Rule = (result) => {
  switch (guardVerdict(result)) {
    case "block":
      return blockedRow(result);
    case "review":
      if (result.fix?.outcome === "closed") return closedRow(result);
      return needs(result, "Your decision", "review", ["Review ", fixRef(result), " and decide."]);
    case "pass":
      return passedRow(result);
    default:
      return undefined;
  }
};

const noCanaryRule: Rule = (result) => {
  if (result.stages.canary?.data) return undefined;
  return { where: "needsYou", status: "No result", tone: "review", what: ["The comparison has no readable result."] };
};

const regressedRule: Rule = (result) => {
  if (regressedJobs(result).length === 0) return undefined;
  if (hasFixPullRequest(result)) return needs(result, "Not finished", "review", [fixRef(result, true), " was not checked to the end."]);
  return needs(result, "No fix", "review", [suggestion(result)]);
};

const quietRule: Rule = (result) => {
  const jobs = jobsOf(result);
  if (jobs.length === 0 || !jobs.every((j) => j.verdict === "pass")) return undefined;
  return other("No regression", "quiet", ["every compared job passes on both images"]);
};

const notJudgedRule = (result: TargetResult): Verdict => {
  const failing = jobsOf(result).filter((j) => j.verdict !== "pass");
  const both = failing.length > 0 && failing.every((j) => j.verdict === "both-fail");
  return other("Not judged", "quiet", [both ? "fails on both images" : "no clear result"]);
};

const RULES: Rule[] = [mergedRule, guardRule, noCanaryRule, regressedRule, quietRule];

function judge(result: TargetResult): Verdict {
  for (const rule of RULES) {
    const verdict = rule(result);
    if (verdict) return verdict;
  }
  return notJudgedRule(result);
}

/** The name without its owner; with the owner and the base SHA when the short name would be ambiguous. */
function nameOf(result: TargetResult, results: TargetResult[]): string {
  const same = results.filter((r) => shortName(r.repo) === shortName(result.repo));
  return same.length > 1 ? `${result.repo} at ${result.baseSha.slice(0, 7)}` : shortName(result.repo);
}

interface Placed {
  repo: string;
  where: Verdict["where"];
  row: PageRow;
}

function placeAll(results: TargetResult[]): Placed[] {
  return results.map((result) => {
    const { where, ...rest } = judge(result);
    return { repo: result.repo, where, row: { repo: nameOf(result, results), ...rest } };
  });
}

const blockFirst = (a: Placed, b: Placed): number => Number(b.row.tone === "block") - Number(a.row.tone === "block");
const othersRank = (p: Placed): number => OTHERS_ORDER.indexOf(p.row.status);

function sentenceOf(needing: Placed[], others: Placed[]): string {
  const merged = others.filter((p) => p.row.status === "Merged").length;
  const repos = new Set(needing.map((p) => p.repo)).size;
  const fixes = merged === 0 ? "No fix is merged." : `${merged} ${plural(merged, "fix is", "fixes are")} merged.`;
  const need = repos === 0 ? "No repository needs you." : `${repos} ${plural(repos, "repository needs", "repositories need")} you.`;
  return `Good morning. ${fixes} ${need}`;
}

function timeLine(facts: ReportFacts): string {
  const start = parsedTime(facts.startedAt);
  const end = parsedTime(facts.finishedAt);
  const alive = `alive ${duration(facts.aliveMs)}.`;
  if (start && end) return `${clock(start)} to ${clock(end)} UTC, ${alive}`;
  if (start) return `Started ${clock(start)} UTC, no recorded end, ${alive}`;
  if (end) return `No recorded start, ended ${clock(end)} UTC, ${alive}`;
  return `No recorded start or end, ${alive}`;
}

const count = (n: number, text: (n: number) => string): string[] => (n > 0 ? [text(n)] : []);

function stoppedLine(resumes: number): string[] {
  return count(resumes, (n) => (n === 1 ? "Stopped once and resumed." : `Stopped ${n} times and resumed.`));
}

function runParts(facts: ReportFacts): string[] {
  const { failedCycles, stageFailures, gaps, recheckRegressions, cost } = facts;
  return [
    timeLine(facts),
    ...stoppedLine(facts.resumes),
    ...count(failedCycles, (n) => `${n} ${plural(n, "round", "rounds")} failed.`),
    ...count(stageFailures, (n) => `${n} ${plural(n, "stage failure", "stage failures")}.`),
    ...count(gaps.length, (n) => `${n} ${plural(n, "gap", "gaps")} in the log of more than 10 minutes.`),
    ...count(recheckRegressions.length, (n) => `${n} ${plural(n, "job that passed before stopped", "jobs that passed before stopped")} passing.`),
    ...(facts.budgetReached ? ["The budget was reached."] : []),
    `Recorded cost $${cost.recordedUsd.toFixed(4)}.`,
    ...count(cost.unknownRuns, (n) => `${n} ${plural(n, "run has", "runs have")} no recorded cost.`)
  ];
}

export function firstPage(facts: ReportFacts): FirstPage {
  const placed = placeAll(facts.results);
  const needing = placed.filter((p) => p.where === "needsYou").sort(blockFirst);
  const others = placed.filter((p) => p.where === "others").sort((a, b) => othersRank(a) - othersRank(b));
  return {
    date: dateOf(facts),
    scope: scopeOf(facts),
    sentence: sentenceOf(needing, others),
    warnings: [...facts.problems],
    needsYou: needing.map((p) => p.row),
    others: others.map((p) => p.row),
    run: runParts(facts).join(" ")
  };
}
