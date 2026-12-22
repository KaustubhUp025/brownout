// Whether GitHub has merged a fix, read at report time. A report never claims a merge it did not read.
import type { GitHubClient } from "../github/gh.js";
import { readProvenance } from "../guard/provenance.js";
import type { GuardRecord } from "../guard/run.js";
import type { TargetResult } from "./facts.js";

/** Sets `fix` on every result that has a Guard record and a fix pull request. */
export async function readFixStates(results: TargetResult[], gh: GitHubClient): Promise<void> {
  for (const result of results) {
    const prNumber = result.stages.migrate?.data?.prNumber;
    const guard = result.stages.guard?.data;
    if (!guard || !Number.isInteger(prNumber)) continue;
    const record = { baseSha: result.baseSha, ...guard, repo: result.repo, prNumber } as GuardRecord;
    result.fix = await readProvenance(gh, record);
  }
}
