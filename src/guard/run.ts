// `brownout guard`: read the evidence, decide, record the decision and optionally post a receipt.
// It reads the fix PR, posts the `brownout/guard` status on the fix SHA and, for a pass on a `ready/` base, arms
// GitHub's auto-merge. It never merges; GitHub does, when the Guard and SonarQube both pass.
import fs from "node:fs";
import path from "node:path";
import type { CanaryResult } from "../canary/canary.js";
import { assertRepoAllowed } from "../config.js";
import type { GitHubClient } from "../github/gh.js";
import { Ledger } from "../store/ledger.js";
import { neutralizeMentions, sanitizeTerminalOutput } from "../util/sanitize.js";
import { SHA_PATTERN, loadMigrationResult, readJsonFile } from "../verifier/inputs.js";
import type { VerificationResult } from "../verifier/types.js";
import { GuardStatus, armIfPassed, postGuardStatus } from "./arm.js";
import { decide } from "./decide.js";
import { readGuardEvidence } from "./evidence.js";
import { CheckStatus, GuardDecision } from "./types.js";

export const EXIT_CODES: Record<CheckStatus, number> = { pass: 0, review: 2, block: 3 };
export const RECEIPT_MARKER = "<!-- brownout-guard-receipt -->";

export interface GuardRecord extends GuardDecision {
  repo: string;
  prNumber: number;
  baseSha: string;
  fixSha: string;
  decidedAt: string;
  /** How the migration was made, when it was not the migrator (for example "brownout pin"). */
  madeBy?: string;
  /** The `brownout/guard` status posted on the fix SHA. */
  status?: GuardStatus;
  /** True when GitHub's auto-merge was armed; Brownout never merges. */
  armed?: boolean;
  notArmedReason?: string;
}

export interface RunGuardOptions {
  gh: GitHubClient;
  verificationPath: string;
  migrationPath: string;
  canaryPath: string;
  runsDir?: string;
}

/** Posts the status, then arms when the verdict allows it. The record keeps what was done. */
async function postStatusAndArm(gh: GitHubClient, ledger: Ledger, record: GuardRecord, prUrl: string): Promise<void> {
  record.status = await postGuardStatus(gh, record, prUrl);
  ledger.append("guard.status", "posted", { sha: record.fixSha, ...record.status });

  const outcome = await armIfPassed(gh, record);
  record.armed = outcome.armed;
  if (outcome.reason) record.notArmedReason = outcome.reason;
  ledger.append("guard.armed", outcome.armed ? "armed" : "not_armed", {
    prNumber: record.prNumber,
    armed: outcome.armed,
    ...(outcome.reason ? { reason: outcome.reason } : {})
  });
}

export async function runGuard(options: RunGuardOptions): Promise<{ record: GuardRecord; outFile: string }> {
  const { gh, verificationPath, migrationPath, canaryPath, runsDir = "runs" } = options;
  const migration = loadMigrationResult(migrationPath);
  assertRepoAllowed(migration.repo);

  const verification = readJsonFile(verificationPath) as VerificationResult;
  if (typeof verification.fixSha !== "string" || !SHA_PATTERN.test(verification.fixSha)) {
    throw new Error(`Verification result has no 40-hex fixSha: ${verificationPath}`);
  }
  const canary = readJsonFile(canaryPath) as CanaryResult;

  const sha7 = verification.fixSha.slice(0, 7);
  const ledger = new Ledger({ runId: `guard:${migration.repo}:${sha7}`, runsDir });
  ledger.append("guard", "started", { verificationPath, migrationPath, canaryPath });

  const evidence = await readGuardEvidence({ gh, migration, verification, canary });
  const decision = decide(evidence);
  const record: GuardRecord = {
    repo: migration.repo,
    prNumber: migration.prNumber,
    baseSha: migration.baseSha,
    fixSha: verification.fixSha,
    decidedAt: new Date().toISOString(),
    ...(migration.madeBy ? { madeBy: migration.madeBy } : {}),
    ...decision
  };

  await postStatusAndArm(gh, ledger, record, migration.prUrl || `https://github.com/${migration.repo}/pull/${migration.prNumber}`);

  const outDir = path.join(runsDir, record.decidedAt.slice(0, 10));
  fs.mkdirSync(outDir, { recursive: true });
  const outFile = path.join(outDir, `guard-${migration.repo.replace(/[^a-zA-Z0-9._-]/g, "-")}-${sha7}.json`);
  fs.writeFileSync(outFile, JSON.stringify(record, null, 2), "utf8");
  ledger.append("guard", "decided", { verdict: record.verdict, outFile });

  return { record, outFile };
}

function statusLines(record: GuardRecord): string[] {
  if (!record.status) return [];
  const { context, state } = record.status;
  const arming = record.armed ? "armed" : `not armed: ${sanitizeTerminalOutput(record.notArmedReason ?? "unknown")}`;
  return [`Status ${context}: ${state}; auto-merge ${arming}`];
}

/** One line per check. */
export function renderTable(record: GuardRecord): string {
  const rows = record.checks.map(
    (c) => `${c.id.padEnd(18)} | ${c.status.toUpperCase().padEnd(6)} | ${sanitizeTerminalOutput(c.detail)}`
  );
  return [
    `${"CHECK".padEnd(18)} | ${"STATUS".padEnd(6)} | DETAIL`,
    "-".repeat(90),
    ...rows,
    ...(record.madeBy ? [`Made by: ${sanitizeTerminalOutput(record.madeBy)}`] : []),
    `Verdict: ${record.verdict.toUpperCase()}`,
    ...statusLines(record)
  ].join("\n");
}

/** Details quote file and job names from the target repository, so neutralise markdown and mentions. */
function markdownCell(text: string): string {
  const escaped = sanitizeTerminalOutput(text)
    .slice(0, 500)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/[\\`*_[\]|]/g, "\\$&");
  return neutralizeMentions(escaped);
}

export function renderReceipt(record: GuardRecord): string {
  return [
    RECEIPT_MARKER,
    `### Brownout Merge Guard: ${record.verdict.toUpperCase()}`,
    `Fix SHA \`${record.fixSha}\`, decided ${record.decidedAt}. This comment does not approve or merge anything.`,
    ...(record.madeBy ? [`Migration made by: ${markdownCell(record.madeBy)}.`] : []),
    "",
    "| Check | Status | Detail |",
    "| --- | --- | --- |",
    ...record.checks.map((c) => `| ${markdownCell(c.id)} | ${c.status} | ${markdownCell(c.detail)} |`)
  ].join("\n");
}

/** Posts the receipt on the fix PR, or updates the one this account posted before. */
export async function postReceipt(gh: GitHubClient, record: GuardRecord): Promise<void> {
  const viewer = await gh.getViewerLogin();
  const comments = await gh.listIssueComments(record.repo, record.prNumber);
  const existing = comments.find((c) => c.author === viewer && c.body.startsWith(RECEIPT_MARKER));

  if (existing) {
    await gh.updateIssueComment(record.repo, existing.id, renderReceipt(record));
  } else {
    await gh.createIssueComment(record.repo, record.prNumber, renderReceipt(record));
  }
}
