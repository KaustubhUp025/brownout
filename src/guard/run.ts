// `brownout guard`: read the evidence, decide, record the decision and optionally post a receipt.
// It posts `brownout/guard` = pending on the fix SHA before the checks and, for a pass on a `ready/` base, arms
// GitHub's auto-merge before it turns that status green. It never merges; GitHub does, when the Guard and SonarQube
// both pass.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { CanaryResult } from "../canary/canary.js";
import { assertRepoAllowed } from "../config.js";
import type { GitHubClient } from "../github/gh.js";
import { Ledger } from "../store/ledger.js";
import { neutralizeMentions, sanitizeTerminalOutput } from "../util/sanitize.js";
import { SHA_PATTERN, loadMigrationResult, readJsonFile } from "../verifier/inputs.js";
import type { VerificationResult } from "../verifier/types.js";
import { GUARD_CONTEXT } from "../github/ready.js";
import { GuardStatus, GuardTarget, Sleep, concludeGuard, failClosed, logStatus, sendStatus } from "./arm.js";
import { decide } from "./decide.js";
import { readGuardEvidence } from "./evidence.js";
import { CheckStatus, GuardDecision, GuardEvidence } from "./types.js";

export const EXIT_CODES: Record<CheckStatus, number> = { pass: 0, review: 2, block: 3 };
export const RECEIPT_MARKER = "<!-- brownout-guard-receipt -->";

const PENDING_STATUS: GuardStatus = { context: GUARD_CONTEXT, state: "pending", description: "Merge Guard running 14 checks" };

/** The two keys as the Guard saw them: its own checks, and the SonarQube gate from the verification file. */
export interface GuardReceipt {
  fixSha: string;
  /** The head GitHub was told to expect when auto-merge was armed; null when it was not armed. */
  expectedHeadOid: string | null;
  baseRef: string | null;
  /** Of the base-to-fix diff that was judged. */
  diffSha256: string;
  sonar: { projectKey: string; gate: string; analysedSha: string; analysisDate: string } | null;
  checks: Array<{ id: string; status: CheckStatus }>;
}

export interface GuardRecord extends GuardDecision {
  repo: string;
  prNumber: number;
  baseSha: string;
  fixSha: string;
  decidedAt: string;
  /** How the migration was made, when it was not the migrator (for example "brownout pin"). */
  madeBy?: string;
  /** The final `brownout/guard` status posted on the fix SHA. */
  status?: GuardStatus;
  /** The `brownout/verdict` status, posted only for a pass that was not armed. */
  verdictStatus?: GuardStatus;
  /** True when GitHub's auto-merge was armed; Brownout never merges. */
  armed?: boolean;
  notArmedReason?: string;
  /** True when a review or block turned auto-merge off. */
  disarmed?: boolean;
  /** Why auto-merge could not be turned off. */
  disarmError?: string;
  /** Absent in records made before receipts. */
  receipt?: GuardReceipt;
}

export interface RunGuardOptions {
  gh: GitHubClient;
  verificationPath: string;
  migrationPath: string;
  canaryPath: string;
  runsDir?: string;
  /** The wait between the reads that confirm arming; a timer when not given. */
  sleep?: Sleep;
}

function writeRecord(record: GuardRecord, runsDir: string): string {
  const outDir = path.join(runsDir, record.decidedAt.slice(0, 10));
  fs.mkdirSync(outDir, { recursive: true });
  const name = `guard-${record.repo.replace(/[^a-zA-Z0-9._-]/g, "-")}-${record.fixSha.slice(0, 7)}.json`;
  const outFile = path.join(outDir, name);
  fs.writeFileSync(outFile, JSON.stringify(record, null, 2), "utf8");
  return outFile;
}

const contentHash = (content: string | null) =>
  content === null ? "-" : crypto.createHash("sha256").update(content).digest("hex");

/** One line per file, in path order, so that the order GitHub listed them in does not matter. */
export function diffSha256(diff: Pick<GuardEvidence["diff"], "files" | "truncated">): string {
  const lines = [...diff.files]
    .sort((a, b) => a.path.localeCompare(b.path))
    .map((f) => `${f.status} ${f.path} ${contentHash(f.baseContent)} ${contentHash(f.headContent)} ${f.headMode ?? "-"}\n`);
  return crypto.createHash("sha256").update(`${lines.join("")}truncated:${diff.truncated}`).digest("hex");
}

function sonarOf({ gate }: VerificationResult): GuardReceipt["sonar"] {
  if (!gate) return null;
  const { projectKey, status, analysedSha, analysisDate } = gate;
  return { projectKey, gate: status, analysedSha, analysisDate };
}

/** The receipt before arming; arming fills in `expectedHeadOid`. */
function buildReceipt(evidence: GuardEvidence, decision: GuardDecision, fixSha: string): GuardReceipt {
  return {
    fixSha,
    expectedHeadOid: null,
    baseRef: evidence.pr.baseRef ?? null,
    diffSha256: diffSha256(evidence.diff),
    sonar: sonarOf(evidence.verification),
    checks: decision.checks.map(({ id, status }) => ({ id, status }))
  };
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

  const ledger = new Ledger({ runId: `guard:${migration.repo}:${verification.fixSha.slice(0, 7)}`, runsDir });
  ledger.append("guard", "started", { verificationPath, migrationPath, canaryPath });

  const target: GuardTarget = {
    gh,
    ledger,
    repo: migration.repo,
    prNumber: migration.prNumber,
    fixSha: verification.fixSha,
    prUrl: migration.prUrl || `https://github.com/${migration.repo}/pull/${migration.prNumber}`,
    sleep: options.sleep
  };
  // The required check is held at pending from here, so nothing can merge while the Guard decides and arms.
  await sendStatus(target, PENDING_STATUS);
  try {
    logStatus(target, PENDING_STATUS);
    const evidence = await readGuardEvidence({ gh, migration, verification, canary });
    const decision = decide(evidence);
    const record: GuardRecord = {
      repo: migration.repo,
      prNumber: migration.prNumber,
      baseSha: migration.baseSha,
      fixSha: verification.fixSha,
      decidedAt: new Date().toISOString(),
      ...(migration.madeBy ? { madeBy: migration.madeBy } : {}),
      ...decision,
      receipt: buildReceipt(evidence, decision, verification.fixSha)
    };

    await concludeGuard(target, record);
    const outFile = writeRecord(record, runsDir);
    ledger.append("guard", "decided", { verdict: record.verdict, outFile });
    return { record, outFile };
  } catch (err: unknown) {
    await failClosed(target, err);
    throw err;
  }
}

function armingText(record: GuardRecord): string {
  if (record.armed) return "armed";
  const label = record.verdict === "pass" ? "PASS_NOT_ARMED: " : "";
  return `not armed: ${label}${sanitizeTerminalOutput(record.notArmedReason ?? "unknown")}`;
}

function disarmText(record: GuardRecord): string {
  if (record.disarmed) return "; auto-merge disabled";
  return record.disarmError ? `; disabling auto-merge failed: ${sanitizeTerminalOutput(record.disarmError)}` : "";
}

function statusLines(record: GuardRecord): string[] {
  if (!record.status) return [];
  const { context, state } = record.status;
  return [`Status ${context}: ${state}; auto-merge ${armingText(record)}${disarmText(record)}`];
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
