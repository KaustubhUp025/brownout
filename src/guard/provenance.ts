// What GitHub did with a fix PR after the Guard, and whether the two keys held. It only reads GitHub.
import type { CheckRun, GitHubClient, PullRequest } from "../github/gh.js";
import { GUARD_CONTEXT, SONAR_CONTEXT, SONAR_INTEGRATION_ID, isReadyBranch } from "../github/ready.js";
import { Ledger } from "../store/ledger.js";
import { hideLocalPaths } from "../util/localPaths.js";
import { safeText } from "../util/redact.js";
import { REPO_PATTERN, SHA_PATTERN, readJsonFile } from "../verifier/inputs.js";
import type { GuardRecord } from "./run.js";

export interface MergedProvenance {
  outcome: "merged";
  mergeCommit?: string;
  mergedAt?: string;
  base: string;
  headAtMerge: string;
  headMatches: boolean;
  checksAtMerge: Array<{ name: string; conclusion: string | null; appId: number | null }>;
  statusesAtMerge: Array<{ context: string; state: string }>;
  sonarPinned: boolean;
  guardGreen: boolean;
  forkMainUnchanged: boolean;
  mergeIntoReady: boolean;
}

/** A merge is a clean success only when every proof holds. */
export function mergeHolds(fix: MergedProvenance): boolean {
  return fix.headMatches && fix.sonarPinned && fix.guardGreen && fix.forkMainUnchanged && fix.mergeIntoReady;
}

export type Provenance =
  | MergedProvenance
  | { outcome: "closed"; closedAt?: string }
  | { outcome: "waiting"; autoMerge: boolean }
  | { outcome: "unknown"; reason: string };

export const PROVENANCE_EXIT_CODES: Record<Provenance["outcome"], number> = {
  merged: 0,
  waiting: 4,
  closed: 5,
  unknown: 6
};

const clean = (value: string) => safeText(value);
const cleanOptional = (value: string | undefined) => (value === undefined ? undefined : clean(value));

/** The check run that only the SonarQube Cloud app can have made. */
export function pinnedSonarCheck<T extends Pick<CheckRun, "name" | "appId">>(checks: T[]): T | undefined {
  return checks.find((c) => c.name === SONAR_CONTEXT && c.appId === SONAR_INTEGRATION_ID);
}

/** Records made before receipts armed with the fix SHA as the expected head. */
function armedHead(record: GuardRecord): string | null {
  if (record.receipt) return record.receipt.expectedHeadOid;
  return record.armed ? record.fixSha : null;
}

async function mergedProvenance(gh: GitHubClient, record: GuardRecord, pr: PullRequest): Promise<MergedProvenance> {
  const { repo, fixSha } = record;
  const checks = await gh.listCheckRuns(repo, fixSha);
  const statuses = await gh.listCommitStatuses(repo, fixSha);
  const defaultHead = await gh.resolveRef(repo, await gh.getDefaultBranch(repo));
  const base = pr.base?.ref ?? "unknown";
  return {
    outcome: "merged",
    mergeCommit: cleanOptional(pr.mergeCommitSha),
    mergedAt: cleanOptional(pr.mergedAt),
    base: clean(base),
    headAtMerge: clean(pr.head.sha),
    headMatches: pr.head.sha === armedHead(record),
    checksAtMerge: checks.map(({ name, conclusion, appId }) => ({
      name: clean(name),
      conclusion: conclusion === null ? null : clean(conclusion),
      appId
    })),
    statusesAtMerge: statuses.map(({ context, state }) => ({ context: clean(context), state: clean(state) })),
    sonarPinned: pinnedSonarCheck(checks.filter((c) => c.conclusion === "success")) !== undefined,
    guardGreen: statuses.some((s) => s.context === GUARD_CONTEXT && s.state === "success"),
    forkMainUnchanged: defaultHead === record.baseSha,
    mergeIntoReady: isReadyBranch(base)
  };
}

/** Never throws: what cannot be read is `unknown`, with the reason. */
export async function readProvenance(gh: GitHubClient, record: GuardRecord): Promise<Provenance> {
  try {
    const pr = await gh.getPullRequest(record.repo, record.prNumber);
    if (pr.merged) return await mergedProvenance(gh, record, pr);
    if (pr.state === "closed") return { outcome: "closed", closedAt: cleanOptional(pr.closedAt) };
    return { outcome: "waiting", autoMerge: pr.autoMerge === true };
  } catch (err: unknown) {
    return { outcome: "unknown", reason: safeText(hideLocalPaths(err instanceof Error ? err.message : String(err)), 200) };
  }
}

/** A Guard record file, with the fields that go into GitHub requests checked. */
export function loadGuardRecord(filePath: string): GuardRecord {
  const data = readJsonFile(filePath);
  const valid =
    REPO_PATTERN.test(String(data.repo)) &&
    Number.isInteger(data.prNumber) &&
    SHA_PATTERN.test(String(data.fixSha)) &&
    SHA_PATTERN.test(String(data.baseSha));
  if (!valid) throw new Error(`Not a Guard record: ${filePath}`);
  return data as GuardRecord;
}

export function recordProvenance(record: GuardRecord, provenance: Provenance, runsDir: string): void {
  const { repo, prNumber, fixSha } = record;
  const ledger = new Ledger({ runId: `guard:${repo}:${fixSha.slice(0, 7)}`, runsDir });
  const diffSha256 = record.receipt?.diffSha256 ?? null;
  ledger.append("guard.provenance", provenance.outcome, { ...provenance, repo, prNumber, fixSha, diffSha256 });
}

function cell(value: unknown): string {
  if (value === undefined) return "not recorded";
  if (!Array.isArray(value)) return String(value);
  return value.map((entry: object) => Object.values(entry).join(" ")).join("; ") || "none";
}

export function renderProvenance(record: GuardRecord, provenance: Provenance): string {
  const rows = Object.entries({ pr: `${record.repo}#${record.prNumber}`, ...provenance });
  return rows.map(([field, value]) => `${field.padEnd(18)} | ${safeText(cell(value))}`).join("\n");
}

/** `brownout provenance --guard <file>`. */
export async function runProvenanceCommand(guardPath: string | undefined, gh: GitHubClient, runsDir: string): Promise<void> {
  if (!guardPath) {
    console.error("Error: --guard <guard-file.json> is required for provenance command.");
    process.exitCode = 1;
    return;
  }
  try {
    const record = loadGuardRecord(guardPath);
    const provenance = await readProvenance(gh, record);
    recordProvenance(record, provenance, runsDir);
    console.log(renderProvenance(record, provenance));
    process.exitCode = PROVENANCE_EXIT_CODES[provenance.outcome];
  } catch (err: unknown) {
    console.error(`Provenance failed: ${safeText(hideLocalPaths(err instanceof Error ? err.message : String(err)))}`);
    process.exitCode = 1;
  }
}
