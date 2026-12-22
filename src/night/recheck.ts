// What a night re-checks, and what changed since it last did. Running a re-check is a stage (`stages.ts`).
import { readJsonFile } from "../verifier/inputs.js";
import type { NightRecord } from "./journal.js";
import type { RecheckJob, RecheckKind, TargetState } from "./types.js";

export const DEFAULT_RECHECK_HOURS = 3;

/** No re-check is started closer to the deadline than this. */
export const RECHECK_MARGIN_MS = 30 * 60_000;

/** True when every job of the canary result passed on both images. */
function allPassed(file: string | undefined): boolean {
  if (!file) return false;
  try {
    const { jobs } = readJsonFile(file);
    return Array.isArray(jobs) && jobs.length > 0 && jobs.every((job) => job?.verdict === "pass");
  } catch {
    return false;
  }
}

/** The refs of a target to re-check: where its fixes were merged, and its base branch while it is healthy. */
export function recheckRefs(target: TargetState, baseRef: string): Map<string, RecheckKind> {
  const refs = new Map<string, RecheckKind>();
  const watches = Object.values(target.watches ?? {});
  for (const { final, base } of watches) {
    if (final === "merged" && base) refs.set(base, "merged-fix");
  }
  const unmergedFix = watches.some((watch) => !watch.final);
  if (!refs.has(baseRef) && !unmergedFix && allPassed(target.work?.done.canary?.file)) refs.set(baseRef, "control");
  return refs;
}

/** The jobs of the last recorded re-check of a ref, or none before its first one. */
export function previousJobs(records: NightRecord[], repo: string, ref: string): RecheckJob[] {
  const same = records.filter(
    (r) => r.step === "night" && r.event === "cycle.recheck" && r.data.repo === repo && r.data.ref === ref
  );
  return same.at(-1)?.data.jobs ?? [];
}

/** Jobs that passed on the `to` image the last time and do not now. */
export function regressedJobs(before: RecheckJob[], after: RecheckJob[]) {
  return before
    .filter((job) => job.toResult === "success")
    .map((job) => ({
      job: job.name,
      before: job.toResult,
      after: after.find((now) => now.name === job.name)?.toResult ?? "missing"
    }))
    .filter((change) => change.after !== "success");
}
