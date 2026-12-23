// The section "For a person": what broke, why Brownout stopped and what to do next, in one place.
// Pure. Every line comes from the ledger or a result file; the only text of our own is the fixed table of next steps.
// Escaping happens only in render.ts.
import { recipeFor } from "../recipes/recipes.js";
import type { Link, Part } from "./document.js";
import type { TargetResult } from "./facts.js";

export interface ForAPersonEntry {
  repo: string;
  baseSha: string;
  /** One line per regressed job. */
  broke: string[];
  why: string;
  next: Part[];
}

const MAX_CHECKS = 5;
const TIMESTAMP = /^\s*\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?\s*/;
const PLAIN_WORD = /^[A-Za-z0-9_-]+$/;
const GITHUB = "https://github.com/";
const NO_SUGGESTION = "A person must decide; Brownout has no tested suggestion.";

type Data = Record<string, any>;

const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() !== "" ? v.trim() : undefined);

export function regressedJobs({ stages }: TargetResult): Data[] {
  const jobs = stages.canary?.data?.jobs;
  return Array.isArray(jobs) ? jobs.filter((j) => j?.verdict === "environment-regression") : [];
}

export function diagnosisOf({ stages }: TargetResult, job: Data): Data | undefined {
  const all = stages.diagnose?.data?.diagnoses;
  if (!Array.isArray(all)) return undefined;
  return all.find((d) => d?.workflow === job.workflowName && d?.job === job.name);
}

/** The first evidence line without its leading timestamp. */
function evidenceLine(diagnosis: Data | undefined): string | undefined {
  const lines: unknown[] = Array.isArray(diagnosis?.evidence) ? diagnosis.evidence : [];
  for (const line of lines) {
    const text = str(line)?.replace(TIMESTAMP, "").trim();
    if (text) return text;
  }
  return undefined;
}

function brokeLine(job: Data, diagnosis: Data | undefined): string {
  const step = str(diagnosis?.failedStep) ?? "not recorded";
  return `${job.workflowName} / ${job.name}: failed step ${step}; ${evidenceLine(diagnosis) ?? "no log line recorded"}`;
}

/** Why the diagnosis of this job gives no fix, or undefined when a recipe accepts it. */
function stuckReason(diagnosis: Data | undefined): string | undefined {
  if (!diagnosis) return undefined;
  const choice = recipeFor(diagnosis as any);
  if (!diagnosis.needsHuman && choice.recipe) return undefined;
  return str(diagnosis.reason) ?? choice.reason ?? "no reason recorded";
}

function guardReason(checks: unknown): string {
  const failed = (Array.isArray(checks) ? checks : []).filter((c) => c && c.status !== "pass");
  if (failed.length === 0) return "the Merge Guard recorded no failing check";
  const shown = failed.slice(0, MAX_CHECKS).map((c) => `${c.id}: ${c.detail}`);
  if (failed.length > MAX_CHECKS) shown.push(`and ${failed.length - MAX_CHECKS} more`);
  return shown.join("; ");
}

function prLink(migration: Data | undefined): Part | undefined {
  const url = str(migration?.prUrl);
  if (!url) return undefined;
  if (!url.startsWith(GITHUB)) return "the fix pull request (no link recorded)";
  const label = migration?.prNumber === undefined ? "the fix pull request" : `#${migration.prNumber}`;
  return { label, url } satisfies Link;
}

/** The example is given only for the declared line `run: <tool>`, with or without a leading `- `. */
export function exampleFor(declared: unknown, tool: string | undefined): string | undefined {
  const match = /^(?:-\s+)?run:\s+(\S+)$/.exec(String(declared ?? "").trim());
  if (!match || !tool || !PLAIN_WORD.test(tool) || match[1] !== tool) return undefined;
  return `run: npx --no-install ${tool}`;
}

/** The suggestion for a removed npm tool called by a `run` step, as plain text. */
function runStepSuggestion(diagnoses: Data[]): string | undefined {
  for (const d of diagnoses) {
    const signature = str(d.signatureId);
    const removed = d.kind === "removed-tool" || signature?.startsWith("removed-tool-");
    const item = (Array.isArray(d.fixSurface) ? d.fixSurface : []).find((f: Data) => f?.kind === "run-step");
    if (!removed || !item) continue;
    const tool = signature?.startsWith("removed-tool-") ? signature.slice("removed-tool-".length) : undefined;
    const example = exampleFor(item.declared, tool);
    const pkg = str(d.component);
    const call = example ? `call the project's own copy, for example \`${example}\`` : "call the project's own copy";
    const declares = pkg ? ` The project must declare \`${pkg}\`.` : "";
    return `Suggested change, not tested: in \`${item.path}:${item.line}\`, ${call}.${declares} A later step may still fail.`;
  }
  return undefined;
}

function nextStep(verdict: unknown, migration: Data | undefined, diagnoses: Data[]): Part[] {
  const link = prLink(migration);
  if (link && verdict === "review") return ["Review and decide on ", link, "."];
  if (link && verdict === "block") return ["Do not merge ", link, " as it is; the failing checks are listed above."];
  return [runStepSuggestion(diagnoses) ?? NO_SUGGESTION];
}

/** Nothing, or one entry for a target with a regression that no Guard `pass` closes and that has no finished fix. */
export function forAPerson(result: TargetResult): ForAPersonEntry[] {
  const jobs = regressedJobs(result);
  if (jobs.length === 0) return [];
  const guard = result.stages.guard?.data ?? undefined;
  const verdict = guard?.verdict;
  if (verdict === "pass") return [];

  const migration = result.stages.migrate?.data ?? undefined;
  const diagnoses = jobs.map((j) => diagnosisOf(result, j));
  const stuck = [...new Set(diagnoses.map(stuckReason).filter((r): r is string => r !== undefined))];
  const noPr = migration !== undefined && !str(migration.prUrl);
  const judged = verdict === "review" || verdict === "block";
  if (stuck.length === 0 && !noPr && !judged) return [];

  let why: string;
  if (judged) why = guardReason(guard?.checks);
  else if (stuck.length > 0) why = stuck.join("; ");
  else why = str(migration?.reason) ?? str(migration?.summary) ?? "no reason recorded";

  return [
    {
      repo: result.repo,
      baseSha: result.baseSha,
      broke: jobs.map((j, i) => brokeLine(j, diagnoses[i])),
      why,
      next: nextStep(verdict, migration, diagnoses.filter((d): d is Data => d !== undefined))
    }
  ];
}
