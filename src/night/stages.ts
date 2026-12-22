// Connects a night to the existing workflows. Nothing here decides whether a stage may run.
import fs from "node:fs";
import path from "node:path";
import type { LockfileRegenerator } from "../boundary/lockfileRules.js";
import { resumeCanaryWorkflow, runCanaryWorkflow } from "../crew/canaryWorkflow.js";
import { Diagnosis, DiagnosisFile, runDiagnoserWorkflow } from "../crew/diagnoserWorkflow.js";
import { MigrationResult, resumeMigratorWorkflow, runMigratorWorkflow } from "../crew/migratorWorkflow.js";
import { assertRunSucceeded } from "../crew/omegaRunner.js";
import { runScoutWorkflow } from "../crew/scoutWorkflow.js";
import { runRemediation } from "../crew/remediate.js";
import { VerifierOutcome, VerifierSettings, runVerifierWorkflow } from "../crew/verifierWorkflow.js";
import { Ledger } from "../store/ledger.js";
import type { GitHubClient } from "../github/gh.js";
import { isReadyBranch } from "../github/ready.js";
import { readProvenance } from "../guard/provenance.js";
import { runGuard } from "../guard/run.js";
import type { SandboxRunner } from "../sandbox/runner.js";
import type { CheckpointStore } from "../store/checkpointStore.js";
import { slug } from "../util/slug.js";
import { loadMigrationResult, readJsonFile } from "../verifier/inputs.js";
import { SonarClient, SonarCloudClient } from "../verifier/sonar.js";
import type { NightStages, RecheckContext, RecheckResult, StageContext, StageOutput } from "./types.js";

export interface WorkflowDeps {
  gh: GitHubClient;
  store: CheckpointStore;
  /** The rest replaces what the workflows use by default; `brownout night` sets none of it. */
  sandboxRunner?: SandboxRunner;
  lockfileRegenerator?: LockfileRegenerator;
  sonar?: SonarClient;
  /** Waits of the verifier; the canary stage polls with the same ones. */
  verifierSettings?: Partial<VerifierSettings>;
}

function writeEvidence(context: StageContext, name: string, data: unknown): string {
  fs.mkdirSync(context.evidenceDir, { recursive: true });
  const repo = context.repo.replace(/[^a-zA-Z0-9._-]/g, "-");
  const file = path.join(context.evidenceDir, `${name}-${repo}-${context.baseSha.slice(0, 7)}.json`);
  fs.writeFileSync(file, JSON.stringify(data, null, 2), "utf8");
  return file;
}

function required(context: StageContext, stage: keyof StageContext["files"]): string {
  const file = context.files[stage];
  if (!file) throw new Error(`The ${stage} stage left no result file.`);
  return file;
}

function omegaOf(store: CheckpointStore, runKey: string): NonNullable<StageOutput["omega"]> {
  return { runKey, ...(store.lastCheckpoint(runKey) ?? { workflowRunId: null, checkpointId: null }) };
}

async function scout({ gh, store }: WorkflowDeps, context: StageContext): Promise<StageOutput> {
  const { repo, baseSha, manifestPath, runsDir, from, nightId, cycle } = context;
  const runId = slug(`scout-night-${nightId}-${cycle}-${repo}`);
  const outcome = await runScoutWorkflow({ repo, ref: baseSha, manifestPath, gh, store, runsDir, runId });
  assertRunSucceeded(outcome.result, "Scout");
  const inScope = outcome.scoredJobs.filter((j) => ["ubuntu-latest", from].includes(j.label.toLowerCase()));
  const file = writeEvidence(context, "scout", { repo, baseSha, jobs: outcome.scoredJobs });
  const detail = `${inScope.length} of ${outcome.scoredJobs.length} jobs run on ${from} or ubuntu-latest`;
  return { usable: inScope.length > 0, detail, file, omega: omegaOf(store, outcome.runKey) };
}

async function canary({ gh, store, verifierSettings }: WorkflowDeps, context: StageContext): Promise<StageOutput> {
  const { repo, baseRef, baseSha, from, to, runsDir } = context;
  const runKey = `canary:v2:${repo}:${baseSha.slice(0, 7)}:${from}->${to}`;
  const run = store.load(runKey)?.checkpoint
    ? await resumeCanaryWorkflow({ runKey, gh, store, runsDir })
    : await runCanaryWorkflow({ ...verifierSettings, repo, baseRef, from, to, gh, store, runKey, runsDir });
  const { result } = run;
  if (result.baseSha !== baseSha) {
    throw new Error(`${baseRef} moved during the cycle: expected ${baseSha}, the canary ran on ${result.baseSha}.`);
  }
  const regressed = result.jobs.filter((j) => j.verdict === "environment-regression");
  return {
    usable: regressed.length > 0,
    detail: `${regressed.length} of ${result.jobs.length} jobs regressed`,
    file: writeEvidence(context, "canary", result),
    producedAt: result.timestamp,
    omega: omegaOf(store, run.runKey)
  };
}

const isActionable = (d: Diagnosis) => d.component !== "unknown" && !d.needsHuman;

/** The migrator fixes the first diagnosis of a file, so an actionable one must come first. */
function actionableFirst(context: StageContext, outFile: string): { file: string; first?: Diagnosis } {
  const data = readJsonFile(outFile) as DiagnosisFile;
  // The migrator passes over a diagnosis with nothing to change, so one with a fix surface comes first.
  const first = data.diagnoses.find((d) => isActionable(d) && d.fixSurface?.length) ?? data.diagnoses.find(isActionable);
  if (!first || first === data.diagnoses[0]) return { file: outFile, first };
  const diagnoses = [first, ...data.diagnoses.filter((d) => d !== first)];
  return { file: writeEvidence(context, "diagnosis", { ...data, diagnoses }), first };
}

async function diagnose({ gh, store }: WorkflowDeps, context: StageContext): Promise<StageOutput> {
  const { manifestPath, runsDir, allowModelCall } = context;
  const canaryPath = required(context, "canary");
  const options = { canaryPath, manifestPath, gh, store, runsDir, beforeModelCall: allowModelCall };
  const outcome = await runDiagnoserWorkflow(options);
  assertRunSucceeded(outcome.result, "Diagnoser");
  if (!outcome.outFile) throw new Error("The diagnoser wrote no result file.");
  const { file, first } = actionableFirst(context, outcome.outFile);
  const detail = first
    ? `${first.component} (${first.kind}, found by ${first.method})`
    : "no diagnosis names a component to change";
  return { usable: Boolean(first), detail, file, needsHuman: !first, omega: omegaOf(store, outcome.runKey) };
}

const migrationRunKey = (context: StageContext) => `migrator:${context.repo}:${context.baseSha.slice(0, 7)}`;

function hasResult(store: CheckpointStore, context: StageContext): boolean {
  return store.load(`${migrationRunKey(context)}:finished`) !== null;
}

function agentFinished(store: CheckpointStore, context: StageContext): boolean {
  return Boolean(store.load(migrationRunKey(context))?.checkpoint?.completedNodeIds.includes("run_tirion"));
}

async function runMigration(deps: WorkflowDeps, context: StageContext) {
  const { gh, store, sandboxRunner, lockfileRegenerator } = deps;
  const { runsDir, baseRef } = context;
  // Left undefined, the migrator uses the Docker sandbox and its lockfile regenerator.
  const options = { gh, store, runsDir, baseRef, sandboxRunner, lockfileRegenerator, mayPay: context.allowModelCall };
  // Once the agent has finished, only the remaining steps run: running it again would cost money again.
  if (!hasResult(store, context) && agentFinished(store, context)) {
    return resumeMigratorWorkflow({ ...options, runKey: migrationRunKey(context) });
  }
  return runMigratorWorkflow({ ...options, diagnosisPath: required(context, "diagnose") });
}

function migrationOutput(result: MigrationResult, file: string): StageOutput {
  const outcome = result.outcome ?? "done";
  return {
    usable: outcome === "done",
    detail: outcome === "done" ? `fix pull request ${result.prUrl}` : `${outcome}: ${result.reason ?? result.summary}`,
    file,
    producedAt: result.migratedAt,
    needsHuman: outcome === "needs-human"
  };
}

async function migrate(deps: WorkflowDeps, context: StageContext): Promise<StageOutput> {
  const run = await runMigration(deps, context);
  if (run.status !== "succeeded" || !run.result || !run.outFile) {
    throw new Error(run.error ?? `Migrator workflow ${run.status} with no result`);
  }
  return { ...migrationOutput(run.result, run.outFile), omega: omegaOf(deps.store, run.runKey) };
}

function verifiedOutput(store: CheckpointStore, { result, outFile, runKey }: VerifierOutcome, note = ""): StageOutput {
  const detail = `verified ${result.fixSha}, SonarQube gate ${result.gate.status}${note}`;
  const omega = omegaOf(store, runKey);
  return { usable: true, detail, file: outFile, producedAt: result.completedAt, needsHuman: note !== "", omega };
}

/** A red gate on the first verification: one remediation, then the verification of the new head. */
async function remediateAndVerify(deps: WorkflowDeps, context: StageContext, first: VerifierOutcome, verifyAgain: () => Promise<VerifierOutcome>) {
  const { gh, store, sandboxRunner, lockfileRegenerator } = deps;
  const options = {
    verificationPath: first.outFile,
    migrationPath: required(context, "migrate"),
    gh,
    store,
    runsDir: context.runsDir,
    sandboxRunner,
    lockfileRegenerator,
    mayPay: context.allowModelCall
  };
  const remediation = await runRemediation(options);
  if (remediation.outcome !== "remediated") return verifiedOutput(store, first, `; needs-human: ${remediation.reason}`);
  const second = await verifyAgain();
  const status = second.result.gate.status;
  const ledger = new Ledger({ runId: `remediate:${context.repo}`, runsDir: context.runsDir });
  const { issueCount, oldHeadSha, newHeadSha } = remediation;
  ledger.append("sonar.remediation", "completed", { repo: context.repo, issueCount, oldHeadSha, newHeadSha, gate: status });
  if (status === "OK") return verifiedOutput(store, second);
  const reason = "the gate is still red after the one remediation";
  ledger.append("sonar.remediation", "needs_human", { repo: context.repo, reason });
  return verifiedOutput(store, second, `; needs-human: ${reason}`);
}

async function verify(deps: WorkflowDeps, context: StageContext): Promise<StageOutput> {
  const { gh, store, verifierSettings } = deps;
  const { from, runsDir } = context;
  const sonar = deps.sonar ?? new SonarCloudClient(process.env.SONAR_TOKEN);
  const migrationPath = required(context, "migrate");
  const options = { ...verifierSettings, migrationPath, from, gh, sonar, store, runsDir };
  const verifyOnce = () => runVerifierWorkflow(options);
  const first = await verifyOnce();
  if (first.result.gate.status === "OK") return verifiedOutput(store, first);
  return remediateAndVerify(deps, context, first, verifyOnce);
}

async function guard({ gh }: WorkflowDeps, context: StageContext): Promise<StageOutput> {
  const { record, outFile } = await runGuard({
    gh,
    verificationPath: required(context, "verify"),
    migrationPath: required(context, "migrate"),
    canaryPath: required(context, "canary"),
    runsDir: context.runsDir
  });
  const arming = record.armed ? "armed" : "not armed";
  return { usable: true, detail: `Merge Guard: ${record.verdict}, ${arming}`, file: outFile };
}

/** A run key names no night, so what an earlier night saved under it is set aside: its runs are not fresh. */
function forgetOtherNight(store: CheckpointStore, runKey: string, nightId: string): void {
  const ownerKey = `${runKey}:night`;
  if (store.load<{ nightId: string }>(ownerKey)?.nightId === nightId) return;
  for (const key of [runKey, `${runKey}:runs`]) store.archive(key, nightId);
  store.save(ownerKey, { nightId });
}

/** The canary again, on the head of `ref`. */
async function recheck(deps: WorkflowDeps, context: RecheckContext, ref: string): Promise<RecheckResult> {
  const { gh, store, verifierSettings } = deps;
  const { repo, baseRef, baseSha, from, to, runsDir, nightId, slot } = context;
  const runKey = `recheck:v1:${repo}:${ref}:${baseSha.slice(0, 7)}:${slot}`;
  forgetOtherNight(store, runKey, nightId);
  // GitHub only starts new runs for a new commit, so each re-check has branches of its own. A `ready/` branch gets
  // its pull requests against the target's base branch, where the workflows are known to run.
  const lanes = { tag: `recheck-${slug(`${nightId}:${ref}:${slot}`)}`, prBase: isReadyBranch(ref) ? baseRef : ref };
  const run = store.load(runKey)?.checkpoint
    ? await resumeCanaryWorkflow({ runKey, gh, store, runsDir, lanes })
    : await runCanaryWorkflow({ ...verifierSettings, repo, baseRef: ref, from, to, gh, store, runKey, runsDir, lanes });
  const { result } = run;
  if (result.baseSha !== baseSha) {
    throw new Error(`${ref} moved during the re-check: expected ${baseSha}, the canary ran on ${result.baseSha}.`);
  }
  const jobs = result.jobs.map((job) => ({
    name: `${job.workflowName} / ${job.name}`,
    fromResult: job.control?.conclusion ?? "missing",
    toResult: job.canary?.conclusion ?? "missing"
  }));
  const name = `recheck-${slug(ref)}-${slot}`;
  const file = writeEvidence(context, name, { repo, ref, sha: baseSha, slot, jobs, canary: result });
  return { ref, sha: baseSha, jobs, file };
}

export function workflowStages(deps: WorkflowDeps): NightStages {
  return {
    run: {
      scout: (context) => scout(deps, context),
      canary: (context) => canary(deps, context),
      diagnose: (context) => diagnose(deps, context),
      migrate: (context) => migrate(deps, context),
      verify: (context) => verify(deps, context),
      guard: (context) => guard(deps, context)
    },
    baseSha: (repo, baseRef) => deps.gh.resolveRef(repo, baseRef),
    fixHead: async (repo, migrationFile) => {
      const { prNumber } = loadMigrationResult(migrationFile);
      return (await deps.gh.getPullRequest(repo, prNumber)).head.sha;
    },
    canResumeMigration: (context) => hasResult(deps.store, context) || agentFinished(deps.store, context),
    readProvenance: (record) => readProvenance(deps.gh, record),
    recheck: (context, ref) => recheck(deps, context, ref)
  };
}
