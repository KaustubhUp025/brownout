// Runs a fix on the old and the new runner image and records every job and the SonarQube gate.
import fs from "node:fs";
import path from "node:path";
import { JsonObject, defineWorkflow, inputStep, outputStep, tool, toolStep } from "@future-agi/omega-core";
import { assertRepoAllowed, resolveBaseRef, sonarProjectKeyFor } from "../config.js";
import { GitHubClient } from "../github/gh.js";
import { CheckpointStore } from "../store/checkpointStore.js";
import { Ledger } from "../store/ledger.js";
import { assertImageLabel, loadMigrationResult, readFixPr } from "../verifier/inputs.js";
import { GateResult, SonarClient, waitForGate } from "../verifier/sonar.js";
import { SonarRead, readSonarProblems } from "../verifier/issues.js";
import { VerificationResult } from "../verifier/types.js";
import { LaneBranch, LanePr, RunInfo, awaitLaneRuns, collectLaneJobs, openLanePrs, prepareLaneBranches } from "./laneRuns.js";
import { assertRunSucceeded, createWorkflowRunner } from "./omegaRunner.js";

export interface VerifierSettings {
  pollIntervalMs: number;
  settleWindowMs: number;
  timeoutMs: number;
  gateTimeoutMs: number;
}

interface VerifierInput extends VerifierSettings {
  migrationPath: string;
  from: string;
  runKey: string;
  runsDir: string;
}

interface FixInfo {
  repo: string;
  prNumber: number;
  prUrl: string;
  baseSha: string;
  fixSha: string;
  sha7: string;
  to: string;
  defaultBranch: string;
  startedAt: string;
}

export interface CreateVerifierToolsOptions {
  gh: GitHubClient;
  sonar: SonarClient;
  ledger: Ledger;
  store: CheckpointStore;
  onToolStart?: (toolName: string) => void | Promise<void>;
  /** The branch the verification pull requests go to (`--ref`); else the target's `baseRef`, else the default branch. */
  ref?: string;
}

const LANES = ["new", "old"] as const;

const asJson = (value: unknown) => value as JsonObject;

export function createVerifierTools({ gh, sonar, ledger, store, onToolStart, ref }: CreateVerifierToolsOptions) {
  const step = async (toolName: string, repo: string) => {
    ledger.append(toolName, "started", { repo });
    if (onToolStart) await onToolStart(toolName);
    assertRepoAllowed(repo, ledger);
  };

  const readFix = tool({
    name: "verify_read_fix_pr",
    description: "Read the fix pull request; its head commit is the fix SHA",
    inputSchema: { migrationPath: "string" },
    execute: async (input: Record<string, unknown>) => {
      const migration = loadMigrationResult(String(input.migrationPath));
      await step("verify_read_fix_pr", migration.repo);

      const pr = await readFixPr(gh, migration);
      const fix: FixInfo = {
        repo: migration.repo,
        prNumber: pr.number,
        prUrl: pr.html_url,
        baseSha: migration.baseSha,
        fixSha: pr.head.sha,
        sha7: pr.head.sha.slice(0, 7),
        to: migration.to,
        defaultBranch: await resolveBaseRef(migration.repo, ref, () => gh.getDefaultBranch(migration.repo)),
        startedAt: new Date().toISOString()
      };
      ledger.append("verify_read_fix_pr", "completed", fix);
      return asJson(fix);
    }
  });

  const prepareBranches = tool({
    name: "verify_prepare_branches",
    description: "Create or reuse one branch per runner image on top of the fix SHA",
    inputSchema: { fix: "object", from: "string" },
    execute: async (input: Record<string, unknown>) => {
      const { repo, fixSha, sha7, to } = input.fix as FixInfo;
      const from = String(input.from);
      await step("verify_prepare_branches", repo);

      const specs = LANES.map((lane) => {
        const toLabel = lane === "new" ? to : from;
        return {
          lane,
          toLabel,
          branch: `tm/verify/${sha7}/${toLabel}`,
          commitMessage: `[brownout] verify ${toLabel} @ ${sha7}`
        };
      });
      const lanes = await prepareLaneBranches({ gh, ledger, repo, parentSha: fixSha, from, specs, verifyReused: true });
      return asJson({ lanes });
    }
  });

  const openPrs = tool({
    name: "verify_open_prs",
    description: "Open or reuse draft PRs for the verification branches",
    inputSchema: { fix: "object", from: "string", lanes: "object" },
    execute: async (input: Record<string, unknown>) => {
      const { repo, sha7, to, defaultBranch, prNumber } = input.fix as FixInfo;
      const lanes = input.lanes as Record<string, LaneBranch>;
      await step("verify_open_prs", repo);

      const specs = LANES.map((lane) => {
        const label = lane === "new" ? to : String(input.from);
        return {
          lane,
          branch: lanes[lane].branch,
          title: `[brownout] verify ${label} @ ${sha7}`,
          body: `Brownout verification of fix PR ${prNumber} on ${label}.\nChanges only runs-on in workflow files.\nSafe to close.`
        };
      });
      const prs = await openLanePrs({ gh, ledger, repo, baseRef: defaultBranch, specs });
      return asJson({ prs });
    }
  });

  const awaitRuns = tool({
    name: "verify_await_runs",
    description: "Wait for the workflow runs of both images to settle and complete",
    inputSchema: {
      fix: "object",
      lanes: "object",
      runKey: "string",
      pollIntervalMs: "number",
      settleWindowMs: "number",
      timeoutMs: "number"
    },
    execute: async (input: Record<string, unknown>) => {
      const { repo } = input.fix as FixInfo;
      const lanes = input.lanes as Record<string, LaneBranch>;
      await step("verify_await_runs", repo);

      const { runs, completed } = await awaitLaneRuns({
        gh,
        ledger,
        store,
        repo,
        runKey: String(input.runKey),
        heads: { new: lanes.new.headSha, old: lanes.old.headSha },
        pollIntervalMs: Number(input.pollIntervalMs),
        settleWindowMs: Number(input.settleWindowMs),
        timeoutMs: Number(input.timeoutMs)
      });

      const results = Object.fromEntries(
        LANES.map((lane) => [
          lane,
          completed[lane].map((r) => ({
            id: r.id,
            name: r.name ?? "Workflow",
            headSha: r.head_sha,
            status: r.status,
            conclusion: r.conclusion,
            url: r.html_url
          }))
        ])
      );
      return asJson({ infos: runs, results });
    }
  });

  const collectJobs = tool({
    name: "verify_collect_jobs",
    description: "Collect every job of both images",
    inputSchema: { fix: "object", infos: "object", runKey: "string" },
    execute: async (input: Record<string, unknown>) => {
      const { repo } = input.fix as FixInfo;
      const infos = input.infos as Record<string, RunInfo[]>;
      const runKey = String(input.runKey);
      await step("verify_collect_jobs", repo);

      const collect = (lane: string) =>
        collectLaneJobs({ gh, repo, runKey, laneName: lane, runInfos: infos[lane] });
      const jobs = { old: await collect("old"), new: await collect("new") };
      ledger.append("verify_collect_jobs", "completed", { oldJobs: jobs.old.length, newJobs: jobs.new.length });
      return asJson(jobs);
    }
  });

  const readGate = tool({
    name: "verify_read_gate",
    description: "Wait for the SonarQube gate of the fix SHA",
    inputSchema: { fix: "object", gateTimeoutMs: "number", pollIntervalMs: "number" },
    execute: async (input: Record<string, unknown>) => {
      const { repo, prNumber, fixSha } = input.fix as FixInfo;
      await step("verify_read_gate", repo);

      const gate = await waitForGate({
        sonar,
        projectKey: sonarProjectKeyFor(repo),
        prNumber,
        fixSha,
        timeoutMs: Number(input.gateTimeoutMs),
        pollIntervalMs: Number(input.pollIntervalMs)
      });
      ledger.append("verify_read_gate", "completed", gate);
      const red = gate.status !== "OK";
      const sonarRead = red ? await readSonarProblems(sonar, sonarProjectKeyFor(repo), prNumber) : {};
      if (red) ledger.append("verify_read_gate", "issues_read", { count: sonarRead.sonarIssues?.length, error: sonarRead.sonarReadError });
      return asJson({ gate, sonarRead: { checked: red, ...sonarRead } });
    }
  });

  const writeResult = tool({
    name: "verify_write_result",
    description: "Write the verification result JSON",
    inputSchema: {
      fix: "object",
      from: "string",
      lanes: "object",
      prs: "object",
      runs: "object",
      jobs: "object",
      gate: "object",
      sonarRead: "object",
      runsDir: "string"
    },
    execute: async (input: Record<string, unknown>) => {
      const fix = input.fix as FixInfo;
      const lanes = input.lanes as Record<string, LaneBranch>;
      const prs = input.prs as Record<string, LanePr>;
      const sonarRead = (input.sonarRead ?? {}) as { checked?: boolean } & SonarRead;
      await step("verify_write_result", fix.repo);

      const current = await gh.getPullRequest(fix.repo, fix.prNumber);
      if (current.head.sha !== fix.fixSha) {
        throw new Error(`Fix PR head moved from ${fix.fixSha} to ${current.head.sha} during verification.`);
      }

      const commit = (lane: string) => ({
        sha: lanes[lane].headSha,
        branch: lanes[lane].branch,
        prNumber: prs[lane].number,
        prUrl: prs[lane].url
      });
      const result: VerificationResult = {
        repo: fix.repo,
        prNumber: fix.prNumber,
        prUrl: fix.prUrl,
        baseSha: fix.baseSha,
        fixSha: fix.fixSha,
        sha7: fix.sha7,
        from: String(input.from),
        to: fix.to,
        commits: { old: commit("old"), new: commit("new") },
        runs: input.runs as VerificationResult["runs"],
        jobs: input.jobs as VerificationResult["jobs"],
        gate: input.gate as GateResult,
        ...(sonarRead.checked
          ? {
              sonarIssues: sonarRead.sonarIssues ?? [],
              failedConditions: sonarRead.failedConditions ?? [],
              ...(sonarRead.sonarReadError ? { sonarReadError: sonarRead.sonarReadError } : {})
            }
          : {}),
        startedAt: fix.startedAt,
        completedAt: new Date().toISOString()
      };

      const outDir = path.join(String(input.runsDir), result.completedAt.slice(0, 10));
      fs.mkdirSync(outDir, { recursive: true });
      const sanitizedRepo = fix.repo.replace(/[^a-zA-Z0-9._-]/g, "-");
      const outFile = path.join(outDir, `verification-${sanitizedRepo}-${fix.sha7}.json`);
      fs.writeFileSync(outFile, JSON.stringify(result, null, 2), "utf8");

      ledger.append("verify_write_result", "completed", { outFile });
      return asJson({ outFile, result });
    }
  });

  return [readFix, prepareBranches, openPrs, awaitRuns, collectJobs, readGate, writeResult];
}

export function buildVerifierWorkflow() {
  const fix = "{{nodes.verify_read_fix_pr.content}}";
  const lanes = "{{nodes.verify_prepare_branches.content.lanes}}";

  return defineWorkflow({
    id: "verifier-workflow",
    name: "Verifier Workflow",
    steps: [
      inputStep(),
      toolStep("verify_read_fix_pr", "verify_read_fix_pr", {
        arguments: { migrationPath: "{{input.migrationPath}}" }
      }),
      toolStep("verify_prepare_branches", "verify_prepare_branches", {
        arguments: { fix, from: "{{input.from}}" }
      }),
      toolStep("verify_open_prs", "verify_open_prs", {
        arguments: { fix, from: "{{input.from}}", lanes }
      }),
      toolStep("verify_await_runs", "verify_await_runs", {
        arguments: {
          fix,
          lanes,
          runKey: "{{input.runKey}}",
          pollIntervalMs: "{{input.pollIntervalMs}}",
          settleWindowMs: "{{input.settleWindowMs}}",
          timeoutMs: "{{input.timeoutMs}}"
        }
      }),
      toolStep("verify_collect_jobs", "verify_collect_jobs", {
        arguments: { fix, infos: "{{nodes.verify_await_runs.content.infos}}", runKey: "{{input.runKey}}" }
      }),
      toolStep("verify_read_gate", "verify_read_gate", {
        arguments: { fix, gateTimeoutMs: "{{input.gateTimeoutMs}}", pollIntervalMs: "{{input.pollIntervalMs}}" }
      }),
      toolStep("verify_write_result", "verify_write_result", {
        arguments: {
          fix,
          from: "{{input.from}}",
          lanes,
          prs: "{{nodes.verify_open_prs.content.prs}}",
          runs: "{{nodes.verify_await_runs.content.results}}",
          jobs: "{{nodes.verify_collect_jobs.content}}",
          gate: "{{nodes.verify_read_gate.content.gate}}",
          sonarRead: "{{nodes.verify_read_gate.content.sonarRead}}",
          runsDir: "{{input.runsDir}}"
        }
      }),
      outputStep("output", { inputFrom: "nodes.verify_write_result.content" })
    ]
  }).workflow;
}

export interface ResumeVerifierWorkflowOptions {
  runKey: string;
  gh: GitHubClient;
  sonar: SonarClient;
  store: CheckpointStore;
  runsDir?: string;
  onToolStart?: (toolName: string) => void | Promise<void>;
  /** The branch the verification pull requests go to (`--ref`). */
  ref?: string;
}

export interface VerifierOutcome {
  runKey: string;
  outFile: string;
  result: VerificationResult;
}

function toOutcome(runKey: string, ledger: Ledger, result: Parameters<typeof assertRunSucceeded>[0] & { output?: unknown }): VerifierOutcome {
  ledger.append("workflow", "completed", { status: result.status });
  assertRunSucceeded(result, "Verifier");
  const output = result.output as { outFile: string; result: VerificationResult };
  return { runKey, outFile: output.outFile, result: output.result };
}

export async function resumeVerifierWorkflow({
  runKey,
  gh,
  sonar,
  store,
  runsDir = "runs",
  onToolStart,
  ref
}: ResumeVerifierWorkflowOptions): Promise<VerifierOutcome> {
  const checkpoint = store.load(runKey)?.checkpoint;
  if (!checkpoint) {
    throw new Error(`No saved checkpoint found for runKey '${runKey}'`);
  }

  const ledger = new Ledger({ runId: runKey, runsDir });
  ledger.append("workflow", "resumed", { superstep: checkpoint.superstep });

  const toolsList = createVerifierTools({ gh, sonar, ledger, store, onToolStart, ref });
  const runner = createWorkflowRunner({ toolsList, store, runKey, ledger });
  const result = await runner.resume(buildVerifierWorkflow(), { input: checkpoint.state.input }, { checkpoint });

  return toOutcome(runKey, ledger, result);
}

export interface RunVerifierWorkflowOptions extends Partial<VerifierSettings> {
  migrationPath: string;
  from?: string;
  gh: GitHubClient;
  sonar: SonarClient;
  store: CheckpointStore;
  runsDir?: string;
  onToolStart?: (toolName: string) => void | Promise<void>;
  /** The branch the verification pull requests go to (`--ref`). */
  ref?: string;
}

/** Verifies the fix PR of a migration. Running it again for the same fix SHA resumes the saved run. */
export async function runVerifierWorkflow({
  migrationPath,
  from = "ubuntu-24.04",
  pollIntervalMs = 30000,
  settleWindowMs = 90000,
  timeoutMs = 5400000,
  gateTimeoutMs = 1200000,
  gh,
  sonar,
  store,
  runsDir = "runs",
  onToolStart,
  ref
}: RunVerifierWorkflowOptions): Promise<VerifierOutcome> {
  const migration = loadMigrationResult(migrationPath);
  assertRepoAllowed(migration.repo);
  assertImageLabel(from);
  if (from === migration.to) {
    throw new Error(`The old and new images are both '${from}'.`);
  }

  const fixSha = (await readFixPr(gh, migration)).head.sha;
  const runKey = `verify:v1:${migration.repo}:${fixSha}:${from}->${migration.to}`;

  if (store.load(runKey)?.checkpoint) {
    return resumeVerifierWorkflow({ runKey, gh, sonar, store, runsDir, onToolStart, ref });
  }

  const ledger = new Ledger({ runId: runKey, runsDir });
  ledger.append("workflow", "started", { migrationPath, repo: migration.repo, fixSha });

  const toolsList = createVerifierTools({ gh, sonar, ledger, store, onToolStart, ref });
  const runner = createWorkflowRunner({ toolsList, store, runKey, ledger });
  const input: VerifierInput = {
    migrationPath,
    from,
    pollIntervalMs,
    settleWindowMs,
    timeoutMs,
    gateTimeoutMs,
    runKey,
    runsDir
  };
  const result = await runner.run(buildVerifierWorkflow(), { input: { ...input } });

  return toOutcome(runKey, ledger, result);
}
