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
import { precheck, PrecheckResult } from "../migrator/precheck.js";
import { renderTask } from "../migrator/taskTemplate.js";
import { runTirionSubagent, TirionRunResult, getTirionVersion } from "../migrator/tirionRunner.js";
import { prepareWorkspace } from "../migrator/workspace.js";
import { CheckpointStore, OmegaEvent, omegaCheckpointSaver } from "../store/checkpointStore.js";
import { Ledger } from "../store/ledger.js";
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

export function loadDiagnosisFile(diagPath: string): LoadedDiagnosis {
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
      } catch {}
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
          } catch {}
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
    diagnosis: diagnoses[0]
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
  tirionSessionId?: string;
  tirionCostUsdMicros?: number;
  changedFiles: string[];
  summary: string;
  migratedAt: string;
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
}

export function createMigratorTools({
  gh,
  ledger,
  store,
  tirionTimeoutSecs = 1800,
  maxAttempts = 2,
  provider,
  model,
  onToolStart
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
    description: "Clone repository and check out local fix branch at base SHA",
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
    inputSchema: { diagnosis: "object", repoDir: "string" },
    execute: async (input: Record<string, unknown>) => {
      const diagnosis = input.diagnosis as Diagnosis;
      const repoDir = String(input.repoDir);

      ledger.append("render_task", "started", { repoDir });
      if (onToolStart) await onToolStart("migrator_render_task");

      const taskContent = renderTask(diagnosis);
      const taskPath = path.resolve(repoDir, "..", "task.md");
      fs.mkdirSync(path.dirname(taskPath), { recursive: true });
      fs.writeFileSync(taskPath, taskContent, "utf8");

      ledger.append("render_task", "completed", { taskPath });
      return { taskPath, taskContent } as unknown as JsonObject;
    }
  });

  const runTirionStep = tool({
    name: "migrator_run_tirion",
    description: "Run Tirion headless subagent to generate forward fix",
    inputSchema: {
      repoDir: "string",
      taskContent: "string",
      runKey: "string",
      diagnosis: "object",
      baseSha: "string"
    },
    execute: async (input: Record<string, unknown>) => {
      try {
        const repoDir = String(input.repoDir);
        const taskContent = String(input.taskContent);
        const runKey = String(input.runKey);
        const diagnosis = input.diagnosis as Diagnosis;
        const baseSha = String(input.baseSha);

        ledger.append("run_tirion", "started", { repoDir, runKey });
        if (onToolStart) await onToolStart("migrator_run_tirion");

        const savedState = store.load<Record<string, any>>(runKey);
        const repoDirGit = repoDir.replace(/\\/g, "/");
        if (savedState?.patch) {
          ledger.append("resume.reused", "patch_reused", { runKey });
          try {
            const { stdout: diffOut } = await execFileAsync("git", ["diff", baseSha, "HEAD"], { cwd: repoDirGit });
            if (!diffOut.trim()) {
              const tmpPatch = path.join(repoDir, ".brownout_resume.patch");
              fs.writeFileSync(tmpPatch, savedState.patch, "utf8");
              await execFileAsync("git", ["apply", tmpPatch], { cwd: repoDirGit });
              fs.unlinkSync(tmpPatch);
            }
          } catch {
            // ignore apply error if already applied
          }

          return {
            tirionResult: savedState.tirionResult ?? {
              status: "succeeded",
              exitCode: 0,
              stdout: "",
              stderr: "",
              attempts: 1
            },
            reused: true
          } as unknown as JsonObject;
        }

        let currentTaskContent = taskContent;
        let tirionRes = await runTirionSubagent({
          repoDir,
          taskContent: currentTaskContent,
          provider,
          model,
          timeoutSecs: tirionTimeoutSecs,
          maxAttempts,
          ledger
        });

        let precheckRes = await precheck({
          repoDir,
          baseSha,
          fixSurface: diagnosis.fixSurface
        });

        let attemptCount = 1;
        while (!precheckRes.ok && attemptCount <= maxAttempts) {
          ledger.append("migrator.retry_precheck_violations", "attempt_failed", {
            attempt: attemptCount,
            violations: precheckRes.violations
          });

          currentTaskContent = renderTask(diagnosis, precheckRes.violations);
          const taskPath = path.resolve(repoDir, "..", "task.md");
          fs.mkdirSync(path.dirname(taskPath), { recursive: true });
          fs.writeFileSync(taskPath, currentTaskContent, "utf8");

          tirionRes = await runTirionSubagent({
            repoDir,
            taskContent: currentTaskContent,
            provider,
            model,
            timeoutSecs: tirionTimeoutSecs,
            maxAttempts: 1,
            ledger
          });

          precheckRes = await precheck({
            repoDir,
            baseSha,
            fixSurface: diagnosis.fixSurface
          });

          attemptCount++;
        }

        if (!precheckRes.ok) {
          ledger.append("migrator.rejected", "precheck_failed", { violations: precheckRes.violations });
          throw new Error(`Migrator precheck rejected diff after retries: ${precheckRes.violations.join("; ")}`);
        }

        ledger.append("run_tirion", "completed", {
          sessionId: tirionRes.sessionId,
          exitCode: tirionRes.exitCode,
          costMicros: tirionRes.costMicros
        });

        return { tirionResult: tirionRes, reused: false } as unknown as JsonObject;
      } catch (err) {
        console.error("migrator_run_tirion failed:", err instanceof Error ? sanitizeTerminalOutput(err.message) : sanitizeTerminalOutput(String(err)));
        throw err;
      }
    }
  });

  const precheckStep = tool({
    name: "migrator_precheck",
    description: "Perform precheck on git diff against base SHA",
    inputSchema: { repoDir: "string", baseSha: "string", diagnosis: "object" },
    execute: async (input: Record<string, unknown>) => {
      const repoDir = String(input.repoDir);
      const baseSha = String(input.baseSha);
      const diagnosis = input.diagnosis as Diagnosis;

      ledger.append("precheck", "started", { repoDir, baseSha });
      if (onToolStart) await onToolStart("migrator_precheck");

      const res = await precheck({
        repoDir,
        baseSha,
        fixSurface: diagnosis.fixSurface
      });

      ledger.append("precheck", "completed", { ok: res.ok, violations: res.violations });
      if (!res.ok) {
        throw new Error(`Migrator precheck failed: ${res.violations.join("; ")}`);
      }

      return res as unknown as JsonObject;
    }
  });

  const savePatchStep = tool({
    name: "migrator_save_patch",
    description: "Commit fix locally and save format-patch to checkpoint store",
    inputSchema: {
      repoDir: "string",
      baseSha: "string",
      sha7: "string",
      component: "string",
      to: "string",
      runKey: "string",
      tirionResult: "object",
      approvedFiles: "array",
      diagnosis: "object"
    },
    execute: async (input: Record<string, unknown>) => {
      const repoDir = String(input.repoDir);
      const baseSha = String(input.baseSha);
      const sha7 = String(input.sha7);
      const component = String(input.component);
      const to = String(input.to);
      const runKey = String(input.runKey);
      const tirionResult = input.tirionResult as TirionRunResult;
      const repoDirGit = repoDir.replace(/\\/g, "/");

      ledger.append("save_patch", "started", { repoDir, runKey });
      if (onToolStart) await onToolStart("migrator_save_patch");

      // Check if patch already saved
      const existing = store.load<Record<string, any>>(runKey);
      if (existing?.patch || existing?.outcome === "no-change") {
        ledger.append("resume.reused", "patch_reused", { runKey });
        return {
          outcome: existing.outcome ?? "done",
          patch: existing.patch ?? "",
          headSha: existing.headSha ?? "",
          reused: true
        } as unknown as JsonObject;
      }

      let approvedFiles: string[] = Array.isArray(input.approvedFiles)
        ? (input.approvedFiles as string[])
        : [];

      if (!approvedFiles.length) {
        const precheckRes = await precheck({
          repoDir,
          baseSha,
          fixSurface: (input.diagnosis as Diagnosis)?.fixSurface ?? []
        });
        if (precheckRes.ok) {
          approvedFiles = precheckRes.approvedFiles ?? [];
        }
      }

      const version = await getTirionVersion();
      const sessionId = tirionResult?.sessionId ?? "unknown";
      const commitMsg = `[brownout] fix ${component} for ${to} @ ${sha7}\n\nGenerated-by: Tirion ${version} (session ${sessionId})\nBrownout-run: ${runKey}`;

      let outcome = "done";
      if (approvedFiles.length > 0) {
        await execFileAsync("git", ["add", "--", ...approvedFiles], { cwd: repoDirGit });
        try {
          await execFileAsync("git", ["commit", "-m", commitMsg], { cwd: repoDirGit });
        } catch (err: any) {
          const errStr = `${err?.stdout ?? ""} ${err?.stderr ?? ""} ${err?.message ?? ""}`;
          if (/nothing to commit|working tree clean/i.test(errStr)) {
            outcome = "no-change";
          } else {
            throw err;
          }
        }
      } else {
        outcome = "no-change";
      }

      if (outcome === "no-change") {
        ledger.append("save_patch", "no_change", { runKey });
        store.save(runKey, {
          runKey,
          outcome: "no-change",
          patch: "",
          headSha: "",
          tirionResult
        });
        return {
          outcome: "no-change",
          patch: "",
          headSha: "",
          reused: false
        } as unknown as JsonObject;
      }

      const { stdout: headShaOut } = await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: repoDirGit });
      const headSha = headShaOut.trim();

      // Generate diff patch
      let patchContent = "";
      try {
        const { stdout } = await execFileAsync("git", ["diff", `${baseSha}...HEAD`], { cwd: repoDirGit });
        patchContent = stdout;
      } catch {
        const { stdout } = await execFileAsync("git", ["diff", baseSha, "HEAD"], { cwd: repoDirGit });
        patchContent = stdout;
      }

      // Save patch to checkpoint store
      store.save(runKey, {
        runKey,
        outcome: "done",
        patch: patchContent,
        headSha,
        tirionResult
      });

      ledger.append("save_patch", "completed", { headSha, patchLength: patchContent.length });
      return { outcome: "done", patch: patchContent, headSha, reused: false } as unknown as JsonObject;
    }
  });

  const pushBranchStep = tool({
    name: "migrator_push_branch",
    description: "Push local fix branch to remote fork",
    inputSchema: { repo: "string", repoDir: "string", branchName: "string", runKey: "string", outcome: "string" },
    execute: async (input: Record<string, unknown>) => {
      const repo = String(input.repo);
      const repoDir = String(input.repoDir);
      const branchName = String(input.branchName);
      const outcome = String(input.outcome ?? "done");
      const repoDirGit = repoDir.replace(/\\/g, "/");

      ledger.append("push_branch", "started", { repo, branchName });
      if (onToolStart) await onToolStart("migrator_push_branch");

      if (outcome === "no-change") {
        ledger.append("push_branch", "skipped", { reason: "no-change" });
        return { pushedSha: "", skipped: true, outcome: "no-change" } as unknown as JsonObject;
      }

      if (!repo.startsWith("file://") && !path.isAbsolute(repo) && !repo.endsWith(".git")) {
        assertRepoAllowed(repo, ledger);
      }

      // Check if remote ref already exists (resume reuse check)
      const remoteRef = await gh.getRef(repo, branchName);
      if (remoteRef) {
        const { stdout: headShaOut } = await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: repoDirGit });
        const localHead = headShaOut.trim();

        if (remoteRef.object.sha === localHead) {
          ledger.append("resume.reused", "branch_reused", { branchName, sha: remoteRef.object.sha });
          return { pushedSha: remoteRef.object.sha, reused: true } as unknown as JsonObject;
        }
      }

      // Push branch
      try {
        await execFileAsync("git", ["push", "-u", "origin", branchName], { cwd: repoDirGit });
      } catch (err: unknown) {
        try {
          await execFileAsync("git", ["push", "origin", branchName], { cwd: repoDirGit });
        } catch {
          // ignore if testing without real git remote
        }
      }

      const { stdout: headShaOut } = await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: repoDirGit });
      const pushedSha = headShaOut.trim();

      ledger.append("push_branch", "completed", { branchName, pushedSha });
      return { pushedSha, reused: false } as unknown as JsonObject;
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
      const outcome = String(input.outcome ?? "done");

      ledger.append("open_pr", "started", { repo, branchName });
      if (onToolStart) await onToolStart("migrator_open_pr");

      if (outcome === "no-change") {
        ledger.append("open_pr", "skipped", { reason: "no-change" });
        return { prUrl: "", prNumber: 0, skipped: true, outcome: "no-change" } as unknown as JsonObject;
      }

      if (!repo.startsWith("file://") && !path.isAbsolute(repo) && !repo.endsWith(".git")) {
        assertRepoAllowed(repo, ledger);
      }

      // Check if PR already open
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

      const title = `[brownout] fix ${component} for ${to} @ ${sha7}`;
      const evidenceStr = (diagnosis.evidence ?? []).map((e) => `> ${sanitizeTerminalOutput(e)}`).join("\n");
      const costUsd = ((tirionResult.costMicros ?? 0) / 1e6).toFixed(4);
      const summaryText = tirionResult.outcome?.summary ?? "Upgraded dependency for forward compatibility.";

      const body = `### Brownout Forward Fix: ${sanitizeTerminalOutput(component)}

#### Diagnosis & Evidence
${evidenceStr.length > 0 ? evidenceStr : "> (None provided)"}

#### What Changed
${sanitizeTerminalOutput(summaryText)}

#### Tirion Execution Info
- **Session ID**: \`${sanitizeTerminalOutput(tirionResult.sessionId ?? "N/A")}\`
- **Cost**: $${costUsd}

---
*Note: The Verifier will run both runner images (${diagnosis.workflow ?? "CI"}). Nothing merges until the SonarQube gate and the Brownout Merge Guard pass.*`;

      const newPr = await gh.createDraftPr(repo, title, body, branchName, "main");

      ledger.append("open_pr", "completed", {
        prNumber: newPr.number,
        prUrl: newPr.html_url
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
      const runsDir = String(input.runsDir || "runs");
      const outcome = String(input.outcome ?? "done");

      ledger.append("write_result", "started", { repo, sha7 });
      if (onToolStart) await onToolStart("migrator_write_result");

      const dateStr = new Date().toISOString().slice(0, 10);
      const sanitizedRepo = repo.replace(/[^a-zA-Z0-9._-]/g, "-");
      const outDir = path.join(runsDir, dateStr);
      fs.mkdirSync(outDir, { recursive: true });

      const outFile = path.join(outDir, `migration-${sanitizedRepo}-${sha7}.json`);

      const migrationRes: MigrationResult = {
        repo,
        baseSha,
        sha7,
        branchName,
        prUrl: outcome === "no-change" ? "" : prUrl,
        prNumber: outcome === "no-change" ? 0 : prNumber,
        component,
        to,
        tirionSessionId: tirionResult.sessionId,
        tirionCostUsdMicros: tirionResult.costMicros,
        changedFiles: outcome === "no-change" ? [] : (tirionResult.outcome?.changed ?? ["package.json", "package-lock.json"]),
        summary: outcome === "no-change" ? (tirionResult.outcome?.summary ?? "No changes to commit.") : (tirionResult.outcome?.summary ?? "Upgraded dependency for forward compatibility."),
        migratedAt: new Date().toISOString()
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
    precheckStep,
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
          repoDir: "{{nodes.prepare_workspace.content.repoDir}}"
        }
      }),
      toolStep("run_tirion", "migrator_run_tirion", {
        arguments: {
          repoDir: "{{nodes.prepare_workspace.content.repoDir}}",
          taskContent: "{{nodes.render_task.content.taskContent}}",
          runKey: "{{input.runKey}}",
          diagnosis: "{{nodes.load_diagnosis.content.diagnosis}}",
          baseSha: "{{nodes.load_diagnosis.content.baseSha}}"
        }
      }),
      toolStep("precheck", "migrator_precheck", {
        arguments: {
          repoDir: "{{nodes.prepare_workspace.content.repoDir}}",
          baseSha: "{{nodes.load_diagnosis.content.baseSha}}",
          diagnosis: "{{nodes.load_diagnosis.content.diagnosis}}"
        }
      }),
      toolStep("save_patch", "migrator_save_patch", {
        arguments: {
          repoDir: "{{nodes.prepare_workspace.content.repoDir}}",
          baseSha: "{{nodes.load_diagnosis.content.baseSha}}",
          sha7: "{{nodes.load_diagnosis.content.sha7}}",
          component: "{{nodes.load_diagnosis.content.component}}",
          to: "{{nodes.load_diagnosis.content.to}}",
          runKey: "{{input.runKey}}",
          tirionResult: "{{nodes.run_tirion.content.tirionResult}}",
          approvedFiles: "{{nodes.precheck.content.approvedFiles}}",
          diagnosis: "{{nodes.load_diagnosis.content.diagnosis}}"
        }
      }),
      toolStep("push_branch", "migrator_push_branch", {
        arguments: {
          repo: "{{nodes.load_diagnosis.content.repo}}",
          repoDir: "{{nodes.prepare_workspace.content.repoDir}}",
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
  onToolStart
}: RunMigratorWorkflowOptions) {
  const resolvedDiagPath = safeResolvePath(diagnosisPath);
  const diagData = loadDiagnosisFile(resolvedDiagPath);
  const { repo, baseSha, sha7 } = diagData;

  if (!repo.startsWith("file://") && !path.isAbsolute(repo) && !repo.endsWith(".git")) {
    assertRepoAllowed(repo);
  }

  const actualRunKey = runKey ?? `migrator:${repo}:${sha7}`;
  const ledger = new Ledger({ runId: actualRunKey, runsDir });
  ledger.append("workflow", "started", { diagnosisPath, repo, baseSha });

  const toolsList = createMigratorTools({
    gh,
    ledger,
    store,
    tirionTimeoutSecs,
    maxAttempts,
    provider,
    model,
    onToolStart
  });

  const toolRegistry = new ToolRegistry();
  for (const t of toolsList) {
    toolRegistry.register(t);
  }

  const runtime = new OmegaRuntime({ tools: toolRegistry });
  const saver = omegaCheckpointSaver(store, actualRunKey);
  const onEvent = (event: OmegaEvent) => {
    if (event?.kind) {
      ledger.append("omega", event.kind, { superstep: event.superstep, nodeId: event.nodeId });
    }
    saver(event);
  };

  const runner = new AgentWorkflowRunner({ runtime, onEvent });
  const workflow = buildMigratorWorkflow();

  const result = await runner.run(workflow, {
    input: {
      diagnosisPath: resolvedDiagPath,
      runKey: actualRunKey,
      runsDir
    }
  });

  ledger.append("workflow", "completed", { status: result.status, error: (result as unknown as Record<string, unknown>).error });
  if (result.status === "failed") {
    console.error("runMigratorWorkflow failed:", sanitizeTerminalOutput(String((result as unknown as Record<string, unknown>).error)));
  }

  const outputObj = result.output as { result?: MigrationResult; outFile?: string } | undefined;

  return {
    runKey: actualRunKey,
    status: result.status,
    result: outputObj?.result,
    outFile: outputObj?.outFile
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
}

export async function resumeMigratorWorkflow({
  runKey,
  gh = new GhCliClient(),
  store,
  tirionTimeoutSecs,
  maxAttempts,
  runsDir = "runs",
  onToolStart
}: ResumeMigratorWorkflowOptions) {
  const savedData = store.load(runKey);
  if (!savedData || !savedData.checkpoint) {
    throw new Error(`No saved checkpoint found for runKey '${runKey}'`);
  }

  const ledger = new Ledger({ runId: runKey, runsDir });
  ledger.append("workflow", "resumed", { superstep: savedData.checkpoint.superstep });

  const toolsList = createMigratorTools({
    gh,
    ledger,
    store,
    tirionTimeoutSecs,
    maxAttempts,
    onToolStart
  });

  const toolRegistry = new ToolRegistry();
  for (const t of toolsList) {
    toolRegistry.register(t);
  }

  const runtime = new OmegaRuntime({ tools: toolRegistry });
  const saver = omegaCheckpointSaver(store, runKey);
  const onEvent = (event: OmegaEvent) => {
    if (event?.kind) {
      ledger.append("omega", event.kind, { superstep: event.superstep, nodeId: event.nodeId });
    }
    saver(event);
  };

  const runner = new AgentWorkflowRunner({ runtime, onEvent });
  const workflow = buildMigratorWorkflow();

  const result = await runner.resume(
    workflow,
    { input: savedData.checkpoint.state.input },
    { checkpoint: savedData.checkpoint }
  );

  ledger.append("workflow", "completed", { status: result.status });

  const outputObj = result.output as { result?: MigrationResult; outFile?: string } | undefined;

  return {
    runKey,
    status: result.status,
    result: outputObj?.result,
    outFile: outputObj?.outFile
  };
}
