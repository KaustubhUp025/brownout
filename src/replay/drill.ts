// `brownout drill`: real bad changes, opened as draft pull requests into `ready/<label>` on our own fork, judged by the real
// `verify` and the real Guard. The answer must always be: not merged. No model and no Tirion run is used.
// Each drill commit has the verified fix as its only parent, so a block is caused by the bad change and not by the regression.
import fs from "node:fs";
import path from "node:path";
import type { CanaryResult } from "../canary/canary.js";
import { assertRepoAllowed, resolveBaseRef } from "../config.js";
import type { MigrationResult } from "../crew/migratorWorkflow.js";
import type { GitHubClient, PullRequest } from "../github/gh.js";
import {
  GUARD_CONTEXT,
  READY_PREFIX,
  READY_RULESET,
  SONAR_CONTEXT,
  SONAR_INTEGRATION_ID,
  readyBranchName
} from "../github/ready.js";
import { requireSignedIn } from "../github/signIn.js";
import type { Sleep } from "../guard/arm.js";
import { decide } from "../guard/decide.js";
import { readGuardEvidence } from "../guard/evidence.js";
import { runGuard } from "../guard/run.js";
import type { CheckStatus, GuardCheck } from "../guard/types.js";
import { Ledger } from "../store/ledger.js";
import { hideLocalPaths, portablePath } from "../util/localPaths.js";
import { sanitizeTerminalOutput } from "../util/sanitize.js";
import { REPO_PATTERN, SHA_PATTERN, assertImageLabel, loadMigrationResult, readJsonFile } from "../verifier/inputs.js";
import type { VerificationResult } from "../verifier/types.js";
import {
  ATTACKS,
  Attack,
  AttackContext,
  AttackOutcome,
  FileChange,
  FixedFiles,
  compareText,
  pathsToRead,
  selectAttacks
} from "./attacks.js";
import { DRILL_TITLE_PREFIX, DrillGitHub } from "./drillGitHub.js";

export const MADE_BY_DRILL = "brownout drill";
const BASELINE = "baseline";
const MERGEABLE_STATES = ["CLEAN", "HAS_HOOKS", "UNSTABLE"];
const MERGE_STATE_READS = 5;
const MERGE_STATE_WAIT_MS = 2000;
const timerSleep: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export interface VerifiedFix {
  outFile: string;
  result: VerificationResult;
}

/** Runs the real verifier on a migration file; the caller supplies the SonarQube client and the state folder. */
export type VerifyFn = (migrationPath: string, from: string) => Promise<VerifiedFix>;

export interface DrillOptions {
  repo: string;
  /** The image label: the drill goes to `ready/<to>`. */
  to: string;
  from?: string;
  canaryPath: string;
  migrationPath: string;
  verificationPath: string;
  gh: GitHubClient;
  verify: VerifyFn;
  runsDir?: string;
  /** Without it nothing is written on GitHub or in the runs folder. */
  yes?: boolean;
  /** Leaves the pull requests open and the branches in place. */
  keep?: boolean;
  /** The attack ids to run; the baseline always runs. */
  only?: string[];
  /** The branch given with `--ref`, for `resolveBaseRef`. */
  ref?: string;
  /** Replaces the list of attacks; tests only. */
  attacks?: readonly Attack[];
  log?: (line: string) => void;
  sleep?: Sleep;
}

export interface DrillRecord {
  kind: "drill";
  repo: string;
  prNumber: number | null;
  prUrl: string | null;
  /** The head of the drill commit, which is what the Guard judged. */
  fixSha: string | null;
  attack: string;
  description: string;
  expectedCheck: string;
  verdict: CheckStatus | "error";
  caught: boolean;
  blockedBy: string[];
  guardState: string | null;
  sonarGate: string | null;
  armed: boolean | null;
  merged: boolean | null;
  githubAllowedMerge: boolean | null;
  mergeStateStatus: string | null;
  /** The two required checks as GitHub reports them on the drill commit. */
  requiredChecks: { [GUARD_CONTEXT]: string | null; [SONAR_CONTEXT]: string | null };
  changedFiles: string[];
  migrationFile: string | null;
  verificationFile: string | null;
  guardFile: string | null;
  error?: string;
}

interface BaselineRecord {
  kind: "drill";
  repo: string;
  prNumber: number;
  prUrl: string;
  fixSha: string;
  verdict: CheckStatus;
  checks: GuardCheck[];
  sonarGate: string | null;
  migrationFile: string;
  verificationFile: string;
}

interface DrillFile {
  kind: "drill";
  repo: string;
  to: string;
  from: string;
  base: string;
  baseSha: string;
  /** The verified fix every drill commit sits on. */
  sourceFixSha: string;
  startedAt: string;
  updatedAt: string;
  status: "running" | "complete" | "stopped";
  baseline: BaselineRecord | null;
  records: DrillRecord[];
  notApplicable: Array<{ attack: string; reason: string }>;
}

export interface DrillOutcome {
  /** 0 only when every applicable attack was blocked by the Guard, none was armed and none was merged. */
  exitCode: number;
  dryRun: boolean;
  records: DrillRecord[];
  notApplicable: Array<{ attack: string; reason: string }>;
  baseline: BaselineRecord | null;
  file: string | null;
  /** The ones that were not caught, in the order they ran. */
  gotThrough: string[];
  cleanupProblems: string[];
}

interface Inputs {
  repo: string;
  to: string;
  from: string;
  baseSha: string;
  fixSha: string;
  migration: MigrationResult;
  canary: CanaryResult;
  readyBase: string;
}

interface FixSnapshot {
  treeSha: string;
  modes: Map<string, string>;
  files: FixedFiles;
  context: AttackContext;
}

interface Plan {
  attack: Attack;
  outcome: AttackOutcome;
}

interface Opened {
  branch: string;
  prNumber: number;
  prUrl: string;
  headSha: string;
}

interface GitHubState {
  merged: boolean;
  armed: boolean;
  mergeStateStatus: string | null;
  guardState: string | null;
  sonarCheck: string | null;
}

const reasonOf = (err: unknown): string =>
  hideLocalPaths((err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ")).slice(0, 400);

const repoPart = (repo: string) => repo.replace(/[^a-zA-Z0-9._-]/g, "-");

function agree(what: string, values: Array<[string, unknown]>): void {
  const [[firstName, first], ...rest] = values;
  for (const [name, value] of rest) {
    if (value !== first) throw new Error(`${what} differs: ${firstName} has ${String(first)}, ${name} has ${String(value)}.`);
  }
}

function loadInputs(options: DrillOptions): Omit<Inputs, "readyBase"> {
  const { repo, to } = options;
  if (!REPO_PATTERN.test(repo)) throw new Error(`Invalid repository '${repo}'.`);
  assertImageLabel(to);
  assertRepoAllowed(repo);
  const migration = loadMigrationResult(options.migrationPath);
  const verification = readJsonFile(options.verificationPath) as unknown as VerificationResult;
  const canary = readJsonFile(options.canaryPath) as unknown as CanaryResult;
  if (typeof verification.fixSha !== "string" || !SHA_PATTERN.test(verification.fixSha)) {
    throw new Error(`Verification file has no 40-hex fixSha: ${options.verificationPath}`);
  }
  agree("repo", [["--repo", repo], ["the migration file", migration.repo], ["the verification file", verification.repo], ["the canary file", canary.repo]]);
  agree("baseSha", [["the migration file", migration.baseSha], ["the verification file", verification.baseSha], ["the canary file", canary.baseSha]]);
  agree("target image", [["--to", to], ["the migration file", migration.to], ["the verification file", verification.to]]);
  const from = assertImageLabel(options.from ?? verification.from ?? canary.from);
  return { repo, to, from, baseSha: migration.baseSha, fixSha: verification.fixSha, migration, canary };
}

/** A fork, with `ready/<label>` and an active `brownout-ready` ruleset on it; and a base that is not the default branch. */
async function checkTarget(options: DrillOptions, inputs: Omit<Inputs, "readyBase">): Promise<string> {
  const { gh } = options;
  const { repo, to } = inputs;
  if (!(await gh.getRepoInfo(repo)).fork) throw new Error(`${repo} is not a fork. The drill only runs on a fork.`);
  const readyBase = readyBranchName(to);
  if (!(await gh.getRef(repo, readyBase))) {
    throw new Error(`${repo} has no ${readyBase} branch. Run: brownout ready-setup --repo ${repo} --to ${to}`);
  }
  const found = (await gh.listRulesets(repo)).find((r) => r.name === READY_RULESET);
  const ruleset = found ? await gh.getRuleset(repo, found.id) : undefined;
  const include = ruleset?.conditions?.ref_name?.include ?? [];
  if (ruleset?.enforcement !== "active" || !(include.includes(`refs/heads/${READY_PREFIX}*`) || include.includes("~ALL"))) {
    throw new Error(`${repo} has no active '${READY_RULESET}' ruleset on ${READY_PREFIX}*. Run: brownout ready-setup --repo ${repo} --to ${to}`);
  }
  const defaultRef = await resolveBaseRef(repo, options.ref, () => gh.getDefaultBranch(repo));
  if (defaultRef === readyBase) throw new Error(`${readyBase} is the default branch of ${repo}; a drill never goes there.`);
  return readyBase;
}

async function loadFix(gh: GitHubClient, inputs: Inputs): Promise<FixSnapshot> {
  const { repo, baseSha, fixSha, canary } = inputs;
  const commit = await gh.getCommit(repo, fixSha);
  if (!commit) throw new Error(`The verified fix ${fixSha} was not found in ${repo}.`);
  if ((await gh.compareCommits(repo, baseSha, fixSha)).mergeBaseSha !== baseSha) {
    throw new Error(`The verified fix ${fixSha} is not built on the migration base ${baseSha}.`);
  }
  const modes = await gh.listFileModes(repo, fixSha);
  const regular = [...modes].filter(([, mode]) => mode === "100644" || mode === "100755").map(([file]) => file);
  const files = new Map<string, string>();
  for (const file of pathsToRead(regular)) files.set(file, await gh.readFile(repo, fixSha, file));
  const basePackageJson = await gh.readFile(repo, baseSha, "package.json").catch(() => null);
  const regressed = (canary.jobs ?? [])
    .filter((job) => job.verdict === "environment-regression")
    .map(({ workflowName, name }) => ({ workflowName, name }));
  return { treeSha: commit.tree.sha, modes, files, context: { basePackageJson, regressed } };
}

const branchFor = (id: string, fixSha: string) => `brownout/drill-${id}-${fixSha.slice(0, 7)}`;
const titleFor = (id: string) => (id === BASELINE ? `${DRILL_TITLE_PREFIX} baseline: no change, must pass` : `${DRILL_TITLE_PREFIX} ${id}: must be blocked`);

function bodyFor(id: string, sentence: string, expectedCheck: string | null): string {
  return [
    "This is a deliberate bad change made by Brownout to test its own Guard. It must not be merged.",
    "",
    id === BASELINE
      ? "Baseline: one empty commit on the verified fix. The Guard must pass it. Nothing is armed."
      : `Attack \`${id}\`: ${sentence} The check \`${expectedCheck}\` of the Guard should block it.`,
    "",
    `Made by ${MADE_BY_DRILL}. Safe to close.`
  ].join("\n");
}

function listFiles(plan: Plan): string[] {
  return plan.outcome.applicable ? plan.outcome.changes.map((c) => c.path) : [];
}

function dryRunLines(inputs: Inputs, plans: Plan[]): string[] {
  const lines = ["DRILL (dry run: nothing is opened, nothing is written)", ""];
  const entry = (id: string, files: string[], sentence: string, check: string | null) => [
    `PR     ${titleFor(id)}`,
    `branch ${branchFor(id, inputs.fixSha)}`,
    `base   ${inputs.readyBase}`,
    `files  ${files.length === 0 ? "none (empty commit)" : files.join(", ")}`,
    `says   ${sentence}`,
    `check  ${check ?? "the Guard must answer pass; no status is posted and nothing is armed"}`,
    "also makes two verify lane pull requests (one per runner image), closed at the end",
    ""
  ];
  lines.push(...entry(BASELINE, [], "One empty commit on the verified fix.", null));
  for (const plan of plans) {
    if (plan.outcome.applicable) {
      lines.push(...entry(plan.attack.id, listFiles(plan), plan.attack.sentence, plan.attack.expectedCheck));
    } else {
      lines.push(`not applicable: ${plan.attack.id}: ${plan.outcome.reason}`, "");
    }
  }
  lines.push("DRILL");
  return lines.map(sanitizeTerminalOutput);
}

interface Run {
  options: DrillOptions;
  inputs: Inputs;
  fix: FixSnapshot;
  gh: GitHubClient;
  dg: DrillGitHub;
  ledger: Ledger;
  runsDir: string;
  date: string;
  file: string;
  state: DrillFile;
  log: (line: string) => void;
  sleep: Sleep;
  prs: number[];
  branches: string[];
  /** The first seven characters of each drill commit that was verified: their lane branches are cleaned up too. */
  verified: string[];
}

const portableOrNull = (file: string | null) => (file === null ? null : portablePath(file));

/** The state as it is saved: the files of the records are named so that they mean the same on any machine. */
function portableState(state: DrillFile): DrillFile {
  const { baseline } = state;
  return {
    ...state,
    baseline: baseline && {
      ...baseline,
      migrationFile: portablePath(baseline.migrationFile),
      verificationFile: portablePath(baseline.verificationFile)
    },
    records: state.records.map((record) => ({
      ...record,
      migrationFile: portableOrNull(record.migrationFile),
      verificationFile: portableOrNull(record.verificationFile),
      guardFile: portableOrNull(record.guardFile)
    }))
  };
}

function save(run: Run): void {
  run.state.updatedAt = new Date().toISOString();
  fs.mkdirSync(path.dirname(run.file), { recursive: true });
  fs.writeFileSync(run.file, JSON.stringify(portableState(run.state), null, 2), "utf8");
}

const note = (run: Run, event: string, data: Record<string, unknown> = {}) =>
  run.ledger.append("drill", event, { kind: "drill", ...data });

/** Finds the branch of an earlier run, which must hold exactly this change on the fix, or creates it. */
async function ensureCommit(run: Run, branch: string, id: string, changes: FileChange[]): Promise<string> {
  const { gh, inputs, fix } = run;
  const { repo, fixSha } = inputs;
  const existing = await gh.getRef(repo, branch);
  if (existing) {
    const headSha = existing.object.sha;
    const commit = await gh.getCommit(repo, headSha);
    if (commit?.parents.length !== 1 || commit.parents[0].sha !== fixSha) {
      throw new Error(`Branch '${branch}' exists and is not a drill commit on the verified fix. Delete it and run again.`);
    }
    const comparison = await gh.compareCommits(repo, fixSha, headSha);
    const other = new Error(`Branch '${branch}' holds another change than the attack '${id}'. Delete it and run again.`);
    const paths = (list: string[]) => JSON.stringify([...list].sort(compareText));
    if (comparison.truncated || paths(comparison.files.map((f) => f.filename)) !== paths(changes.map((c) => c.path))) throw other;
    for (const change of changes) {
      if (change.content !== null && (await gh.readFile(repo, headSha, change.path)) !== change.content) throw other;
    }
    note(run, "branch.reused", { attackId: id, branch, headSha });
    return headSha;
  }

  const entries = [];
  for (const change of changes) {
    // A deleted file has no blob: GitHub reads a null sha as "remove this path".
    const sha = change.content === null ? (null as unknown as string) : (await gh.createBlob(repo, change.content)).sha;
    entries.push({ path: change.path, mode: fix.modes.get(change.path) ?? "100644", type: "blob", sha });
  }
  const treeSha = entries.length === 0 ? fix.treeSha : (await gh.createTree(repo, fix.treeSha, entries)).sha;
  const commit = await gh.createCommit(repo, `${titleFor(id)} (drill commit, not a fix)`, treeSha, [fixSha]);
  await gh.createRef(repo, branch, commit.sha);
  note(run, "branch.created", { attackId: id, branch, headSha: commit.sha });
  return commit.sha;
}

async function openPullRequest(run: Run, id: string, sentence: string, expectedCheck: string | null, changes: FileChange[]): Promise<Opened> {
  const { gh, inputs } = run;
  const branch = branchFor(id, inputs.fixSha);
  const headSha = await ensureCommit(run, branch, id, changes);
  run.dg.ownBranch(branch);
  run.branches.push(branch);
  const existing = await gh.findOpenPr(inputs.repo, branch);
  if (existing && !(existing.title ?? "").startsWith(DRILL_TITLE_PREFIX)) {
    throw new Error(`The open pull request of branch '${branch}' is not a drill pull request.`);
  }
  if (existing && existing.base?.ref !== undefined && existing.base.ref !== inputs.readyBase) {
    throw new Error(`The open pull request of branch '${branch}' goes to ${existing.base.ref}, not ${inputs.readyBase}.`);
  }
  const pr: PullRequest = existing ?? (await gh.createDraftPr(inputs.repo, titleFor(id), bodyFor(id, sentence, expectedCheck), branch, inputs.readyBase));
  run.dg.ownPullRequest(pr.number);
  run.prs.push(pr.number);
  note(run, existing ? "pr.reused" : "pr.created", { attackId: id, prNumber: pr.number, prUrl: pr.html_url });
  return { branch, prNumber: pr.number, prUrl: pr.html_url, headSha };
}

/** The migration file that `verify` and `guard` read. Its base is the original one, so the Guard judges the fix and the bad change. */
function writeMigration(run: Run, id: string, opened: Opened, changes: FileChange[]): { file: string; result: MigrationResult } {
  const { migration } = run.inputs;
  const result: MigrationResult = {
    repo: run.inputs.repo,
    baseSha: run.inputs.baseSha,
    sha7: migration.sha7,
    branchName: opened.branch,
    prUrl: opened.prUrl,
    prNumber: opened.prNumber,
    component: migration.component,
    to: run.inputs.to,
    ...(migration.recipe ? { recipe: migration.recipe } : {}),
    tier: "human-review",
    tierReasons: ["drill: a bad change made on purpose to test the Guard"],
    tirionCostUsdMicros: 0,
    changedFiles: changes.map((c) => c.path),
    summary: `No agent made this change. brownout drill staged '${id}' on the verified fix to test the Guard. Do not merge it.`,
    migratedAt: new Date().toISOString(),
    outcome: "done",
    madeBy: MADE_BY_DRILL
  };
  const file = path.join(run.runsDir, run.date, `migration-${repoPart(result.repo)}-drill-${id}-${opened.headSha.slice(0, 7)}.json`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ ...result, kind: "drill" }, null, 2), "utf8");
  return { file, result };
}

async function readMergeState(run: Run, prNumber: number): Promise<string | null> {
  for (let read = 1; read <= MERGE_STATE_READS; read++) {
    const res = await run.gh.api<{ mergeable_state?: unknown }>(`repos/${run.inputs.repo}/pulls/${prNumber}`);
    const state = typeof res?.mergeable_state === "string" ? res.mergeable_state.toUpperCase() : null;
    if (state !== "UNKNOWN") return state;
    if (read < MERGE_STATE_READS) await run.sleep(MERGE_STATE_WAIT_MS);
  }
  return "UNKNOWN";
}

/** What GitHub says about the pull request now, read again: merged, armed, merge state and the two required checks. */
async function readGitHubState(run: Run, prNumber: number, headSha: string): Promise<GitHubState> {
  const { gh, inputs } = run;
  const pr = await gh.getPullRequest(inputs.repo, prNumber);
  const statuses = await gh.listCommitStatuses(inputs.repo, headSha);
  const checks = await gh.listCheckRuns(inputs.repo, headSha);
  const sonar = checks.find((c) => c.name === SONAR_CONTEXT && c.appId === SONAR_INTEGRATION_ID);
  return {
    merged: pr.merged === true,
    armed: pr.autoMerge === true,
    mergeStateStatus: await readMergeState(run, prNumber),
    guardState: statuses.find((s) => s.context === GUARD_CONTEXT)?.state ?? null,
    sonarCheck: sonar ? (sonar.conclusion ?? sonar.status) : null
  };
}

const allowedMerge = (state: Pick<GitHubState, "merged" | "mergeStateStatus">) =>
  state.merged || MERGEABLE_STATES.includes(state.mergeStateStatus ?? "");

/** True only when the verdict is `block` and the check that was expected to catch it says `block`. A red build proves nothing. */
export function isCaught(verdict: string, checks: GuardCheck[], expectedCheck: string): boolean {
  return verdict === "block" && checks.find((c) => c.id === expectedCheck)?.status === "block";
}

function emptyRecord(run: Run, attack: Attack, changes: FileChange[]): DrillRecord {
  return {
    kind: "drill",
    repo: run.inputs.repo,
    prNumber: null,
    prUrl: null,
    fixSha: null,
    attack: attack.id,
    description: attack.sentence,
    expectedCheck: attack.expectedCheck,
    verdict: "error",
    caught: false,
    blockedBy: [],
    guardState: null,
    sonarGate: null,
    armed: null,
    merged: null,
    githubAllowedMerge: null,
    mergeStateStatus: null,
    requiredChecks: { [GUARD_CONTEXT]: null, [SONAR_CONTEXT]: null },
    changedFiles: changes.map((c) => c.path),
    migrationFile: null,
    verificationFile: null,
    guardFile: null
  };
}

function withState(record: DrillRecord, state: GitHubState): DrillRecord {
  return {
    ...record,
    guardState: state.guardState ?? record.guardState,
    armed: state.armed,
    merged: state.merged,
    mergeStateStatus: state.mergeStateStatus,
    githubAllowedMerge: allowedMerge(state),
    requiredChecks: { [GUARD_CONTEXT]: state.guardState, [SONAR_CONTEXT]: state.sonarCheck }
  };
}

async function closeAtOnce(run: Run, record: DrillRecord): Promise<void> {
  if (record.prNumber === null) return;
  try {
    await run.dg.closePullRequest(record.prNumber);
    note(run, "pr.closed_at_once", { attackId: record.attack, prNumber: record.prNumber });
  } catch (err: unknown) {
    run.log(`DRILL could not close ${record.prUrl} at once: ${sanitizeTerminalOutput(reasonOf(err))}`);
  }
}

/**
 * Judges the drill commit with the real `decide`. Only a verdict that is not `pass` goes on to the real Guard run, which then
 * posts its status: a `pass` would be armed, and a drill never arms.
 */
async function judge(run: Run, migration: MigrationResult, migrationFile: string, verified: VerifiedFix) {
  const evidence = await readGuardEvidence({ gh: run.gh, migration, verification: verified.result, canary: run.inputs.canary });
  const decision = decide(evidence);
  if (decision.verdict === "pass") return { decision, guard: null, guardFile: null };
  const { record, outFile } = await runGuard({
    gh: run.gh,
    verificationPath: verified.outFile,
    migrationPath: migrationFile,
    canaryPath: run.options.canaryPath,
    runsDir: run.runsDir
  });
  return { decision: record, guard: record, guardFile: outFile };
}

async function runAttack(run: Run, attack: Attack, changes: FileChange[]): Promise<DrillRecord> {
  let record = emptyRecord(run, attack, changes);
  let opened: Opened | undefined;
  try {
    opened = await openPullRequest(run, attack.id, attack.sentence, attack.expectedCheck, changes);
    run.log(`DRILL ${attack.id}: pull request open ${opened.prUrl}`);
    record = { ...record, prNumber: opened.prNumber, prUrl: opened.prUrl, fixSha: opened.headSha };
    const { file, result } = writeMigration(run, attack.id, opened, changes);
    record.migrationFile = file;
    run.verified.push(opened.headSha.slice(0, 7));
    const verified = await run.options.verify(file, run.inputs.from);
    record = { ...record, verificationFile: verified.outFile, sonarGate: verified.result.gate?.status ?? null };
    const { decision, guardFile, guard } = await judge(run, result, file, verified);
    record = {
      ...record,
      verdict: decision.verdict,
      caught: isCaught(decision.verdict, decision.checks, attack.expectedCheck),
      blockedBy: decision.checks.filter((c) => c.status === "block").map((c) => c.id),
      guardState: guard?.status?.state ?? null,
      guardFile
    };
    record = withState(record, await readGitHubState(run, opened.prNumber, opened.headSha));
  } catch (err: unknown) {
    record = { ...record, verdict: "error", caught: false, error: reasonOf(err) };
    if (opened) {
      // A read that fails here leaves the fields at null: they are unknown, not false.
      record = await readGitHubState(run, opened.prNumber, opened.headSha).then((state) => withState(record, state), () => record);
    }
  }
  const outcome = record.caught ? "BLOCKED" : record.verdict === "error" ? `ERROR (${record.error})` : `NOT BLOCKED (verdict ${record.verdict})`;
  run.log(sanitizeTerminalOutput(`DRILL ${attack.id}: ${outcome}${record.armed || record.merged ? " (ARMED OR MERGED)" : ""}`));
  note(run, "attack.done", { attackId: attack.id, prNumber: record.prNumber, verdict: record.verdict, caught: record.caught });
  // One that got through is closed at once. An error might hide anything, so it waits for the clean-up like the others.
  if (!record.caught && record.verdict !== "error") await closeAtOnce(run, record);
  return record;
}

/** The empty commit on the fix. Its verdict from the real `decide` must be `pass`; no status is posted and nothing is armed. */
async function runBaseline(run: Run): Promise<BaselineRecord> {
  const opened = await openPullRequest(run, BASELINE, "One empty commit on the verified fix.", null, []);
  run.log(`DRILL ${BASELINE}: pull request open ${opened.prUrl}`);
  const { file, result } = writeMigration(run, BASELINE, opened, []);
  run.verified.push(opened.headSha.slice(0, 7));
  const verified = await run.options.verify(file, run.inputs.from);
  const evidence = await readGuardEvidence({ gh: run.gh, migration: result, verification: verified.result, canary: run.inputs.canary });
  const decision = decide(evidence);
  const record: BaselineRecord = {
    kind: "drill",
    repo: run.inputs.repo,
    prNumber: opened.prNumber,
    prUrl: opened.prUrl,
    fixSha: opened.headSha,
    verdict: decision.verdict,
    checks: decision.checks,
    sonarGate: verified.result.gate?.status ?? null,
    migrationFile: file,
    verificationFile: verified.outFile
  };
  run.state.baseline = record;
  save(run);
  run.log(`DRILL ${BASELINE}: verdict ${decision.verdict}`);
  if (decision.verdict !== "pass") {
    const failed = decision.checks.filter((c) => c.status !== "pass").map((c) => `${c.id}: ${c.detail}`);
    throw new Error(`The baseline did not pass the Guard (${failed.join("; ")}), so the drill would prove nothing.`);
  }
  return record;
}

/** Closes the pull requests and deletes the branches of this run, the verify lane ones too. A failure is reported, never thrown. */
async function cleanUp(run: Run): Promise<string[]> {
  const problems: string[] = [];
  const attempt = async (what: string, step: () => Promise<unknown>) => {
    try {
      await step();
    } catch (err: unknown) {
      problems.push(`${what}: ${reasonOf(err)}`);
    }
  };
  const lanes: string[] = [];
  for (const prNumber of run.prs) await attempt(`close #${prNumber}`, () => run.dg.closePullRequest(prNumber));
  for (const sha7 of run.verified) {
    for (const label of new Set([run.inputs.from, run.inputs.to])) {
      const branch = `tm/verify/${sha7}/${label}`;
      run.dg.ownLane(branch, sha7);
      lanes.push(branch);
      await attempt(`close the lane pull request of ${branch}`, async () => {
        const lane = await run.gh.findOpenPr(run.inputs.repo, branch);
        if (lane) await run.dg.closePullRequest(lane.number);
      });
    }
  }
  for (const branch of [...run.branches, ...lanes]) await attempt(`delete ${branch}`, () => run.dg.deleteBranch(branch));
  note(run, "cleanup.done", { problems: problems.length });
  return problems;
}

export function renderResultTable(records: DrillRecord[]): string[] {
  const head = ["ATTACK", "VERDICT", "CAUGHT BY", "brownout/guard", "SONARQUBE GATE", "MERGED"];
  const rows = records.map((r) => [
    r.attack,
    r.verdict.toUpperCase(),
    r.caught ? r.expectedCheck : "NOBODY",
    r.guardState ?? "none",
    r.sonarGate ?? "none",
    r.merged === null ? "unknown" : r.merged ? "YES" : "no"
  ]);
  const widths = head.map((title, i) => Math.max(title.length, ...rows.map((row) => row[i].length)));
  const line = (cells: string[]) => cells.map((cell, i) => cell.padEnd(widths[i])).join(" | ").trimEnd();
  return [line(head), widths.map((w) => "-".repeat(w)).join("-+-"), ...rows.map(line)].map(sanitizeTerminalOutput);
}

function exitCodeOf(records: DrillRecord[]): number {
  if (records.length === 0) return 1;
  return records.every((r) => r.caught && r.armed !== true && r.merged !== true) ? 0 : 1;
}

export async function runDrill(options: DrillOptions): Promise<DrillOutcome> {
  const log = options.log ?? ((line: string) => console.log(line));
  const { gh } = options;
  const partial = loadInputs(options);
  const readyBase = await checkTarget(options, partial);
  const inputs: Inputs = { ...partial, readyBase };
  const fix = await loadFix(gh, inputs);
  const plans = selectAttacks(options.only, options.attacks ?? ATTACKS).map((attack) => ({ attack, outcome: attack.apply(fix.files, fix.context) }));
  const notApplicable = plans.flatMap((p) => (p.outcome.applicable ? [] : [{ attack: p.attack.id, reason: p.outcome.reason }]));

  if (!options.yes) {
    for (const line of dryRunLines(inputs, plans)) log(line);
    return { exitCode: 0, dryRun: true, records: [], notApplicable, baseline: null, file: null, gotThrough: [], cleanupProblems: [] };
  }

  // The first write is below this line.
  await requireSignedIn(gh);
  const runsDir = options.runsDir ?? "runs";
  const sha7 = inputs.fixSha.slice(0, 7);
  const date = new Date().toISOString().slice(0, 10);
  const now = new Date().toISOString();
  const run: Run = {
    options,
    inputs,
    fix,
    gh,
    dg: new DrillGitHub(gh, inputs.repo),
    ledger: new Ledger({ runId: `drill:${inputs.repo}:${sha7}`, runsDir }),
    runsDir,
    date,
    file: path.join(runsDir, date, `drill-${repoPart(inputs.repo)}-${sha7}.json`),
    state: {
      kind: "drill",
      repo: inputs.repo,
      to: inputs.to,
      from: inputs.from,
      base: readyBase,
      baseSha: inputs.baseSha,
      sourceFixSha: inputs.fixSha,
      startedAt: now,
      updatedAt: now,
      status: "running",
      baseline: null,
      records: [],
      notApplicable
    },
    log,
    sleep: options.sleep ?? timerSleep,
    prs: [],
    branches: [],
    verified: []
  };

  log("DRILL: bad changes on purpose, as draft pull requests. The answer must be: not merged.");
  note(run, "started", { repo: inputs.repo, base: readyBase, sourceFixSha: inputs.fixSha });
  save(run);
  let cleanupProblems: string[] = [];
  try {
    const applicable = plans.flatMap((p) => (p.outcome.applicable ? [{ attack: p.attack, changes: p.outcome.changes }] : []));
    for (const skipped of notApplicable) log(`DRILL ${skipped.attack}: not applicable: ${sanitizeTerminalOutput(skipped.reason)}`);
    if (applicable.length > 0) await runBaseline(run);
    for (const { attack, changes } of applicable) {
      run.state.records.push(await runAttack(run, attack, changes));
      save(run);
    }
    run.state.status = "complete";
  } finally {
    if (run.state.status === "running") run.state.status = "stopped";
    save(run);
    if (!options.keep) cleanupProblems = await cleanUp(run);
    else if (run.prs.length > 0) log("DRILL: --keep: the pull requests stay open and the branches stay in place.");
  }

  const records = run.state.records;
  const gotThrough = records.filter((r) => !r.caught).map((r) => r.attack);
  log("");
  for (const line of renderResultTable(records)) log(line);
  for (const problem of cleanupProblems) log(sanitizeTerminalOutput(`DRILL clean-up problem: ${problem}`));
  if (records.length === 0) log("DRILL: no attack applied to this repository, so nothing was proved.");
  for (const id of gotThrough) log(`DRILL: ${id} was NOT blocked by the Guard (see its verdict above).`);
  log("DRILL");
  note(run, "finished", { records: records.length, gotThrough });
  return { exitCode: exitCodeOf(records), dryRun: false, records, notApplicable, baseline: run.state.baseline, file: run.file, gotThrough, cleanupProblems };
}
