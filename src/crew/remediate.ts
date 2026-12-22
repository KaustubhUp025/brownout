// `brownout remediate`: one paid run that acts on the SonarQube issues of a red gate. It starts on the head of the
// fix branch and adds one commit to it, so the same pull request updates. A saved state makes every part of it
// happen once, also after a crash.
import fs from "node:fs";
import path from "node:path";
import { checkBoundary, BoundaryResult } from "../boundary/index.js";
import { DockerLockfileRegenerator, LockfileRegenerator } from "../boundary/lockfileRules.js";
import { assertRepoAllowed } from "../config.js";
import type { GitHubClient } from "../github/gh.js";
import { AgentRuns } from "../migrator/agentRuns.js";
import { applyChangeSet } from "../migrator/applyChangeSet.js";
import { renderRemediationTask } from "../migrator/remediationTask.js";
import { SupervisorHooks, supervise } from "../migrator/supervise.js";
import { getTirionVersion, runTirionSubagent } from "../migrator/tirionRunner.js";
import { prepareWorkspace, resetFixBranch } from "../migrator/workspace.js";
import { RUN_LIMIT_SECS } from "../sandbox/agentWatch.js";
import { DockerSandboxRunner, SandboxRunner } from "../sandbox/runner.js";
import { cleanWorkCopy } from "../sandbox/workCopy.js";
import { FixRecipe, migrationRecipe } from "../recipes/recipes.js";
import type { CheckpointStore } from "../store/checkpointStore.js";
import { Ledger } from "../store/ledger.js";
import { runGit } from "../util/exec.js";
import { safeText } from "../util/redact.js";
import { SHA_PATTERN, loadMigrationResult, readFixPr, readJsonFile } from "../verifier/inputs.js";
import { cleanConditions, cleanIssues } from "../verifier/issues.js";
import type { VerificationResult } from "../verifier/types.js";
import { loadDiagnosisFile, setupSandboxRunner } from "./migratorWorkflow.js";

export interface RemediateOptions extends SupervisorHooks {
  verificationPath: string;
  migrationPath: string;
  gh: GitHubClient;
  store: CheckpointStore;
  runsDir?: string;
  sandboxRunner?: SandboxRunner;
  lockfileRegenerator?: LockfileRegenerator;
  allowTestRegistry?: boolean;
  maxAttempts?: number;
  tirionTimeoutSecs?: number;
  provider?: string;
  model?: string;
}

export interface RemediationOutcome {
  outcome: "remediated" | "needs-human" | "not-needed";
  repo: string;
  prNumber: number;
  issueCount: number;
  oldHeadSha: string;
  newHeadSha?: string;
  reason?: string;
}

interface RemediationState {
  stage: "agent-done" | "committed" | "pushed" | "needs-human";
  oldHeadSha: string;
  issueCount: number;
  boundary?: BoundaryResult;
  sessionId?: string;
  newHeadSha?: string;
  reason?: string;
}

export const remediationKey = (repo: string, prNumber: number, baseSha: string) =>
  `remediate:v1:${repo}:${prNumber}:${baseSha.slice(0, 7)}`;

const changedCount = ({ changeSet }: BoundaryResult) =>
  changeSet ? Object.keys(changeSet.added).length + Object.keys(changeSet.modified).length + changeSet.deleted.length : 0;

/** The agent run, supervised as in a migration. Throws when the supervisor gives up. */
async function superviseAgent(o: RemediateOptions, key: string, ledger: Ledger, ws: { snapshotDir: string; workDir: string }, task: string, diagnosis: { fixSurface: any }, recipe: FixRecipe, runner: SandboxRunner, regenerator?: LockfileRegenerator) {
  const taskPath = path.resolve(ws.workDir, "..", "task.md");
  fs.mkdirSync(path.dirname(taskPath), { recursive: true });
  const runs = AgentRuns.saved(o.store, key, o.maxAttempts);
  const { result, boundary } = await supervise({
    runs,
    ledger,
    writeTask: (correction) => fs.writeFileSync(taskPath, correction ? `${task}\n${correction}` : task, "utf8"),
    run: () =>
      runTirionSubagent({
        workDir: ws.workDir,
        taskFilePath: taskPath,
        runKey: key,
        snapshotDir: ws.snapshotDir,
        provider: o.provider,
        model: o.model,
        timeoutSecs: o.tirionTimeoutSecs ?? RUN_LIMIT_SECS,
        runs,
        ledger,
        runner
      }),
    cleanUp: () => cleanWorkCopy(ws.snapshotDir, ws.workDir, ledger),
    checkWork: () =>
      checkBoundary({
        snapshotDir: ws.snapshotDir,
        workDir: ws.workDir,
        fixSurface: diagnosis.fixSurface,
        recipe,
        allowTestRegistry: o.allowTestRegistry,
        lockfileRegenerator: regenerator
      }),
    needsPerson: (b) => b.violations.some((v) => v.startsWith("workflow.agent-edit-forbidden")),
    mayPay: o.mayPay,
    wait: o.wait,
    hintModel: o.hintModel
  });
  return { sessionId: result.sessionId, boundary };
}

/** Pushes the branch unless the remote has the commit already. */
async function pushBranch(gh: GitHubClient, repo: string, cleanDir: string, branch: string, sha: string): Promise<void> {
  if ((await gh.getRef(repo, branch))?.object.sha === sha) return;
  try {
    await runGit(["push", "--no-verify", "origin", branch], cleanDir.replace(/\\/g, "/"));
  } catch (err: any) {
    throw new Error(`remediate push failed: ${safeText(err?.stderr || err?.message || err, 500)}`);
  }
  const pushed = await gh.getRef(repo, branch);
  if (pushed?.object.sha !== sha) {
    throw new Error(`remediate push failed: remote branch is at ${pushed?.object.sha ?? "none"}, not ${sha}`);
  }
}

export async function runRemediation(o: RemediateOptions): Promise<RemediationOutcome> {
  const { gh, store, runsDir = "runs" } = o;
  const migration = loadMigrationResult(o.migrationPath);
  assertRepoAllowed(migration.repo);
  const verification = readJsonFile(o.verificationPath) as VerificationResult;
  if (typeof verification.fixSha !== "string" || !SHA_PATTERN.test(verification.fixSha)) {
    throw new Error(`Verification result has no 40-hex fixSha: ${o.verificationPath}`);
  }
  const { repo, prNumber } = migration;
  const issues = cleanIssues(verification.sonarIssues);
  const conditions = cleanConditions(verification.failedConditions);
  const oldHeadSha = verification.fixSha;
  const info = { repo, prNumber, issueCount: issues.length, oldHeadSha };
  const key = remediationKey(repo, prNumber, migration.baseSha);
  const ledger = new Ledger({ runId: key, runsDir });

  const stop = (reason: string, save = false): RemediationOutcome => {
    const text = safeText(reason, 500);
    if (save) store.save(key, { stage: "needs-human", oldHeadSha, issueCount: issues.length, reason: text });
    ledger.append("sonar.remediation", "needs_human", { ...info, reason: text });
    return { outcome: "needs-human", ...info, reason: text };
  };
  const done = (newHeadSha: string): RemediationOutcome => ({ outcome: "remediated", ...info, newHeadSha });

  // The recipe is the one the migration result names, never a guess; an unknown one stops before any payment.
  const named = migrationRecipe(migration);
  if (!named.recipe) return stop(`The migration result names a fix recipe Brownout does not know (${named.problem}).`);
  const recipe = named.recipe;

  if (verification.gate?.status === "OK") return { outcome: "not-needed", ...info };

  const saved = store.load<RemediationState>(key);
  if (saved?.stage === "needs-human") return stop(`This fix was already remediated once: ${saved.reason}`);
  if (saved?.stage === "pushed") {
    if (saved.oldHeadSha === oldHeadSha) return done(saved.newHeadSha!);
    return stop("This fix was already remediated once, and its gate is red again.");
  }

  if (!saved) {
    if (issues.length === 0 && conditions.length === 0) {
      return stop("The gate is red, but no SonarQube issue and no failed condition could be read.");
    }
    if (o.mayPay && !o.mayPay()) return stop("The budget does not allow an agent run.");
    if (!migration.diagnosisPath) return stop("The migration result names no diagnosis file, so no task can be made.");
  }

  const pr = await readFixPr(gh, migration);
  if (pr.head.sha !== oldHeadSha) {
    throw new Error(`Fix PR head moved from ${oldHeadSha} to ${pr.head.sha} since the verification.`);
  }

  const runner: SandboxRunner = o.sandboxRunner ?? new DockerSandboxRunner();
  const regenerator =
    o.lockfileRegenerator ?? (runner instanceof DockerSandboxRunner ? new DockerLockfileRegenerator(runner) : undefined);
  await setupSandboxRunner(runner, ledger);

  const ws = await prepareWorkspace({
    repo,
    baseSha: oldHeadSha,
    sha7: migration.sha7,
    component: migration.component,
    to: migration.to,
    runKey: key,
    ledger
  });
  const branch = migration.branchName || ws.branchName;
  let state = saved;

  if (!state) {
    const diagnosis = loadDiagnosisFile(migration.diagnosisPath!, ledger).diagnosis;
    const task = renderRemediationTask(diagnosis, issues, conditions);
    let agent: Awaited<ReturnType<typeof superviseAgent>>;
    try {
      agent = await superviseAgent(o, key, ledger, ws, task, diagnosis, recipe, runner, regenerator);
    } catch (err: unknown) {
      return stop(`The remediation run failed: ${err instanceof Error ? err.message : String(err)}`, true);
    }
    if (!agent.boundary.ok) {
      return stop(`The remediation run failed the boundary check: ${agent.boundary.violations.join("; ")}`, true);
    }
    if (changedCount(agent.boundary) === 0) return stop("The remediation run changed nothing.", true);
    state = { stage: "agent-done", oldHeadSha, issueCount: issues.length, boundary: agent.boundary, sessionId: agent.sessionId };
    store.save(key, state);
  }

  if (state.stage === "agent-done") {
    const boundary = state.boundary!;
    await resetFixBranch(ws.cleanDir, branch, oldHeadSha);
    const applied = await applyChangeSet({
      cleanDir: ws.cleanDir,
      changeSet: boundary.changeSet ?? { added: {}, modified: {}, deleted: [] },
      regeneratedLockfile: boundary.regeneratedLockfile || undefined,
      baseSha: oldHeadSha,
      sha7: migration.sha7,
      component: migration.component,
      to: migration.to,
      runKey: key,
      tirionVersion: await getTirionVersion(),
      tirionSessionId: state.sessionId ?? "unknown",
      tier: boundary.tier ?? "auto",
      tierReasons: boundary.tierReasons ?? [],
      subject: `[brownout] remediate SonarQube issues for ${migration.component} @ ${migration.sha7}`,
      ledger
    });
    if (applied.outcome !== "done") return stop("The remediation run changed nothing.", true);
    state = { ...state, stage: "committed", newHeadSha: applied.headSha };
    store.save(key, state);
  } else {
    // Back from a crash after the commit: put the branch on that commit again.
    await resetFixBranch(ws.cleanDir, branch, state.newHeadSha!);
  }

  await pushBranch(gh, repo, ws.cleanDir, branch, state.newHeadSha!);
  store.save(key, { ...state, stage: "pushed" });
  ledger.append("sonar.remediation", "pushed", { ...info, newHeadSha: state.newHeadSha });
  return done(state.newHeadSha!);
}
