// Reading and checking the evidence that the verifier and the merge guard start from.
import fs from "node:fs";
import type { MigrationResult } from "../crew/migratorWorkflow.js";
import type { GitHubClient, PullRequest } from "../github/gh.js";
import { isReadyBranch } from "../github/ready.js";
import { resolveInputFile } from "../util/safePath.js";

export const SHA_PATTERN = /^[0-9a-f]{40}$/;
export const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const LABEL_PATTERN = /^[a-z0-9][a-z0-9.-]{0,60}$/;

export function assertImageLabel(label: string): string {
  if (!LABEL_PATTERN.test(label)) {
    throw new Error(`Invalid runner image label '${label}'.`);
  }
  return label;
}

export function readJsonFile(filePath: string): Record<string, any> {
  const parsed = JSON.parse(fs.readFileSync(resolveInputFile(filePath), "utf8"));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`File '${filePath}' does not contain a JSON object.`);
  }
  return parsed;
}

/** Loads a migration result. Only a finished fix (outcome `done`) with a pull request is accepted. */
export function loadMigrationResult(filePath: string): MigrationResult {
  const data = readJsonFile(filePath);
  if (data.outcome !== "done") {
    throw new Error(`Migration outcome is '${data.outcome ?? "missing"}', not 'done': ${filePath}`);
  }
  if (typeof data.repo !== "string" || !REPO_PATTERN.test(data.repo)) {
    throw new Error(`Migration result has no valid repo: ${filePath}`);
  }
  if (typeof data.baseSha !== "string" || !SHA_PATTERN.test(data.baseSha)) {
    throw new Error(`Migration result has no 40-hex baseSha: ${filePath}`);
  }
  if (!Number.isInteger(data.prNumber) || data.prNumber <= 0) {
    throw new Error(`Migration result has no pull request number: ${filePath}`);
  }
  assertImageLabel(String(data.to));
  return data as MigrationResult;
}

/** Reads the fix PR and checks it still matches the migration. Its head is the fix SHA. */
export async function readFixPr(gh: GitHubClient, migration: MigrationResult): Promise<PullRequest> {
  const { repo, prNumber, baseSha } = migration;
  const pr = await gh.getPullRequest(repo, prNumber);
  const name = `${repo}#${prNumber}`;

  if (pr.state !== "open") {
    throw new Error(`Fix PR ${name} is not open (state: ${pr.state}).`);
  }
  if (pr.head.repo !== repo) {
    throw new Error(`Fix PR ${name} comes from '${pr.head.repo}', not from ${repo}.`);
  }
  if (!SHA_PATTERN.test(pr.head.sha)) {
    throw new Error(`Fix PR ${name} has no 40-hex head SHA.`);
  }
  // A `ready/` branch moves as fixes merge into it; the comparison below still ties the fix to the migration base.
  if (!isReadyBranch(pr.base?.ref) && pr.base?.sha !== baseSha) {
    throw new Error(`Fix PR ${name} base ${pr.base?.sha} does not match the migration base ${baseSha}.`);
  }
  const comparison = await gh.compareCommits(repo, baseSha, pr.head.sha);
  if (comparison.mergeBaseSha !== baseSha) {
    throw new Error(`Fix commit ${pr.head.sha} is not built on the migration base ${baseSha}.`);
  }
  return pr;
}
