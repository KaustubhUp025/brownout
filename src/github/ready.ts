// The `ready/<label>` branch: where fix PRs go, and the only place Brownout may arm GitHub's auto-merge.
import type { GitHubClient } from "./gh.js";

export const READY_PREFIX = "ready/";
export const READY_RULESET = "brownout-ready";
export const GUARD_CONTEXT = "brownout/guard";
/** Carries a pass that could not be armed. Never a required check: the ruleset does not name it. */
export const VERDICT_CONTEXT = "brownout/verdict";
export const SONAR_CONTEXT = "SonarCloud Code Analysis";
/** The SonarQube Cloud GitHub App, read from a real check run; pinning it keeps any other actor from satisfying the check. */
export const SONAR_INTEGRATION_ID = 12526;

export const readyBranchName = (label: string) => `${READY_PREFIX}${label}`;

export function isReadyBranch(ref: string | undefined): boolean {
  return typeof ref === "string" && ref.startsWith(READY_PREFIX) && ref.length > READY_PREFIX.length;
}

/** The branch a fix PR targets: `ready/<label>` when the repository has it, otherwise the default branch. */
export async function fixPrBase(
  gh: GitHubClient,
  repo: string,
  label: string,
  defaultBranch: string | (() => Promise<string>)
): Promise<string> {
  const ready = readyBranchName(label);
  if (await gh.getRef(repo, ready)) return ready;
  // Asked only when there is no ready branch.
  return typeof defaultBranch === "function" ? defaultBranch() : defaultBranch;
}
