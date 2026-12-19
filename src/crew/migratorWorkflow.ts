import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  AgentWorkflowRunner,
  JsonObject,
  OmegaRuntime,
  ToolRegistry,
  defineWorkflow,
  inputStep,
  outputStep,
  tool,
  toolStep
} from "@future-agi/omega-core";
import { assertRepoAllowed } from "../config.js";
import { Diagnosis } from "./diagnoserWorkflow.js";
import { GitHubClient, GhCliClient } from "../github/gh.js";
import { checkBoundary, BoundaryResult, ChangeSet } from "../boundary/index.js";
import { renderTask } from "../migrator/taskTemplate.js";
import { runTirionSubagent, TirionRunResult, getTirionVersion } from "../migrator/tirionRunner.js";
import { prepareWorkspace, archiveWorkspace } from "../migrator/workspace.js";
import { applyChangeSet, ApplyChangeSetResult } from "../migrator/applyChangeSet.js";
import { cleanWorkCopy } from "../sandbox/workCopy.js";
import { isDockerAvailable, SandboxRunner, DockerSandboxRunner } from "../sandbox/runner.js";
import { LockfileRegenerator, DockerLockfileRegenerator } from "../boundary/lockfileRules.js";
import { ensureSandboxInfra } from "../sandbox/infra.js";
import { CheckpointStore, OmegaEvent, omegaCheckpointSaver } from "../store/checkpointStore.js";
import { Ledger } from "../store/ledger.js";
import { createWorkflowRunner } from "./omegaRunner.js";
import { resolveInside } from "../util/safePath.js";
import { sanitizeTerminalOutput } from "../util/sanitize.js";

const execFileAsync = promisify(execFile);

function safeResolvePath(filepath: string): string {
  try {
    return resolveInside(process.cwd(), filepath);
  } catch {
    return resolveInside(os.tmpdir(), filepath);
  }
}

export interface LoadedDiagnosis {
  repo: string;
  baseSha: string;
  sha7: string;
  from: string;
  to: string;
  canaryResultPath?: string;
  diagnoses: Diagnosis[];
  diagnosis: Diagnosis;
}

/** Why this entry is not enough evidence to pay for a Tirion run, or undefined when it is. */
function unusableReason(diagnosis?: Diagnosis): string | undefined {
  if (!diagnosis?.component || diagnosis.component === "unknown") return "the component is unknown";
  if (diagnosis.needsHuman) return "it is marked as needing a human";
  if (!Array.isArray(diagnosis.fixSurface) || diagnosis.fixSurface.length === 0) return "the fix surface is empty";
  return undefined;
}

export function loadDiagnosisFile(diagPath: string, ledger?: Ledger): LoadedDiagnosis {
  const absPath = safeResolvePath(diagPath);
  const rawContent = fs.readFileSync(absPath, "utf8");
  const parsed = JSON.parse(rawContent);

  let diagnoses: Diagnosis[] = [];
  let repo = "";
  let baseSha = "";
  let sha7 = "";
  let from = "";
  let to = "";
  let canaryResultPath: string | undefined;

  if (Array.isArray(parsed)) {
    diagnoses = parsed as Diagnosis[];
  } else if (parsed && typeof parsed === "object") {
    if (Array.isArray(parsed.diagnoses)) {
      diagnoses = parsed.diagnoses as Diagnosis[];
    } else if (parsed.workflow && parsed.job) {
      diagnoses = [parsed as Diagnosis];
    }
    repo = typeof parsed.repo === "string" ? parsed.repo : "";
    baseSha = typeof parsed.baseSha === "string" ? parsed.baseSha : "";
    sha7 = typeof parsed.sha7 === "string" ? parsed.sha7 : "";
    from = typeof parsed.from === "string" ? parsed.from : "";
    to = typeof parsed.to === "string" ? parsed.to : "";
    canaryResultPath = typeof parsed.canaryResultPath === "string" ? parsed.canaryResultPath : undefined;
  }

  if (diagnoses.length === 0) {
    throw new Error(`Diagnosis file '${diagPath}' contains no diagnoses.`);
  }

  const isValid40Sha = (s: string) => typeof s === "string" && /^[0-9a-f]{40}$/.test(s);

  if (!isValid40Sha(baseSha)) {
    let canaryObj: Record<string, unknown> | null = null;
    if (canaryResultPath) {
      try {
        const canAbs = safeResolvePath(canaryResultPath);
        if (fs.existsSync(canAbs)) {
          canaryObj = JSON.parse(fs.readFileSync(canAbs, "utf8"));
        }
      } catch (err: unknown) {
        ledger?.append("diagnosis.canary_read_error", "failed", { error: String(err), canaryResultPath });
      }
    }

    if (!canaryObj) {
      const baseName = path.basename(absPath);
      const shaMatch = /-([0-9a-f]{7})\.(llm\.)?json$/i.exec(baseName);
      const targetSha7 = sha7 || (shaMatch ? shaMatch[1] : "");

      const dir = path.dirname(absPath);
      if (fs.existsSync(dir)) {
        const files = fs.readdirSync(dir);
        const matchFile = files.find(
          (f) => f.startsWith("canary-") && f.endsWith(".json") && (targetSha7 ? f.includes(targetSha7) : true)
        );
        if (matchFile) {
          try {
            canaryObj = JSON.parse(fs.readFileSync(path.join(dir, matchFile), "utf8"));
          } catch (err: unknown) {
            ledger?.append("diagnosis.canary_read_error", "failed", { error: String(err), matchFile });
          }
        }
      }
    }

    if (canaryObj) {
      if (!repo && typeof canaryObj.repo === "string") repo = canaryObj.repo;
      if (!baseSha && typeof canaryObj.baseSha === "string") baseSha = canaryObj.baseSha;
      if (!sha7 && typeof canaryObj.sha7 === "string") sha7 = canaryObj.sha7;
      if (!from && typeof canaryObj.from === "string") from = canaryObj.from;
      if (!to && typeof canaryObj.to === "string") to = canaryObj.to;
    }
  }

  if (!isValid40Sha(baseSha)) {
    throw new Error(`Could not find valid 40-hex baseSha for diagnosis file '${diagPath}'.`);
  }

  if (!sha7) sha7 = baseSha.slice(0, 7);
  if (!from) from = "ubuntu-24.04";
  if (!to) to = "ubuntu-26.04";

  return {
    repo,
    baseSha,
    sha7,
    from,
    to,
    canaryResultPath,
    diagnoses,
    // The first usable entry; runMigratorWorkflow stops when there is none.
    diagnosis: diagnoses.find((d) => !unusableReason(d)) ?? diagnoses[0]
  };
}

export interface MigrationResult {
  repo: string;
  baseSha: string;
  sha7: string;
  branchName: string;
  prUrl: string;
  prNumber: number;
  component: string;
  to: string;
  tier: "auto" | "human-review";
  tierReasons: string[];
  tirionSessionId?: string;
  tirionCostUsdMicros?: number;
  changedFiles: string[];
  summary: string;
  migratedAt: string;
  outcome?: "done" | "no-change" | "needs-human";
  proposedDiff?: string;
  /** Why the run needs a human, or why Tirion found no forward fix. */
  reason?: string;
  violations?: string[];
  tirionSummary?: string;
  tirionReason?: string;
}

export async function setupSandboxRunner(sandboxRunner: SandboxRunner, ledger: Ledger): Promise<void> {
  if (sandboxRunner instanceof DockerSandboxRunner) {
    const dockerOk = await isDockerAvailable();
    if (!dockerOk) {
      ledger.append("sandbox.unavailable", "failed", { reason: "Docker is unavailable" });
      throw new Error("sandbox.unavailable: Docker is required to run brownout migrate, but Docker daemon is unavailable.");
    }
    await ensureSandboxInfra();
  }
}

export interface RunMigratorWorkflowOptions {
  diagnosisPath: string;
  tirionTimeoutSecs?: number;
  maxAttempts?: number;
  provider?: string;
  model?: string;
  gh?: GitHubClient;
  store: CheckpointStore;
  runKey?: string;
  runsDir?: string;
  onToolStart?: (toolName: string) => void | Promise<void>;
  sandboxRunner?: SandboxRunner;
  lockfileRegenerator?: LockfileRegenerator;
  allowTestRegistry?: boolean;
  /** Move the saved state for this run key aside and start again. */
  fresh?: boolean;
  /** Branch the fix pull request is opened against. */
  baseRef?: string;
}

export interface CreateMigratorToolsOptions {
  gh: GitHubClient;
  ledger: Ledger;
  store: CheckpointStore;
  tirionTimeoutSecs?: number;
  maxAttempts?: number;
  provider?: string;
  model?: string;
  onToolStart?: (toolName: string) => void | Promise<void>;
  sandboxRunner?: SandboxRunner;
  lockfileRegenerator?: LockfileRegenerator;
  allowTestRegistry?: boolean;
  baseRef?: string;
}

export function createSanitizedDiff(changeSet?: ChangeSet): string {
  if (!changeSet) return "";
  const lines: string[] = [];
  for (const [file, content] of Object.entries(changeSet.added || {})) {
    lines.push(`--- /dev/null\n+++ b/${file}`);
    for (const l of String(content).split(/\r?\n/)) {
      lines.push(`+${l}`);
    }
  }
  for (const [file, content] of Object.entries(changeSet.modified || {})) {
    lines.push(`--- a/${file}\n+++ b/${file}`);
    for (const l of String(content).split(/\r?\n/)) {
      lines.push(`+${l}`);
    }
  }
  for (const file of changeSet.deleted || []) {
    lines.push(`--- a/${file}\n+++ /dev/null`);
  }
  return sanitizeTerminalOutput(lines.join("\n"));
}

function listChangedFiles(changeSet?: ChangeSet): string[] {
  return [
    ...Object.keys(changeSet?.modified ?? {}),
    ...Object.keys(changeSet?.added ?? {}),
    ...(changeSet?.deleted ?? [])
  ];
}

/** Returns why a human is needed, or undefined when the migration can continue normally. */
function needsHumanReason(diagnosis?: Diagnosis, boundaryRes?: BoundaryResult): string | undefined {
  const reasons: string[] = [];

  const workflowEdits = listChangedFiles(boundaryRes?.changeSet).filter(
    (f) => f.startsWith(".github/") || f.includes("/.github/")
  );
  if (workflowEdits.length > 0) {
    reasons.push(`The agent changed files under .github/, which is forbidden: ${workflowEdits.join(", ")}.`);
  }

  const fixSurface = diagnosis?.fixSurface ?? [];
  if (fixSurface.length > 0 && !fixSurface.some((f) => f.kind === "dependency")) {
    const items = fixSurface.map((f) => `${f.path}:${f.line} (${f.kind})`).join(", ");
    reasons.push(`Only a workflow change could fix this: the fix surface has no dependency item, only ${items}.`);
  }

  if (reasons.length === 0) return undefined;
  return sanitizeTerminalOutput(`${reasons.join(" ")} Nothing was committed or pushed.`);
}

function migrationResultPath(runsDir: string, repo: string, sha7: string): string {
  const dateStr = new Date().toISOString().slice(0, 10);
  const sanitizedRepo = repo.replace(/[^a-zA-Z0-9._-]/g, "-");
  const outDir = path.join(runsDir, dateStr);
  fs.mkdirSync(outDir, { recursive: true });
  return path.join(outDir, `migration-${sanitizedRepo}-${sha7}.json`);
}

/**
 * Ends a run that has no usable diagnosis, before any workspace, sandbox or model call.
 * The result is not saved as finished, so a corrected diagnosis file is read again.
 */
function stopWithoutEvidence(data: LoadedDiagnosis, runsDir: string, ledger: Ledger) {
  const entries = data.diagnoses
    .map((d) => `${d?.workflow ?? "?"} / ${d?.job ?? "?"}: ${unusableReason(d)}`)
    .join("; ");
  const reason = sanitizeTerminalOutput(
    `No usable diagnosis (${entries}). No workspace was prepared and Tirion was not started.`
  );
  ledger.append("migrator.needs_human", "needs_human", { reason });

  const result: MigrationResult = {
    repo: data.repo,
    baseSha: data.baseSha,
    sha7: data.sha7,
    branchName: "",
    prUrl: "",
    prNumber: 0,
    component: sanitizeTerminalOutput(data.diagnosis?.component || "unknown"),
    to: data.to,
    tier: "human-review",
    tierReasons: [reason],
    tirionCostUsdMicros: 0,
    changedFiles: [],
    summary: reason,
    migratedAt: new Date().toISOString(),
    outcome: "needs-human",
    reason
  };
  const outFile = migrationResultPath(runsDir, data.repo, data.sha7);
  fs.writeFileSync(outFile, JSON.stringify(result, null, 2), "utf8");
  ledger.append("write_result", "completed", { outFile });
  ledger.append("workflow", "completed", { status: "succeeded" });
  return { result, outFile };
}

function finishedKey(runKey: string): string {
  return `${runKey}:finished`;
}

export function createMigratorTools({
  gh,
  ledger,
  store,
  tirionTimeoutSecs = 1800,
  maxAttempts = 2,
  provider,
  model,
  onToolStart,
  sandboxRunner,
  lockfileRegenerator,
  allowTestRegistry = false,
  baseRef = "main"
}: CreateMigratorToolsOptions) {
  const loadDiagnosis = tool({
    name: "migrator_load_diagnosis",
    description: "Load diagnosis JSON and validate target repository",
    inputSchema: { diagnosisPath: "string" },
    execute: async (input: Record<string, unknown>) => {
      try {
        const rawDiagPath = String(input.diagnosisPath);
        ledger.append("load_diagnosis", "started", { diagnosisPath: rawDiagPath });
        if (onToolStart) await onToolStart("migrator_load_diagnosis");

        const diagPath = safeResolvePath(rawDiagPath);
        const diagData = loadDiagnosisFile(diagPath);
        const { diagnosis, repo, baseSha, sha7, to } = diagData;

        if (!repo.startsWith("file://") && !path.isAbsolute(repo) && !repo.endsWith(".git")) {
          assertRepoAllowed(repo, ledger);
        }

        const component = diagnosis.component || "playwright";

        ledger.append("load_diagnosis", "completed", {
          repo,
          baseSha,
          sha7,
          component,
          to
        });

        return {
          diagnosis,
          repo,
          baseSha,
          sha7,
          component,
          to
        } as unknown as JsonObject;
      } catch (err) {
        console.error("migrator_load_diagnosis failed:", err instanceof Error ? sanitizeTerminalOutput(err.message) : sanitizeTerminalOutput(String(err)));
        throw err;
      }
    }
  });

  const prepareWorkspaceStep = tool({
    name: "migrator_prepare_workspace",
    description: "Clone repository, checkout clean clone, export snapshot and work copy",
    inputSchema: {
      repo: "string",
      baseSha: "string",
      sha7: "string",
      component: "string",
      to: "string",
      runKey: "string"
    },
    execute: async (input: Record<string, unknown>) => {
      try {
        const repo = String(input.repo);
        const baseSha = String(input.baseSha);
        const sha7 = String(input.sha7);
        const component = String(input.component);
        const to = String(input.to);
        const runKey = String(input.runKey);

        ledger.append("prepare_workspace", "started", { repo, baseSha, component });
        if (onToolStart) await onToolStart("migrator_prepare_workspace");

        const res = await prepareWorkspace({
          repo,
          baseSha,
          sha7,
          component,
          to,
          runKey,
          ledger
        });

        ledger.append("prepare_workspace", "completed", res);
        return res as unknown as JsonObject;
      } catch (err) {
        console.error("migrator_prepare_workspace failed:", err instanceof Error ? sanitizeTerminalOutput(err.message) : sanitizeTerminalOutput(String(err)));
        throw err;
      }
    }
  });

  const renderTaskStep = tool({
    name: "migrator_render_task",
    description: "Render task.md for Tirion subagent from diagnosis",
    inputSchema: { diagnosis: "object", workDir: "string" },
    execute: async (input: Record<string, unknown>) => {
      const diagnosis = input.diagnosis as Diagnosis;
      const workDir = String(input.workDir);

      ledger.append("render_task", "started", { workDir });
      if (onToolStart) await onToolStart("migrator_render_task");

      const taskContent = renderTask(diagnosis);
      const taskPath = path.resolve(workDir, "..", "task.md");
      fs.mkdirSync(path.dirname(taskPath), { recursive: true });
      fs.writeFileSync(taskPath, taskContent, "utf8");

      ledger.append("render_task", "completed", { taskPath });
      return { taskPath, taskContent } as unknown as JsonObject;
    }
  });

  const runTirionStep = tool({
    name: "migrator_run_tirion",
    description: "Run Tirion headless subagent in disposable sandbox to generate fix",
    inputSchema: {
      snapshotDir: "string",
      workDir: "string",
      taskContent: "string",
      runKey: "string",
      diagnosis: "object",
      baseSha: "string"
    },
    execute: async (input: Record<string, unknown>) => {
      try {
        const snapshotDir = String(input.snapshotDir);
        const workDir = String(input.workDir);
        const taskContent = String(input.taskContent);
        const runKey = String(input.runKey);
        const diagnosis = input.diagnosis as Diagnosis;

        ledger.append("run_tirion", "started", { workDir, runKey });
        if (onToolStart) await onToolStart("migrator_run_tirion");

        const savedState = store.load<Record<string, any>>(runKey);
        if (savedState?.boundaryResult) {
          ledger.append("resume.reused", "boundary_reused", { runKey });
          return {
            tirionResult: savedState.tirionResult ?? {
              status: "succeeded",
              exitCode: 0,
              stdout: "",
              stderr: "",
              attempts: 1
            },
            boundaryResult: savedState.boundaryResult,
            reused: true
          } as unknown as JsonObject;
        }

        let currentTaskContent = taskContent;
        const taskPath = path.resolve(workDir, "..", "task.md");
        fs.mkdirSync(path.dirname(taskPath), { recursive: true });
        fs.writeFileSync(taskPath, currentTaskContent, "utf8");

        let tirionRes = await runTirionSubagent({
          workDir,
          taskFilePath: taskPath,
          runKey,
          snapshotDir,
          provider,
          model,
          timeoutSecs: tirionTimeoutSecs,
          maxAttempts,
          ledger,
          runner: sandboxRunner
        });

        const assertTirionSuccess = (res: TirionRunResult) => {
          if (res.exitCode !== 0) {
            const sanitizedStderr = sanitizeTerminalOutput(res.stderr).slice(0, 500);
            ledger.append("run_tirion", "failed", {
              exitCode: res.exitCode,
              classification: res.exitClassification,
              stderr: sanitizedStderr
            });
            throw new Error(`Tirion subagent failed with exit code ${res.exitCode}: ${sanitizedStderr}`);
          }
        };

        assertTirionSuccess(tirionRes);

        let boundaryRes = await checkBoundary({
          snapshotDir,
          workDir,
          fixSurface: diagnosis.fixSurface,
          allowTestRegistry,
          lockfileRegenerator
        });

        let attemptCount = 1;
        while (!boundaryRes.ok && attemptCount <= maxAttempts) {
          ledger.append("migrator.retry_boundary_violations", "attempt_failed", {
            attempt: attemptCount,
            violations: boundaryRes.violations
          });

          cleanWorkCopy(snapshotDir, workDir, ledger);

          currentTaskContent = renderTask(diagnosis, boundaryRes.violations);
          fs.writeFileSync(taskPath, currentTaskContent, "utf8");

          tirionRes = await runTirionSubagent({
            workDir,
            taskFilePath: taskPath,
            runKey,
            snapshotDir,
            provider,
            model,
            timeoutSecs: tirionTimeoutSecs,
            maxAttempts: 1,
            ledger,
            runner: sandboxRunner
          });

          assertTirionSuccess(tirionRes);

          boundaryRes = await checkBoundary({
            snapshotDir,
            workDir,
            fixSurface: diagnosis.fixSurface,
            allowTestRegistry,
            lockfileRegenerator
          });

          attemptCount++;
        }

        const humanReason = needsHumanReason(diagnosis, boundaryRes);
        if (!boundaryRes.ok && !humanReason) {
          ledger.append("migrator.rejected", "boundary_failed", { violations: boundaryRes.violations });
          throw new Error(`Migrator boundary check rejected diff after retries: ${boundaryRes.violations.join("; ")}`);
        }

        const changedFiles = listChangedFiles(boundaryRes.changeSet).map(sanitizeTerminalOutput);
        const violations = boundaryRes.violations.map(sanitizeTerminalOutput);
        if (humanReason) {
          ledger.append("migrator.needs_human", "needs_human", { reason: humanReason, violations });
        }

        ledger.append("run_tirion", "completed", {
          sessionId: tirionRes.sessionId,
          exitCode: tirionRes.exitCode,
          costMicros: tirionRes.costMicros,
          tier: boundaryRes.tier,
          tierReasons: boundaryRes.tierReasons,
          outcome: humanReason ? "needs-human" : changedFiles.length > 0 ? "done" : "no-change",
          changedFiles,
          violations,
          finalText: sanitizeTerminalOutput(tirionRes.finalText ?? "").slice(0, 1000)
        });

        return {
          tirionResult: tirionRes,
          boundaryResult: boundaryRes,
          ...(humanReason
            ? { outcome: "needs-human", proposedDiff: createSanitizedDiff(boundaryRes.changeSet) }
            : {}),
          reused: false
        } as unknown as JsonObject;
      } catch (err) {
        console.error("migrator_run_tirion failed:", err instanceof Error ? sanitizeTerminalOutput(err.message) : sanitizeTerminalOutput(String(err)));
        throw err;
      }
    }
  });

  const boundaryStep = tool({
    name: "migrator_check_boundary",
    description: "Perform deterministic boundary check on sandbox work copy against snapshot",
    inputSchema: { snapshotDir: "string", workDir: "string", diagnosis: "object" },
    execute: async (input: Record<string, unknown>) => {
      const snapshotDir = String(input.snapshotDir);
      const workDir = String(input.workDir);
      const diagnosis = input.diagnosis as Diagnosis;

      ledger.append("check_boundary", "started", { snapshotDir, workDir });
      if (onToolStart) await onToolStart("migrator_check_boundary");

      const res = await checkBoundary({
        snapshotDir,
        workDir,
        fixSurface: diagnosis.fixSurface,
        allowTestRegistry,
        lockfileRegenerator
      });

      ledger.append("check_boundary", "completed", { ok: res.ok, violations: res.violations, tier: res.tier });
      if (!res.ok) {
        if (needsHumanReason(diagnosis, res)) {
          return { ...res, outcome: "needs-human" } as unknown as JsonObject;
        }
        throw new Error(`Migrator boundary check failed: ${res.violations.join("; ")}`);
      }

      return res as unknown as JsonObject;
    }
  });

  const savePatchStep = tool({
    name: "migrator_save_patch",
    description: "Apply approved change set onto clean clone and commit locally",
    inputSchema: {
      cleanDir: "string",
      baseSha: "string",
      sha7: "string",
      component: "string",
      to: "string",
      runKey: "string",
      tirionResult: "object",
      boundaryResult: "object",
      diagnosis: "object"
    },
    execute: async (input: Record<string, unknown>) => {
      const cleanDir = String(input.cleanDir);
      const baseSha = String(input.baseSha);
      const sha7 = String(input.sha7);
      const component = String(input.component);
      const to = String(input.to);
      const runKey = String(input.runKey);
      const tirionResult = (input.tirionResult ?? {}) as TirionRunResult;
      const boundaryResult = (input.boundaryResult ?? {}) as BoundaryResult;

      ledger.append("save_patch", "started", { cleanDir, runKey });
      if (onToolStart) await onToolStart("migrator_save_patch");

      const existing = store.load<Record<string, any>>(runKey);
      if (existing?.headSha || existing?.outcome === "no-change" || existing?.outcome === "needs-human") {
        ledger.append("resume.reused", "patch_reused", { runKey });
        return {
          outcome: existing.outcome ?? "done",
          headSha: existing.headSha ?? "",
          tier: existing.tier ?? "auto",
          tierReasons: existing.tierReasons ?? [],
          proposedDiff: existing.proposedDiff ?? "",
          reused: true
        } as unknown as JsonObject;
      }

      const diagnosis = input.diagnosis as Diagnosis;
      const proposedOutcome = String(input.outcome ?? "");

      if (proposedOutcome === "needs-human" || needsHumanReason(diagnosis, boundaryResult)) {
        const proposedDiff = createSanitizedDiff(boundaryResult.changeSet);
        store.save(runKey, {
          runKey,
          outcome: "needs-human",
          headSha: baseSha,
          tier: boundaryResult.tier ?? "auto",
          tierReasons: boundaryResult.tierReasons ?? [],
          tirionResult,
          boundaryResult,
          proposedDiff
        });
        ledger.append("save_patch", "completed", { headSha: baseSha, outcome: "needs-human", tier: boundaryResult.tier });
        return {
          outcome: "needs-human",
          headSha: baseSha,
          tier: boundaryResult.tier ?? "auto",
          tierReasons: boundaryResult.tierReasons ?? [],
          proposedDiff,
          reused: false
        } as unknown as JsonObject;
      }

      const version = await getTirionVersion();
      const applyRes = await applyChangeSet({
        cleanDir,
        changeSet: boundaryResult.changeSet ?? { added: {}, modified: {}, deleted: [] },
        // If the agent changed nothing, a regenerated lockfile alone must not become a commit.
        regeneratedLockfile: listChangedFiles(boundaryResult.changeSet).length > 0 ? boundaryResult.regeneratedLockfile : undefined,
        baseSha,
        sha7,
        component,
        to,
        runKey,
        tirionVersion: version,
        tirionSessionId: tirionResult.sessionId ?? "unknown",
        tier: boundaryResult.tier ?? "auto",
        tierReasons: boundaryResult.tierReasons ?? [],
        ledger
      });

      store.save(runKey, {
        runKey,
        outcome: applyRes.outcome,
        headSha: applyRes.headSha,
        tier: boundaryResult.tier ?? "auto",
        tierReasons: boundaryResult.tierReasons ?? [],
        tirionResult,
        boundaryResult
      });

      ledger.append("save_patch", "completed", { headSha: applyRes.headSha, outcome: applyRes.outcome, tier: boundaryResult.tier });

      return {
        outcome: applyRes.outcome,
        headSha: applyRes.headSha,
        tier: boundaryResult.tier ?? "auto",
        tierReasons: boundaryResult.tierReasons ?? [],
        reused: false
      } as unknown as JsonObject;
    }
  });

  const pushBranchStep = tool({
    name: "migrator_push_branch",
    description: "Push local fix branch from clean clone to remote fork",
    inputSchema: { repo: "string", cleanDir: "string", branchName: "string", runKey: "string", outcome: "string" },
    execute: async (input: Record<string, unknown>) => {
      const repo = String(input.repo);
      const cleanDir = String(input.cleanDir);
      const branchName = String(input.branchName);
      const outcome = String(input.outcome ?? "done");
      const cleanDirGit = cleanDir.replace(/\\/g, "/");

      ledger.append("push_branch", "started", { repo, branchName });
      if (onToolStart) await onToolStart("migrator_push_branch");

      if (outcome === "no-change" || outcome === "needs-human") {
        ledger.append("push_branch", "skipped", { reason: outcome });
        return { pushedSha: "", skipped: true, outcome } as unknown as JsonObject;
      }

      if (!repo.startsWith("file://") && !path.isAbsolute(repo) && !repo.endsWith(".git")) {
        assertRepoAllowed(repo, ledger);
      }

      let localHead = "";
      try {
        const { stdout: headShaOut } = await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: cleanDirGit, env: process.env });
        localHead = headShaOut.trim();
      } catch (err: unknown) {
        const sanitizedErr = sanitizeTerminalOutput(String(err));
        ledger.append("push_branch", "failed", { error: sanitizedErr, reason: "git rev-parse HEAD failed after commit" });
        throw new Error(`push_branch failed: git rev-parse HEAD failed after commit: ${sanitizedErr}`);
      }

      const remoteRef = await gh.getRef(repo, branchName);
      if (remoteRef && remoteRef.object.sha === localHead) {
        ledger.append("resume.reused", "branch_reused", { branchName, sha: remoteRef.object.sha });
        return { pushedSha: remoteRef.object.sha, reused: true } as unknown as JsonObject;
      }

      try {
        await execFileAsync("git", ["push", "--no-verify", "-u", "origin", branchName], { cwd: cleanDirGit });
      } catch (err: any) {
        const sanitizedStderr = sanitizeTerminalOutput(err?.stderr || err?.stdout || err?.message || String(err)).slice(0, 500);
        ledger.append("push_branch", "failed", { stderr: sanitizedStderr });
        throw new Error(`push_branch failed: ${sanitizedStderr}`);
      }

      const pushedRef = await gh.getRef(repo, branchName);
      if (!pushedRef || pushedRef.object.sha !== localHead) {
        const errorMsg = `Remote branch ref SHA (${pushedRef?.object?.sha ?? "none"}) does not match local HEAD (${localHead})`;
        ledger.append("push_branch", "failed", { error: errorMsg });
        throw new Error(`push_branch failed: ${errorMsg}`);
      }

      ledger.append("push_branch", "completed", { branchName, pushedSha: localHead });
      return { pushedSha: localHead, reused: false } as unknown as JsonObject;
    }
  });

  const openPrStep = tool({
    name: "migrator_open_pr",
    description: "Open draft pull request for forward fix branch",
    inputSchema: {
      repo: "string",
      branchName: "string",
      component: "string",
      to: "string",
      sha7: "string",
      diagnosis: "object",
      tirionResult: "object",
      boundaryResult: "object",
      outcome: "string"
    },
    execute: async (input: Record<string, unknown>) => {
      const repo = String(input.repo);
      const branchName = String(input.branchName);
      const component = String(input.component);
      const to = String(input.to);
      const sha7 = String(input.sha7);
      const diagnosis = input.diagnosis as Diagnosis;
      const tirionResult = (input.tirionResult ?? {}) as TirionRunResult;
      const boundaryResult = (input.boundaryResult ?? {}) as BoundaryResult;
      const outcome = String(input.outcome ?? "done");

      ledger.append("open_pr", "started", { repo, branchName });
      if (onToolStart) await onToolStart("migrator_open_pr");

      if (outcome === "no-change" || outcome === "needs-human") {
        ledger.append("open_pr", "skipped", { reason: outcome });
        return { prUrl: "", prNumber: 0, skipped: true, outcome } as unknown as JsonObject;
      }

      if (!repo.startsWith("file://") && !path.isAbsolute(repo) && !repo.endsWith(".git")) {
        assertRepoAllowed(repo, ledger);
      }

      const existingPr = await gh.findOpenPr(repo, branchName);
      if (existingPr) {
        ledger.append("resume.reused", "pr_reused", {
          prNumber: existingPr.number,
          prUrl: existingPr.html_url
        });
        return {
          prUrl: existingPr.html_url,
          prNumber: existingPr.number,
          reused: true
        } as unknown as JsonObject;
      }

      const tier = boundaryResult.tier ?? "auto";
      const tierReasons = boundaryResult.tierReasons ?? [];
      const title = `[brownout] fix ${component} for ${to} @ ${sha7}`;
      const evidenceStr = (diagnosis.evidence ?? []).map((e) => `> ${sanitizeTerminalOutput(e)}`).join("\n");
      const costUsd = ((tirionResult.costMicros ?? 0) / 1e6).toFixed(4);
      const summaryText = tirionResult.outcome?.summary ?? "Upgraded dependency for forward compatibility.";

      const tierNotice =
        tier === "human-review"
          ? `\n\n> **Attention: Tier is human-review due to:**\n> - ${tierReasons.map(sanitizeTerminalOutput).join("\n> - ")}\n> **This PR will NOT auto-merge.**`
          : `\n\n*Tier: auto (eligible for automated merge).*`;

      const body = `### Brownout Forward Fix: ${sanitizeTerminalOutput(component)}${tierNotice}

#### Diagnosis & Evidence
${evidenceStr.length > 0 ? evidenceStr : "> (None provided)"}

#### What Changed
${sanitizeTerminalOutput(summaryText)}

#### Tirion Execution Info
- **Session ID**: \`${sanitizeTerminalOutput(tirionResult.sessionId ?? "N/A")}\`
- **Cost**: $${costUsd}

---
*Note: The Verifier will run both runner images (${diagnosis.workflow ?? "CI"}). Nothing merges until the SonarQube gate and the Brownout Merge Guard pass.*`;

      const newPr = await gh.createDraftPr(repo, title, body, branchName, baseRef);

      ledger.append("open_pr", "completed", {
        prNumber: newPr.number,
        prUrl: newPr.html_url,
        tier
      });

      return {
        prUrl: newPr.html_url,
        prNumber: newPr.number,
        reused: false
      } as unknown as JsonObject;
    }
  });

  const writeResultStep = tool({
    name: "migrator_write_result",
    description: "Write migration result JSON file to runs directory",
    inputSchema: {
      repo: "string",
      baseSha: "string",
      sha7: "string",
      branchName: "string",
      prUrl: "string",
      prNumber: "number",
      component: "string",
      to: "string",
      tirionResult: "object",
      boundaryResult: "object",
      diagnosis: "object",
      runsDir: "string",
      outcome: "string"
    },
    execute: async (input: Record<string, unknown>) => {
      const repo = String(input.repo);
      const baseSha = String(input.baseSha);
      const sha7 = String(input.sha7);
      const branchName = String(input.branchName);
      const prUrl = String(input.prUrl);
      const prNumber = Number(input.prNumber);
      const component = String(input.component);
      const to = String(input.to);
      const tirionResult = (input.tirionResult ?? {}) as TirionRunResult;
      const boundaryResult = (input.boundaryResult ?? {}) as BoundaryResult;
      const runsDir = String(input.runsDir || "runs");
      const outcome = String(input.outcome ?? "done");

      ledger.append("write_result", "started", { repo, sha7 });
      if (onToolStart) await onToolStart("migrator_write_result");

      const outFile = migrationResultPath(runsDir, repo, sha7);

      const tirionText = (text: unknown): string | undefined =>
        typeof text === "string" && text ? sanitizeTerminalOutput(text) : undefined;
      const tirionSummary = tirionText(tirionResult.outcome?.summary);
      const tirionReason = tirionText(tirionResult.outcome?.reason);
      const humanReason = outcome === "needs-human"
        ? needsHumanReason(input.diagnosis as Diagnosis, boundaryResult)
        : undefined;
      const summary = outcome === "needs-human"
        ? (humanReason ?? "A human is needed. Nothing was committed or pushed.")
        : outcome === "no-change"
        ? (tirionSummary ?? tirionReason ?? "No changes to commit.")
        : (tirionSummary ?? "Upgraded dependency for forward compatibility.");

      const migrationRes: MigrationResult = {
        repo,
        baseSha,
        sha7,
        branchName,
        prUrl: (outcome === "no-change" || outcome === "needs-human") ? "" : prUrl,
        prNumber: (outcome === "no-change" || outcome === "needs-human") ? 0 : prNumber,
        component,
        to,
        tier: boundaryResult.tier ?? "auto",
        tierReasons: boundaryResult.tierReasons ?? [],
        tirionSessionId: tirionResult.sessionId,
        tirionCostUsdMicros: tirionResult.costMicros,
        changedFiles: outcome === "no-change" ? [] : Object.keys(boundaryResult.changeSet?.modified ?? {}).concat(Object.keys(boundaryResult.changeSet?.added ?? {})),
        summary,
        migratedAt: new Date().toISOString(),
        outcome: outcome as MigrationResult["outcome"],
        proposedDiff: createSanitizedDiff(boundaryResult.changeSet),
        reason: humanReason ?? tirionReason,
        violations: (boundaryResult.violations ?? []).map(sanitizeTerminalOutput),
        tirionSummary,
        tirionReason
      };

      fs.writeFileSync(outFile, JSON.stringify(migrationRes, null, 2), "utf8");

      ledger.append("write_result", "completed", { outFile });
      return { outFile, result: migrationRes } as unknown as JsonObject;
    }
  });

  return [
    loadDiagnosis,
    prepareWorkspaceStep,
    renderTaskStep,
    runTirionStep,
    boundaryStep,
    savePatchStep,
    pushBranchStep,
    openPrStep,
    writeResultStep
  ];
}

export function buildMigratorWorkflow() {
  return defineWorkflow({
    id: "migrator-workflow",
    name: "Migrator Workflow",
    steps: [
      inputStep(),
      toolStep("load_diagnosis", "migrator_load_diagnosis", {
        arguments: { diagnosisPath: "{{input.diagnosisPath}}" }
      }),
      toolStep("prepare_workspace", "migrator_prepare_workspace", {
        arguments: {
          repo: "{{nodes.load_diagnosis.content.repo}}",
          baseSha: "{{nodes.load_diagnosis.content.baseSha}}",
          sha7: "{{nodes.load_diagnosis.content.sha7}}",
          component: "{{nodes.load_diagnosis.content.component}}",
          to: "{{nodes.load_diagnosis.content.to}}",
          runKey: "{{input.runKey}}"
        }
      }),
      toolStep("render_task", "migrator_render_task", {
        arguments: {
          diagnosis: "{{nodes.load_diagnosis.content.diagnosis}}",
          workDir: "{{nodes.prepare_workspace.content.workDir}}"
        }
      }),
      toolStep("run_tirion", "migrator_run_tirion", {
        arguments: {
          snapshotDir: "{{nodes.prepare_workspace.content.snapshotDir}}",
          workDir: "{{nodes.prepare_workspace.content.workDir}}",
          taskContent: "{{nodes.render_task.content.taskContent}}",
          runKey: "{{input.runKey}}",
          diagnosis: "{{nodes.load_diagnosis.content.diagnosis}}",
          baseSha: "{{nodes.load_diagnosis.content.baseSha}}"
        }
      }),
      toolStep("boundary_check", "migrator_check_boundary", {
        arguments: {
          snapshotDir: "{{nodes.prepare_workspace.content.snapshotDir}}",
          workDir: "{{nodes.prepare_workspace.content.workDir}}",
          diagnosis: "{{nodes.load_diagnosis.content.diagnosis}}"
        }
      }),
      toolStep("save_patch", "migrator_save_patch", {
        arguments: {
          cleanDir: "{{nodes.prepare_workspace.content.cleanDir}}",
          baseSha: "{{nodes.load_diagnosis.content.baseSha}}",
          sha7: "{{nodes.load_diagnosis.content.sha7}}",
          component: "{{nodes.load_diagnosis.content.component}}",
          to: "{{nodes.load_diagnosis.content.to}}",
          runKey: "{{input.runKey}}",
          tirionResult: "{{nodes.run_tirion.content.tirionResult}}",
          boundaryResult: "{{nodes.run_tirion.content.boundaryResult}}",
          diagnosis: "{{nodes.load_diagnosis.content.diagnosis}}"
        }
      }),
      toolStep("push_branch", "migrator_push_branch", {
        arguments: {
          repo: "{{nodes.load_diagnosis.content.repo}}",
          cleanDir: "{{nodes.prepare_workspace.content.cleanDir}}",
          branchName: "{{nodes.prepare_workspace.content.branchName}}",
          runKey: "{{input.runKey}}",
          outcome: "{{nodes.save_patch.content.outcome}}"
        }
      }),
      toolStep("open_pr", "migrator_open_pr", {
        arguments: {
          repo: "{{nodes.load_diagnosis.content.repo}}",
          branchName: "{{nodes.prepare_workspace.content.branchName}}",
          component: "{{nodes.load_diagnosis.content.component}}",
          to: "{{nodes.load_diagnosis.content.to}}",
          sha7: "{{nodes.load_diagnosis.content.sha7}}",
          diagnosis: "{{nodes.load_diagnosis.content.diagnosis}}",
          tirionResult: "{{nodes.run_tirion.content.tirionResult}}",
          boundaryResult: "{{nodes.run_tirion.content.boundaryResult}}",
          outcome: "{{nodes.save_patch.content.outcome}}"
        }
      }),
      toolStep("write_result", "migrator_write_result", {
        arguments: {
          repo: "{{nodes.load_diagnosis.content.repo}}",
          baseSha: "{{nodes.load_diagnosis.content.baseSha}}",
          sha7: "{{nodes.load_diagnosis.content.sha7}}",
          branchName: "{{nodes.prepare_workspace.content.branchName}}",
          prUrl: "{{nodes.open_pr.content.prUrl}}",
          prNumber: "{{nodes.open_pr.content.prNumber}}",
          component: "{{nodes.load_diagnosis.content.component}}",
          to: "{{nodes.load_diagnosis.content.to}}",
          tirionResult: "{{nodes.run_tirion.content.tirionResult}}",
          boundaryResult: "{{nodes.run_tirion.content.boundaryResult}}",
          diagnosis: "{{nodes.load_diagnosis.content.diagnosis}}",
          runsDir: "{{input.runsDir}}",
          outcome: "{{nodes.save_patch.content.outcome}}"
        }
      }),
      outputStep("output", { inputFrom: "nodes.write_result.content" })
    ]
  }).workflow;
}

export async function runMigratorWorkflow({
  diagnosisPath,
  tirionTimeoutSecs = 1800,
  maxAttempts = 2,
  provider,
  model,
  gh = new GhCliClient(),
  store,
  runKey,
  runsDir = "runs",
  onToolStart,
  sandboxRunner,
  lockfileRegenerator,
  allowTestRegistry,
  fresh = false,
  baseRef
}: RunMigratorWorkflowOptions) {
  const resolvedDiagPath = safeResolvePath(diagnosisPath);
  const diagDataTemp = loadDiagnosisFile(resolvedDiagPath);
  const { repo, baseSha, sha7 } = diagDataTemp;

  if (!repo.startsWith("file://") && !path.isAbsolute(repo) && !repo.endsWith(".git")) {
    assertRepoAllowed(repo);
  }

  const actualRunKey = runKey ?? `migrator:${repo}:${sha7}`;
  const ledger = new Ledger({ runId: actualRunKey, runsDir });
  const diagData = loadDiagnosisFile(resolvedDiagPath, ledger);
  ledger.append("workflow", "started", { diagnosisPath, repo, baseSha });

  if (!fresh) {
    const finished = store.load<{ result: MigrationResult; outFile: string }>(finishedKey(actualRunKey));
    if (finished) {
      ledger.append("resume.reused", "result_reused", { runKey: actualRunKey, outFile: finished.outFile });
      return {
        runKey: actualRunKey,
        status: "succeeded" as const,
        result: finished.result,
        outFile: finished.outFile,
        error: undefined,
        reused: true
      };
    }
  }

  if (unusableReason(diagData.diagnosis)) {
    const stopped = stopWithoutEvidence(diagData, runsDir, ledger);
    return {
      runKey: actualRunKey,
      status: "succeeded" as const,
      result: stopped.result,
      outFile: stopped.outFile,
      error: undefined,
      reused: false
    };
  }

  const actualSandboxRunner: SandboxRunner = sandboxRunner ?? new DockerSandboxRunner();

  const actualLockfileRegenerator: LockfileRegenerator | undefined =
    lockfileRegenerator ??
    (actualSandboxRunner instanceof DockerSandboxRunner
      ? new DockerLockfileRegenerator(actualSandboxRunner)
      : undefined);

  await setupSandboxRunner(actualSandboxRunner, ledger);

  if (fresh) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const archived = [
      archiveWorkspace(actualRunKey, stamp),
      store.archive(actualRunKey, stamp),
      store.archive(finishedKey(actualRunKey), stamp)
    ].filter(Boolean);
    ledger.append("migrate.fresh", "state_archived", { runKey: actualRunKey, archived });
  }

  const toolsList = createMigratorTools({
    gh,
    ledger,
    store,
    tirionTimeoutSecs,
    maxAttempts,
    provider,
    model,
    onToolStart,
    sandboxRunner: actualSandboxRunner,
    lockfileRegenerator: actualLockfileRegenerator,
    allowTestRegistry,
    baseRef
  });

  const runner = createWorkflowRunner({ toolsList, store, runKey: actualRunKey, ledger });
  const workflow = buildMigratorWorkflow();

  const result = await runner.run(workflow, {
    input: {
      diagnosisPath: resolvedDiagPath,
      runKey: actualRunKey,
      runsDir
    }
  });

  const failedStep = result.steps?.find((s) => s.status === "failed");
  const failureMessage = failedStep
    ? `step ${failedStep.nodeId}: ${failedStep.error ?? "unknown error"}`
    : (result.statusReason ?? String(result.refusal ?? "unknown failure"));

  ledger.append("workflow", "completed", { status: result.status, error: result.status === "failed" ? failureMessage : undefined });
  if (result.status === "failed") {
    console.error("runMigratorWorkflow failed:", sanitizeTerminalOutput(failureMessage));
  }

  const outputObj = result.output as { result?: MigrationResult; outFile?: string } | undefined;
  if (result.status === "succeeded" && outputObj?.result) {
    store.save(finishedKey(actualRunKey), outputObj);
  }

  return {
    runKey: actualRunKey,
    status: result.status,
    result: outputObj?.result,
    outFile: outputObj?.outFile,
    error: result.status === "succeeded" ? undefined : failureMessage,
    reused: false
  };
}

export interface ResumeMigratorWorkflowOptions {
  runKey: string;
  gh?: GitHubClient;
  store: CheckpointStore;
  tirionTimeoutSecs?: number;
  maxAttempts?: number;
  runsDir?: string;
  onToolStart?: (toolName: string) => void | Promise<void>;
  sandboxRunner?: SandboxRunner;
  lockfileRegenerator?: LockfileRegenerator;
  allowTestRegistry?: boolean;
  baseRef?: string;
}

export async function resumeMigratorWorkflow({
  runKey,
  gh = new GhCliClient(),
  store,
  tirionTimeoutSecs,
  maxAttempts,
  runsDir = "runs",
  onToolStart,
  sandboxRunner,
  lockfileRegenerator,
  allowTestRegistry,
  baseRef
}: ResumeMigratorWorkflowOptions) {
  const savedData = store.load(runKey);
  if (!savedData || !savedData.checkpoint) {
    throw new Error(`No saved checkpoint found for runKey '${runKey}'`);
  }

  const ledger = new Ledger({ runId: runKey, runsDir });
  ledger.append("workflow", "resumed", { superstep: savedData.checkpoint.superstep });

  const actualSandboxRunner: SandboxRunner = sandboxRunner ?? new DockerSandboxRunner();

  const actualLockfileRegenerator: LockfileRegenerator | undefined =
    lockfileRegenerator ??
    (actualSandboxRunner instanceof DockerSandboxRunner
      ? new DockerLockfileRegenerator(actualSandboxRunner)
      : undefined);

  await setupSandboxRunner(actualSandboxRunner, ledger);

  const toolsList = createMigratorTools({
    gh,
    ledger,
    store,
    tirionTimeoutSecs,
    maxAttempts,
    onToolStart,
    sandboxRunner: actualSandboxRunner,
    lockfileRegenerator: actualLockfileRegenerator,
    allowTestRegistry,
    baseRef
  });

  const runner = createWorkflowRunner({ toolsList, store, runKey, ledger });
  const workflow = buildMigratorWorkflow();

  const result = await runner.resume(
    workflow,
    { input: savedData.checkpoint.state.input },
    { checkpoint: savedData.checkpoint }
  );

  const failedStep = result.steps?.find((s) => s.status === "failed");
  const failureMessage = failedStep
    ? `step ${failedStep.nodeId}: ${failedStep.error ?? "unknown error"}`
    : (result.statusReason ?? String(result.refusal ?? "unknown failure"));

  ledger.append("workflow", "completed", { status: result.status, error: result.status === "failed" ? failureMessage : undefined });
  if (result.status === "failed") {
    console.error("runMigratorWorkflow failed:", sanitizeTerminalOutput(failureMessage));
  }

  const outputObj = result.output as { result?: MigrationResult; outFile?: string } | undefined;
  if (result.status === "succeeded" && outputObj?.result) {
    store.save(finishedKey(runKey), outputObj);
  }

  return {
    runKey,
    status: result.status,
    result: outputObj?.result,
    outFile: outputObj?.outFile,
    error: result.status === "succeeded" ? undefined : failureMessage
  };
}
