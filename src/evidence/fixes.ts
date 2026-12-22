// `provenance.json` and `guard-matrix.json`: one record per fix that reached a verdict, and the drill attacks.
import path from "node:path";
import type { GitHubClient } from "../github/gh.js";
import { GUARD_CONTEXT } from "../github/ready.js";
import { Provenance, loadGuardRecord, readProvenance } from "../guard/provenance.js";
import type { GuardRecord } from "../guard/run.js";
import { DrillIndex, drillRecords, fixKeys, isMarked } from "./drill.js";
import {
  Kind,
  Line,
  ResultFile,
  Runs,
  Source,
  compare,
  fileSource,
  lineSource,
  numberOrNull,
  shaOrNull,
  sortBy,
  textOrNull,
  uniqueSources
} from "./types.js";

export interface ProvenanceRecord {
  kind: Kind;
  repo: string;
  pr: number | null;
  prUrl: string | null;
  base: string | null;
  fixSha: string | null;
  expectedHeadOid: string | null;
  guardStates: Array<{ state: string; at: string }>;
  verdict: "pass" | "review" | "block";
  notArmedReason: string | null;
  armedAt: string | null;
  disarmedAt: string | null;
  mergeCommit: string | null;
  mergedAt: string | null;
  checksAtMerge: Array<{ name: string; conclusion: string | null; appId: number | null }>;
  sonar: { analysisId: string | null; gate: string | null; url: string | null } | null;
  diffSha256: string | null;
  forkMainUnchanged: boolean | null;
  sources: Source[];
}

export interface GuardMatrixRecord {
  kind: "drill";
  attack: string;
  description: string | null;
  pr: number | null;
  prUrl: string | null;
  blockedBy: string[];
  guardState: "failure" | "error" | "pending" | null;
  githubAllowedMerge: boolean | null;
  source: Source;
}

/** What is known about one fix: its Guard record file and its ledger lines, oldest first. */
interface Fix {
  repo: string;
  sha7: string;
  lines: Line[];
  file?: ResultFile;
}

const GUARD_RUN = /^guard:([^:]+):([0-9a-f]{7})$/;
const VERDICTS = new Set(["pass", "review", "block"]);

function fixOf(fixes: Map<string, Fix>, repo: string, sha7: string): Fix {
  const key = `${repo}@${sha7}`;
  const fix = fixes.get(key) ?? { repo, sha7, lines: [] };
  fixes.set(key, fix);
  return fix;
}

function collectFixes(runs: Runs): Fix[] {
  const fixes = new Map<string, Fix>();
  const files = [...runs.guards].sort((a, b) => compare(String(a.data.decidedAt), String(b.data.decidedAt)));
  for (const file of files) {
    const { repo, fixSha } = file.data;
    if (typeof repo === "string" && shaOrNull(fixSha)) fixOf(fixes, repo, String(fixSha).slice(0, 7)).file = file;
  }
  for (const line of runs.lines) {
    const match = line.step.startsWith("guard") ? GUARD_RUN.exec(line.runId) : null;
    if (match) fixOf(fixes, match[1], match[2]).lines.push(line);
  }
  for (const fix of fixes.values()) fix.lines.sort((a, b) => compare(a.ts, b.ts));
  return [...fixes.values()];
}

const latest = (fix: Fix, step: string, event?: string): Line | undefined =>
  fix.lines.filter((l) => l.step === step && (event === undefined || l.event === event)).at(-1);

/** The merge as GitHub reports it now; only asked when online. A file that is no Guard record is not asked about. */
async function liveProvenance(gh: GitHubClient | undefined, root: string, fix: Fix): Promise<Provenance | undefined> {
  if (!gh || !fix.file) return undefined;
  let record: GuardRecord;
  try {
    record = loadGuardRecord(path.resolve(root, fix.file.file));
  } catch {
    return undefined;
  }
  return readProvenance(gh, record);
}

interface Merge {
  mergeCommit: string | null;
  mergedAt: string | null;
  base: string | null;
  checksAtMerge: ProvenanceRecord["checksAtMerge"];
  forkMainUnchanged: boolean | null;
}

function mergeChecks(seen: Record<string, any>): ProvenanceRecord["checksAtMerge"] {
  const checks = (seen.checksAtMerge ?? []).map((c: any) => ({
    name: String(c.name),
    conclusion: textOrNull(c.conclusion),
    appId: numberOrNull(c.appId)
  }));
  const statuses = (seen.statusesAtMerge ?? [])
    .filter((s: any) => s.context === GUARD_CONTEXT)
    .map((s: any) => ({ name: GUARD_CONTEXT, conclusion: textOrNull(s.state), appId: null }));
  return sortBy([...checks, ...statuses], (c) => [c.name, c.appId, c.conclusion]);
}

/**
 * The merge commit and time come from GitHub now, when it was asked. What held at the merge is what the ledger
 * recorded then, because the default branch may have moved since.
 */
function mergeOf(fix: Fix, live: Provenance | undefined): Merge {
  const recorded = latest(fix, "guard.provenance", "merged")?.data;
  const now = live?.outcome === "merged" ? live : undefined;
  const then: Record<string, any> = recorded ?? now ?? {};
  const alreadyMerged = latest(fix, "guard.already_merged")?.data;
  return {
    mergeCommit: shaOrNull(now?.mergeCommit) ?? shaOrNull(then.mergeCommit) ?? shaOrNull(alreadyMerged?.mergeCommit),
    mergedAt: textOrNull(now?.mergedAt) ?? textOrNull(then.mergedAt),
    base: textOrNull(then.base),
    checksAtMerge: mergeChecks(then),
    forkMainUnchanged: typeof then.forkMainUnchanged === "boolean" ? then.forkMainUnchanged : null
  };
}

function guardStates(fix: Fix): ProvenanceRecord["guardStates"] {
  return fix.lines
    .filter((l) => l.step === "guard.status" && l.event === "posted" && l.data.context === GUARD_CONTEXT)
    .map((l) => ({ state: String(l.data.state), at: l.ts }));
}

function sonarOf(receipt: Record<string, any> | undefined, repo: string, pr: number | null) {
  const sonar = receipt?.sonar;
  if (!sonar) return null;
  const key = textOrNull(sonar.projectKey);
  const url =
    key && pr ? `https://sonarcloud.io/dashboard?id=${encodeURIComponent(key)}&pullRequest=${pr}` : null;
  return { analysisId: textOrNull(sonar.analysisId), gate: textOrNull(sonar.gate), url };
}

function verdictOf(fix: Fix): ProvenanceRecord["verdict"] | undefined {
  const verdict = fix.file?.data.verdict ?? latest(fix, "guard", "decided")?.data.verdict;
  return VERDICTS.has(verdict) ? verdict : undefined;
}

/** The PR number and fix SHA, from the Guard record or else from the lines that carry them. */
function identity(fix: Fix): { pr: number | null; fixSha: string | null } {
  const data = [fix.file?.data, ...fix.lines.map((l) => l.data)];
  const pr = data.map((d) => d?.prNumber).find(Number.isInteger) ?? null;
  const fixSha = data.map((d) => shaOrNull(d?.fixSha ?? d?.sha)).find(Boolean) ?? null;
  return { pr, fixSha };
}

function armingOf(fix: Fix) {
  const armed = latest(fix, "guard.armed", "armed");
  const refused = latest(fix, "guard.armed", "not_armed");
  const reason = fix.file?.data.notArmedReason ?? refused?.data.reason;
  return {
    notArmedReason: fix.file?.data.armed === true ? null : textOrNull(reason),
    armedAt: armed?.ts ?? null,
    disarmedAt: latest(fix, "guard.disarmed")?.ts ?? null
  };
}

function sourcesOf(fix: Fix): Source[] {
  const lines = fix.lines.map(lineSource);
  return uniqueSources(fix.file ? [...lines, fileSource(fix.file.file)] : lines);
}

async function isDrillOnGitHub(gh: GitHubClient | undefined, repo: string, pr: number | null): Promise<boolean> {
  if (!gh || !pr) return false;
  try {
    return /^\[DRILL\]/.test((await gh.getPullRequest(repo, pr)).title ?? "");
  } catch {
    return false;
  }
}

async function provenanceRecord(
  fix: Fix,
  drills: DrillIndex,
  root: string,
  gh: GitHubClient | undefined
): Promise<ProvenanceRecord | undefined> {
  const verdict = verdictOf(fix);
  if (!verdict) return undefined;
  const { repo } = fix;
  const { pr, fixSha } = identity(fix);
  const keys = [...fixKeys({ repo, prNumber: pr }), `${repo}@${fix.sha7}`];
  const marked = fix.file !== undefined && isMarked(fix.file.data, fix.file.file);
  if (marked || (await isDrillOnGitHub(gh, repo, pr))) drills.add(keys);
  const receipt = fix.file?.data.receipt ?? latest(fix, "guard.receipt")?.data;
  const merge = mergeOf(fix, await liveProvenance(gh, root, fix));
  return {
    kind: drills.has(keys) ? "drill" : "real",
    repo,
    pr,
    prUrl: pr ? `https://github.com/${repo}/pull/${pr}` : null,
    ...merge,
    base: textOrNull(receipt?.baseRef) ?? merge.base,
    fixSha,
    expectedHeadOid: shaOrNull(receipt?.expectedHeadOid),
    guardStates: guardStates(fix),
    verdict,
    ...armingOf(fix),
    sonar: sonarOf(receipt, repo, pr),
    diffSha256: textOrNull(receipt?.diffSha256),
    sources: sourcesOf(fix)
  };
}

/** Also adds to `drills` the fixes that only their record or their PR title mark as staged. */
export async function buildProvenance(
  runs: Runs,
  drills: DrillIndex,
  root: string,
  gh?: GitHubClient
): Promise<ProvenanceRecord[]> {
  const records: ProvenanceRecord[] = [];
  for (const fix of collectFixes(runs)) {
    const record = await provenanceRecord(fix, drills, root, gh);
    if (record) records.push(record);
  }
  return sortBy(records, (r) => [r.guardStates[0]?.at ?? r.mergedAt, r.repo, r.pr, r.fixSha]);
}

function attackRecord(data: Record<string, any>, source: Source): GuardMatrixRecord | undefined {
  const attack = textOrNull(data.attack ?? data.attackId ?? data.id);
  if (!attack) return undefined;
  const prUrl = textOrNull(data.prUrl);
  const pr = data.pr ?? data.prNumber ?? Number(/\/pull\/(\d+)/.exec(prUrl ?? "")?.[1]);
  const state = data.guardState;
  const allowed = data.githubAllowedMerge ?? data.merged;
  return {
    kind: "drill",
    attack,
    description: textOrNull(data.description),
    pr: numberOrNull(pr),
    prUrl,
    blockedBy: Array.isArray(data.blockedBy) ? data.blockedBy.map(String) : [],
    guardState: state === "failure" || state === "error" || state === "pending" ? state : null,
    githubAllowedMerge: typeof allowed === "boolean" ? allowed : null,
    source
  };
}

/** Drill result files, and ledger lines of a drill that name an attack. A file's record wins over a line's. */
export function buildGuardMatrix(runs: Runs): GuardMatrixRecord[] {
  const fromLines = runs.lines
    .filter((l) => typeof l.data.attack === "string" && isMarked(l.data, l.file))
    .map((l) => attackRecord(l.data, lineSource(l)));
  const fromFiles = runs.drills.flatMap((file) =>
    drillRecords(file).map((data) => attackRecord(data, fileSource(file.file)))
  );
  const unique = new Map<string, GuardMatrixRecord>();
  for (const record of [...fromLines, ...fromFiles]) {
    if (record) unique.set(`${record.attack}\n${record.prUrl ?? record.pr}`, record);
  }
  return sortBy([...unique.values()], (r) => [r.attack, r.prUrl, r.source.file]);
}
