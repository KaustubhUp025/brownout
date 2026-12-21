// The Guard's two actions on GitHub: a commit status on the fix SHA, and arming GitHub's auto-merge.
// Nothing here merges. GitHub merges a fix into `ready/<label>` only when its own rules pass,
// which include this status and the SonarQube check.
import { GUARD_CONTEXT, isReadyBranch } from "../github/ready.js";
import type { CommitStatusInput, GitHubClient } from "../github/gh.js";
import type { GuardRecord } from "./run.js";

/** GitHub accepts a status description of at most 140 characters. */
const DESCRIPTION_LIMIT = 139;

export interface GuardStatus {
  context: string;
  state: "success" | "failure";
  description: string;
}

export interface ArmOutcome {
  armed: boolean;
  /** Why it was not armed. */
  reason?: string;
}

/** `success` for pass, `failure` for block and review; the description names the checks that did not pass. */
export function guardStatus(record: Pick<GuardRecord, "verdict" | "checks">): GuardStatus {
  const failed = record.checks.filter((c) => c.status !== "pass").map((c) => c.id);
  const description = `Merge Guard ${record.verdict.toUpperCase()}${failed.length > 0 ? `: ${failed.join(", ")}` : ""}`;
  return {
    context: GUARD_CONTEXT,
    state: record.verdict === "pass" ? "success" : "failure",
    description: description.slice(0, DESCRIPTION_LIMIT)
  };
}

export async function postGuardStatus(gh: GitHubClient, record: GuardRecord, prUrl: string): Promise<GuardStatus> {
  const status = guardStatus(record);
  const input: CommitStatusInput = { ...status, targetUrl: prUrl };
  await gh.createCommitStatus(record.repo, record.fixSha, input);
  return status;
}

const reasonOf = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 200);

/**
 * Arms auto-merge (squash) only for a pass, on a PR whose base is a `ready/` branch and whose head is still the
 * verified fix. A draft is marked ready first. Never arms for review or block, never for the default branch.
 */
export async function armIfPassed(gh: GitHubClient, record: GuardRecord): Promise<ArmOutcome> {
  if (record.verdict !== "pass") return { armed: false, reason: `the verdict is ${record.verdict}` };
  try {
    const pr = await gh.getPullRequest(record.repo, record.prNumber);
    if (!isReadyBranch(pr.base?.ref)) {
      return { armed: false, reason: `the PR base is ${pr.base?.ref ?? "unknown"}, not a ready/ branch` };
    }
    if (pr.state !== "open") return { armed: false, reason: `the PR is ${pr.state}, not open` };
    if (pr.head.sha !== record.fixSha) return { armed: false, reason: "the PR head moved after the verification" };
    if (pr.draft) await gh.markReadyForReview(record.repo, record.prNumber);
    await gh.enableAutoMerge(record.repo, record.prNumber, record.fixSha);
    return { armed: true };
  } catch (err: unknown) {
    return { armed: false, reason: `arming failed: ${reasonOf(err)}` };
  }
}
