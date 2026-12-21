// Whether GitHub has merged a fix, read at report time. A report never claims a merge it did not read.
import type { GitHubClient } from "../github/gh.js";
import { safeText } from "../util/redact.js";
import type { FixState, TargetResult } from "./facts.js";

async function readFixState(gh: GitHubClient, repo: string, prNumber: number): Promise<FixState> {
  try {
    const pr = await gh.getPullRequest(repo, prNumber);
    return { merged: pr.merged === true, mergeCommit: pr.mergeCommitSha };
  } catch (err: unknown) {
    return { merged: false, readError: safeText(err instanceof Error ? err.message : String(err), 200) };
  }
}

/** Sets `fix` on every result that has a Guard record and a fix pull request. */
export async function readFixStates(results: TargetResult[], gh: GitHubClient): Promise<void> {
  for (const result of results) {
    const prNumber = result.stages.migrate?.data?.prNumber;
    if (!result.stages.guard?.data || !Number.isInteger(prNumber)) continue;
    result.fix = await readFixState(gh, result.repo, prNumber);
  }
}
