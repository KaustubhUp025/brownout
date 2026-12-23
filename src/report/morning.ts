// The short "Good morning" summary at the top of the night report. Pure: every sentence comes from the facts.
// `attention` is the text of `attentionLine(facts)`, passed in so that this file does not import document.ts.
import type { ReportFacts, TargetResult } from "./facts.js";
import { mergeHolds } from "../guard/provenance.js";
import { forAPerson } from "./forAPerson.js";

const NOTHING_NEEDED = "Nothing needs your attention.";
const EARLIER_RUN = " That fix came from an earlier run.";

const plural = (n: number, one: string, many: string): string => (n === 1 ? one : many);

/** A repo without its owner. */
const shortName = (repo: string): string => repo.slice(repo.lastIndexOf("/") + 1);

const guardVerdict = (result: TargetResult): string | undefined => result.stages.guard?.data?.verdict;

function awake(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

function greeting({ results, aliveMs }: ReportFacts): string {
  const count = new Set(results.map((r) => r.repo)).size;
  if (count === 0) return "Good morning. No repository has a result from this night.";
  return `Good morning. I looked after ${count} ${plural(count, "repository", "repositories")} and was awake for ${awake(aliveMs)}.`;
}

function incompleteLog({ problems }: ReportFacts): string[] {
  return problems.length > 0 ? ["My log is incomplete, so check the warnings below before you trust this summary."] : [];
}

/** The sentence about a merged fix, which is only a plain success when everything GitHub reports holds. */
function mergedSentence(result: TargetResult): string | undefined {
  const { fix } = result;
  if (fix?.outcome !== "merged") return undefined;
  const repo = shortName(result.repo);
  const sound = mergeHolds(fix) && guardVerdict(result) === "pass";
  return sound
    ? `The fix for ${repo} passed SonarQube and the Merge Guard, and GitHub merged it into ${fix.base}.`
    : `The fix for ${repo} was merged into ${fix.base}, but that merge needs a look.`;
}

function passSentence(result: TargetResult): string {
  const repo = shortName(result.repo);
  const unread = !result.fix || result.fix.outcome === "unknown";
  return unread
    ? `The fix for ${repo} passed the Merge Guard but I could not read whether it is merged.`
    : `The fix for ${repo} passed the Merge Guard but is not merged.`;
}

function verdictSentence(result: TargetResult): string | undefined {
  const repo = shortName(result.repo);
  switch (guardVerdict(result)) {
    case "block":
      return `I kept the fix for ${repo} out: the Merge Guard said no.`;
    case "review":
      return `The fix for ${repo} waits for your decision.`;
    case "pass":
      return passSentence(result);
    default:
      return undefined;
  }
}

function fixSentence(result: TargetResult): string[] {
  const sentence = mergedSentence(result) ?? verdictSentence(result);
  if (sentence === undefined) return [];
  return [result.stages.migrate?.reused ? sentence + EARLIER_RUN : sentence];
}

const fixLines = ({ results }: ReportFacts): string[] => results.flatMap(fixSentence);

/** "a", "a and b", "a, b and c". */
function enumerate(names: string[]): string {
  if (names.length < 2) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** Repos that are in the "For a person" section and have no Guard verdict. */
function unfixedLines({ results }: ReportFacts): string[] {
  const unfixed = results.filter((r) => guardVerdict(r) === undefined && forAPerson(r).length > 0);
  const names = [...new Set(unfixed.map((r) => shortName(r.repo)))];
  return names.length > 0 ? [`I could not fix ${enumerate(names)}; what broke is written down below.`] : [];
}

function regressionLines({ recheckRegressions }: ReportFacts): string[] {
  const n = recheckRegressions.length;
  if (n === 0) return [];
  return [`${n} ${plural(n, "job that passed before stopped", "jobs that passed before stopped")} passing.`];
}

function resumeLines({ resumes }: ReportFacts): string[] {
  if (resumes <= 0) return [];
  const times = resumes === 1 ? "once" : `${resumes} times`;
  return [`I was stopped ${times} and carried on from my last saved step.`];
}

function failedLines({ failedCycles }: ReportFacts): string[] {
  return failedCycles > 0 ? [`${failedCycles} ${plural(failedCycles, "round", "rounds")} failed.`] : [];
}

function gapLines({ gaps }: ReportFacts): string[] {
  const n = gaps.length;
  if (n === 0) return [];
  return [`My log is silent ${n} ${plural(n, "time", "times")} for more than 10 minutes; the times are below.`];
}

function unchangedLines({ unchangedCycles }: ReportFacts): string[] {
  const n = unchangedCycles;
  if (n <= 0) return [];
  return [`${n} ${plural(n, "round", "rounds")} found nothing new, so I did nothing.`];
}

function costLine({ cost }: ReportFacts): string {
  const base = `Recorded model cost: $${cost.recordedUsd.toFixed(4)}.`;
  const unknown = cost.unknownRuns;
  if (unknown <= 0) return base;
  return `${base} ${unknown} ${plural(unknown, "run has", "runs have")} no recorded cost.`;
}

function closing(attention: string): string {
  return attention === NOTHING_NEEDED ? "Nothing needs you. Enjoy your coffee." : "Coffee first, then the list below.";
}

/** One sentence per entry; a sentence is left out when it has nothing to say. */
export function morningLines(facts: ReportFacts, attention: string): string[] {
  return [
    greeting(facts),
    ...incompleteLog(facts),
    ...fixLines(facts),
    ...unfixedLines(facts),
    ...regressionLines(facts),
    ...resumeLines(facts),
    ...failedLines(facts),
    ...gapLines(facts),
    ...unchangedLines(facts),
    costLine(facts),
    closing(attention)
  ];
}
