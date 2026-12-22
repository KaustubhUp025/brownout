// The Guard's actions on GitHub: commit statuses on the fix SHA, and arming or disarming GitHub's auto-merge.
// Nothing here merges. GitHub merges a fix into `ready/<label>` only when its own rules pass, which include the
// `brownout/guard` status and the SonarQube check. That status stays `pending` while the Guard decides and arms,
// because GitHub refuses to arm a PR that could merge already; it turns `success` only after arming is confirmed.
import { GUARD_CONTEXT, VERDICT_CONTEXT, isReadyBranch } from "../github/ready.js";
import type { CommitStatusInput, GitHubClient, PullRequest } from "../github/gh.js";
import type { Ledger } from "../store/ledger.js";
import { hideLocalPaths } from "../util/localPaths.js";
import type { GuardRecord } from "./run.js";

/** GitHub accepts a status description of at most 140 characters. */
const DESCRIPTION_LIMIT = 139;
/** GitHub does not promise that `auto_merge` is set at once, so arming is confirmed by reading the PR again. */
const CONFIRM_READS = 5;
const CONFIRM_DELAY_MS = 2000;

export type Sleep = (ms: number) => Promise<void>;

const timerSleep: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export interface GuardStatus {
  context: string;
  state: CommitStatusInput["state"];
  description: string;
}

export interface ArmOutcome {
  armed: boolean;
  /** Why it was not armed. */
  reason?: string;
  /** How many times the PR was read to confirm that auto-merge is on. */
  reads?: number;
  /** True when auto-merge was on already, from a Guard run that was stopped, so it was not enabled again. */
  alreadyArmed?: boolean;
}

/** The fix the Guard acts on, and where it records what it did. */
export interface GuardTarget {
  gh: GitHubClient;
  ledger: Ledger;
  repo: string;
  prNumber: number;
  fixSha: string;
  prUrl: string;
  sleep?: Sleep;
}

type DisarmOutcome = Pick<GuardRecord, "disarmed" | "disarmError">;

const shorten = (text: string) => text.slice(0, DESCRIPTION_LIMIT);

// The reason goes into a public commit status, so it is one line with no local folders.
const reasonOf = (err: unknown) =>
  hideLocalPaths((err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ")).slice(0, 200);

/** `success` for pass, `failure` for block and review; the description names the checks that did not pass. */
export function guardStatus(record: Pick<GuardRecord, "verdict" | "checks">): GuardStatus {
  const failed = record.checks.filter((c) => c.status !== "pass").map((c) => c.id);
  const description = `Merge Guard ${record.verdict.toUpperCase()}${failed.length > 0 ? `: ${failed.join(", ")}` : ""}`;
  return {
    context: GUARD_CONTEXT,
    state: record.verdict === "pass" ? "success" : "failure",
    description: shorten(description)
  };
}

export async function sendStatus(target: GuardTarget, status: GuardStatus): Promise<void> {
  await target.gh.createCommitStatus(target.repo, target.fixSha, { ...status, targetUrl: target.prUrl });
}

export function logStatus(target: GuardTarget, status: GuardStatus): void {
  target.ledger.append("guard.status", "posted", { sha: target.fixSha, ...status });
}

async function postStatus(target: GuardTarget, status: GuardStatus): Promise<GuardStatus> {
  await sendStatus(target, status);
  logStatus(target, status);
  return status;
}

/** Why this PR must not be armed, if it must not. */
function armingBlocker(pr: PullRequest, fixSha: string): string | undefined {
  if (!isReadyBranch(pr.base?.ref)) return `the PR base is ${pr.base?.ref ?? "unknown"}, not a ready/ branch`;
  if (pr.state !== "open") return `the PR is ${pr.state}, not open`;
  if (pr.head.sha !== fixSha) return "the PR head moved after the verification";
  return undefined;
}

async function confirmArmed(gh: GitHubClient, record: GuardRecord, sleep: Sleep): Promise<ArmOutcome> {
  for (let reads = 1; reads <= CONFIRM_READS; reads++) {
    if (reads > 1) await sleep(CONFIRM_DELAY_MS);
    const pr = await gh.getPullRequest(record.repo, record.prNumber);
    if (pr.autoMerge) return { armed: true, reads };
  }
  return { armed: false, reason: `auto-merge is still off after ${CONFIRM_READS} reads`, reads: CONFIRM_READS };
}

/**
 * Arms auto-merge (squash) only for a pass, on a PR whose base is a `ready/` branch and whose head is still the
 * verified fix. A draft is marked ready first. Never arms for review or block, never for the default branch.
 * A PR with auto-merge on already is not armed again, only confirmed.
 * A refused arming call is an outcome; a PR that cannot be read is thrown.
 */
export async function armIfPassed(gh: GitHubClient, record: GuardRecord, sleep: Sleep = timerSleep): Promise<ArmOutcome> {
  if (record.verdict !== "pass") return { armed: false, reason: `the verdict is ${record.verdict}` };
  const pr = await gh.getPullRequest(record.repo, record.prNumber);
  const blocker = armingBlocker(pr, record.fixSha);
  if (blocker) return { armed: false, reason: blocker };
  if (pr.autoMerge) return { ...(await confirmArmed(gh, record, sleep)), alreadyArmed: true };
  try {
    if (pr.draft) await gh.markReadyForReview(record.repo, record.prNumber);
    await gh.enableAutoMerge(record.repo, record.prNumber, record.fixSha);
  } catch (err: unknown) {
    return { armed: false, reason: `arming failed: ${reasonOf(err)}` };
  }
  return confirmArmed(gh, record, sleep);
}

/** The ledger on the failure paths: a write that fails must not stop the disarm or replace the original error. */
function note(target: GuardTarget, step: string, event: string, data: Record<string, unknown>): void {
  try {
    target.ledger.append(step, event, data);
  } catch {
    // Failing closed on GitHub matters more than this entry.
  }
}

/** Turns auto-merge off when it is on, whether this run armed it or an earlier one. Never throws. */
async function disarmIfArmed(target: GuardTarget): Promise<DisarmOutcome> {
  const { gh, repo, prNumber } = target;
  try {
    const pr = await gh.getPullRequest(repo, prNumber);
    if (!pr.autoMerge) return {};
    await gh.disableAutoMerge(repo, prNumber);
  } catch (err: unknown) {
    const disarmError = reasonOf(err);
    note(target, "guard.disarm_failed", "failed", { prNumber, error: disarmError });
    return { disarmError };
  }
  note(target, "guard.disarmed", "disarmed", { prNumber });
  return { disarmed: true };
}

function recordArming(target: GuardTarget, record: GuardRecord, outcome: ArmOutcome): void {
  record.armed = outcome.armed;
  if (outcome.reason) record.notArmedReason = outcome.reason;
  target.ledger.append("guard.armed", outcome.armed ? "armed" : "not_armed", {
    prNumber: record.prNumber,
    ...outcome
  });
  if (!record.receipt) return;
  record.receipt.expectedHeadOid = outcome.armed ? record.fixSha : null;
  target.ledger.append("guard.receipt", "recorded", record.receipt);
}

/** Success only for a confirmed arming. Otherwise nothing may merge, and the verdict goes in its own status. */
async function concludePass(target: GuardTarget, record: GuardRecord): Promise<void> {
  const outcome = await armIfPassed(target.gh, record, target.sleep);
  recordArming(target, record, outcome);
  if (outcome.armed) {
    record.status = await postStatus(target, guardStatus(record));
    return;
  }
  record.status = await postStatus(target, {
    context: GUARD_CONTEXT,
    state: "error",
    description: shorten(`PASS_NOT_ARMED: ${outcome.reason}`)
  });
  record.verdictStatus = await postStatus(target, { ...guardStatus(record), context: VERDICT_CONTEXT });
}

/** The failure is posted before the disarm, so that nothing can merge in between. */
async function concludeRefusal(target: GuardTarget, record: GuardRecord): Promise<void> {
  recordArming(target, record, { armed: false, reason: `the verdict is ${record.verdict}` });
  record.status = await postStatus(target, guardStatus(record));
  Object.assign(record, await disarmIfArmed(target));
}

/** Replaces the pending status with the outcome, arming or disarming as the verdict says, and fills the record. */
export async function concludeGuard(target: GuardTarget, record: GuardRecord): Promise<void> {
  if (record.verdict === "pass") await concludePass(target, record);
  else await concludeRefusal(target, record);
}

/** For an exception after the pending status: posts `error`, then disarms. The caller rethrows. */
export async function failClosed(target: GuardTarget, cause: unknown): Promise<void> {
  const status: GuardStatus = {
    context: GUARD_CONTEXT,
    state: "error",
    description: shorten(`Merge Guard ERROR: ${reasonOf(cause)}`)
  };
  try {
    await sendStatus(target, status);
    note(target, "guard.status", "posted", { sha: target.fixSha, ...status });
  } catch (err: unknown) {
    note(target, "guard.status", "failed", { sha: target.fixSha, ...status, error: reasonOf(err) });
  }
  await disarmIfArmed(target);
}
