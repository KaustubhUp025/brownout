// `matrix.json`: what each job of each repo did on both images, and why it differs.
import { DrillIndex, isMarked } from "./drill.js";
import { ResultFile, Runs, Source, compare, fileSource, sortBy, textOrNull } from "./types.js";

export type JobResult = "success" | "failure" | "cancelled" | "incomplete";
export type RegressionClass = "environment" | "code" | "healthy" | "incomplete";

export interface MatrixRecord {
  kind: "real";
  repo: string;
  job: string;
  baseSha: string | null;
  from: string | null;
  to: string | null;
  fromResult: JobResult;
  toResult: JobResult;
  cause: string | null;
  regressionClass: RegressionClass;
  runUrls: { from: string | null; to: string | null };
  source: Source;
}

const CLASSES: Record<string, RegressionClass> = {
  "environment-regression": "environment",
  "both-fail": "code",
  pass: "healthy",
  "canary-only-pass": "healthy"
};

function jobResult(conclusion: unknown): JobResult {
  return conclusion === "success" || conclusion === "failure" || conclusion === "cancelled" ? conclusion : "incomplete";
}

/** The run of a job, cut from the job's own URL. */
function runUrl(jobUrl: unknown, fallback: unknown): string | null {
  const run = /^(https:\/\/github\.com\/.+\/actions\/runs\/\d+)\/job\//.exec(String(jobUrl ?? ""))?.[1];
  return run ?? textOrNull(fallback);
}

function diagnosisOf(diagnoses: ResultFile[], canary: Record<string, any>, job: Record<string, any>) {
  return diagnoses
    .filter(({ data }) => data.repo === canary.repo && data.baseSha === canary.baseSha)
    .flatMap(({ data }) => (Array.isArray(data.diagnoses) ? data.diagnoses : []))
    .find((d: any) => d?.workflow === job.workflowName && d?.job === job.name);
}

function causeOf(diagnosis: Record<string, any> | undefined): string | null {
  if (!diagnosis) return null;
  const evidence = String(diagnosis.evidence?.[0] ?? "").replace(/\s+/g, " ").trim();
  const named = `${diagnosis.component} (${diagnosis.kind})`;
  return evidence ? `${named}: ${evidence}`.slice(0, 300) : named;
}

function record(file: string, canary: Record<string, any>, job: any, diagnoses: ResultFile[]): MatrixRecord {
  const diagnosis = diagnosisOf(diagnoses, canary, job);
  return {
    kind: "real",
    repo: String(canary.repo),
    job: String(job.name),
    baseSha: textOrNull(canary.baseSha),
    from: textOrNull(canary.from),
    to: textOrNull(canary.to),
    fromResult: jobResult(job.control?.conclusion),
    toResult: jobResult(job.canary?.conclusion),
    cause: causeOf(diagnosis),
    regressionClass: diagnosis ? "environment" : (CLASSES[job.verdict] ?? "incomplete"),
    runUrls: {
      from: runUrl(job.control?.url, canary.controlRunUrl),
      to: runUrl(job.canary?.url, canary.canaryRunUrl)
    },
    source: fileSource(file)
  };
}

/** A re-check of a `ready/` branch runs the canary too, but not on the unchanged default branch. */
function readyHeads(runs: Runs): Set<string> {
  const checks = runs.lines.filter((l) => l.event === "cycle.recheck" && String(l.data.ref).startsWith("ready/"));
  return new Set(checks.map((l) => `${l.data.repo}@${l.data.sha}`));
}

/** The newest canary wins for each repo, workflow and job. */
export function buildMatrix(runs: Runs, drills: DrillIndex): MatrixRecord[] {
  const skipped = readyHeads(runs);
  const canaries = runs.canaries.filter(
    ({ file, data }) => Array.isArray(data.jobs) && !isMarked(data, file) && !skipped.has(`${data.repo}@${data.baseSha}`)
  );
  // Oldest first, and for one time the copy with the first path last, so that it is the one kept.
  const ordered = [...canaries].sort(
    (a, b) => compare(String(a.data.timestamp), String(b.data.timestamp)) || compare(b.file, a.file)
  );
  const latest = new Map<string, MatrixRecord>();
  for (const { file, data } of ordered) {
    for (const job of data.jobs.filter(Boolean)) {
      latest.set(`${data.repo}\n${job.workflowName}\n${job.name}`, record(file, data, job, runs.diagnoses));
    }
  }
  const records = [...latest.values()].filter((r) => !drills.has([`${r.repo}@${String(r.baseSha).slice(0, 7)}`]));
  return sortBy(records, (r) => [r.repo, r.job, r.source.file]);
}
