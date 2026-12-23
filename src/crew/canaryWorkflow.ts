import fs from "node:fs";
import path from "node:path";
import {
  JsonObject,
  defineWorkflow,
  inputStep,
  outputStep,
  tool,
  toolStep
} from "@future-agi/omega-core";
import { CanaryJobComparison, CanaryResult, JobExecutionResult, classifyVerdict } from "../canary/canary.js";
import { assertRepoAllowed, resolveBaseRef } from "../config.js";
import { GitHubClient } from "../github/gh.js";
import { CheckpointStore } from "../store/checkpointStore.js";
import { Ledger } from "../store/ledger.js";
import { RunInfo, awaitLaneRuns, collectLaneJobs, openLanePrs, prepareLaneBranches } from "./laneRuns.js";
import { assertRunSucceeded, createWorkflowRunner } from "./omegaRunner.js";

export interface CanaryWorkflowInput {
  repo: string;
  baseRef: string;
  from: string;
  to: string;
  pollIntervalMs: number;
  settleWindowMs: number;
  timeoutMs: number;
  runKey: string;
  runsDir: string;
}

export type { RunInfo } from "./laneRuns.js";

export interface SavedRunsData {
  canaryRuns: RunInfo[];
  controlRuns: RunInfo[];
}

/** Lane branches and pull requests of their own, apart from the ones every run on the same commit shares. */
export interface CanaryLanes {
  /** Part of the branch names, the commit messages and the result file name. */
  tag: string;
  /** Branch the pull requests are opened against, instead of `baseRef`. */
  prBase: string;
}

export interface CreateCanaryToolsOptions {
  gh: GitHubClient;
  ledger: Ledger;
  store: CheckpointStore;
  onToolStart?: (toolName: string) => void | Promise<void>;
  lanes?: CanaryLanes;
}

export function createCanaryTools({ gh, ledger, store, onToolStart, lanes: own }: CreateCanaryToolsOptions) {
  const branchPart = own ? `${own.tag}/` : "";
  const nameSuffix = own ? ` (${own.tag})` : "";
  const resolveBase = tool({
    name: "canary_resolve_base",
    description: "Resolve baseRef to a 40-character commit SHA",
    inputSchema: { repo: "string", baseRef: "string" },
    execute: async (input: Record<string, unknown>) => {
      const repo = String(input.repo);
      const baseRef = String(input.baseRef);
      ledger.append("resolve_base", "started", { repo, baseRef });
      if (onToolStart) await onToolStart("canary_resolve_base");

      assertRepoAllowed(repo, ledger);

      const baseSha = await gh.resolveRef(repo, baseRef);
      const sha7 = baseSha.slice(0, 7);
      ledger.append("resolve_base", "completed", { repo, baseRef, baseSha, sha7 });
      return { baseSha, sha7 } as unknown as JsonObject;
    }
  });

  const prepareBranches = tool({
    name: "canary_prepare_branches",
    description: "Create or reuse single-commit branches for canary and control lanes",
    inputSchema: { repo: "string", baseSha: "string", sha7: "string", from: "string", to: "string" },
    execute: async (input: Record<string, unknown>) => {
      const repo = String(input.repo);
      const baseSha = String(input.baseSha);
      const sha7 = String(input.sha7);
      const from = String(input.from);
      const to = String(input.to);

      ledger.append("prepare_branches", "started", { repo, baseSha, from, to });
      if (onToolStart) await onToolStart("canary_prepare_branches");

      assertRepoAllowed(repo, ledger);

      const specs = [
        { lane: "canary", toLabel: to },
        { lane: "control", toLabel: from }
      ].map(({ lane, toLabel }) => ({
        lane,
        toLabel,
        branch: `tm/${lane}/${sha7}/${branchPart}${toLabel}`,
        commitMessage: `[brownout] ${lane} ${toLabel} @ ${sha7}${nameSuffix}`
      }));

      const lanes = await prepareLaneBranches({ gh, ledger, repo, parentSha: baseSha, from, specs });

      ledger.append("prepare_branches", "completed", { lanes });
      return { lanes } as unknown as JsonObject;
    }
  });

  const openPrs = tool({
    name: "canary_open_prs",
    description: "Open or reuse draft PRs for canary and control branches",
    inputSchema: {
      repo: "string",
      baseRef: "string",
      sha7: "string",
      from: "string",
      to: "string",
      lanes: "object"
    },
    execute: async (input: Record<string, unknown>) => {
      const repo = String(input.repo);
      const baseRef = own?.prBase ?? String(input.baseRef);
      const sha7 = String(input.sha7);
      const from = String(input.from);
      const to = String(input.to);
      const lanes = input.lanes as Record<string, { branch: string; headSha: string }>;

      ledger.append("open_prs", "started", { repo, baseRef });
      if (onToolStart) await onToolStart("canary_open_prs");

      assertRepoAllowed(repo, ledger);

      const specs = [
        { lane: "canary", label: to },
        { lane: "control", label: from }
      ].map(({ lane, label }) => ({
        lane,
        branch: lanes[lane].branch,
        title: `[brownout] ${lane} ${label} @ ${sha7}`,
        body: `Brownout ${lane} test run for ${label}.\nChanges only runs-on in workflow files.\nSafe to close.`
      }));

      const prs = await openLanePrs({ gh, ledger, repo, baseRef, specs });

      ledger.append("open_prs", "completed", { prs });
      return { prs } as unknown as JsonObject;
    }
  });

  const awaitRuns = tool({
    name: "canary_await_runs",
    description: "Poll workflow runs for canary and control commits until completion",
    inputSchema: {
      repo: "string",
      sha7: "string",
      from: "string",
      to: "string",
      lanes: "object",
      pollIntervalMs: "number",
      settleWindowMs: "number",
      timeoutMs: "number",
      runKey: "string"
    },
    execute: async (input: Record<string, unknown>) => {
      const repo = String(input.repo);
      const runKey = String(input.runKey);
      let pollIntervalMs = Number(input.pollIntervalMs);
      if (Number.isNaN(pollIntervalMs) || pollIntervalMs <= 0) pollIntervalMs = 30000;

      let settleWindowMs = Number(input.settleWindowMs);
      if (Number.isNaN(settleWindowMs) || settleWindowMs < 0) settleWindowMs = 90000;

      let timeoutMs = Number(input.timeoutMs);
      if (Number.isNaN(timeoutMs) || timeoutMs <= 0) timeoutMs = 5400000;
      const lanes = input.lanes as Record<string, { branch: string; headSha: string }>;

      ledger.append("await_runs", "started", { repo, runKey });

      assertRepoAllowed(repo, ledger);

      const { runs, completed } = await awaitLaneRuns({
        gh,
        ledger,
        store,
        repo,
        runKey,
        heads: { canary: lanes.canary.headSha, control: lanes.control.headSha },
        pollIntervalMs,
        settleWindowMs,
        timeoutMs,
        onPoll: onToolStart ? () => onToolStart("canary_await_runs") : undefined
      });

      ledger.append("await_runs", "completed", {
        canaryRuns: runs.canary,
        controlRuns: runs.control,
        canaryStatuses: completed.canary.map((r) => r.status),
        controlStatuses: completed.control.map((r) => r.status)
      });

      return {
        canaryRuns: runs.canary,
        controlRuns: runs.control,
        canaryRunUrls: completed.canary.map((r) => r.html_url),
        controlRunUrls: completed.control.map((r) => r.html_url)
      } as unknown as JsonObject;
    }
  });

  const collectResults = tool({
    name: "canary_collect_results",
    description: "Collect per-job results and failure log excerpts across all workflow runs",
    inputSchema: {
      repo: "string",
      canaryRuns: "array",
      controlRuns: "array",
      runKey: "string"
    },
    execute: async (input: Record<string, unknown>) => {
      const repo = String(input.repo);
      const canaryRunInfos = (input.canaryRuns as RunInfo[]) ?? [];
      const controlRunInfos = (input.controlRuns as RunInfo[]) ?? [];
      const runKey = String(input.runKey);

      ledger.append("collect_results", "started", { canaryRunInfos, controlRunInfos });
      if (onToolStart) await onToolStart("canary_collect_results");

      assertRepoAllowed(repo, ledger);

      const canaryJobs = await collectLaneJobs({ gh, repo, runKey, laneName: "canary", runInfos: canaryRunInfos });
      const controlJobs = await collectLaneJobs({ gh, repo, runKey, laneName: "control", runInfos: controlRunInfos });

      ledger.append("collect_results", "completed", {
        canaryJobCount: canaryJobs.length,
        controlJobCount: controlJobs.length
      });

      return { canaryJobs, controlJobs } as unknown as JsonObject;
    }
  });

  const canaryVerdict = tool({
    name: "canary_verdict",
    description: "Classify job verdicts and write canary result JSON",
    inputSchema: {
      repo: "string",
      baseSha: "string",
      sha7: "string",
      from: "string",
      to: "string",
      prs: "object",
      runs: "object",
      canaryJobs: "array",
      controlJobs: "array",
      runsDir: "string"
    },
    execute: async (input: Record<string, unknown>) => {
      const repo = String(input.repo);
      const baseSha = String(input.baseSha);
      const sha7 = String(input.sha7);
      const from = String(input.from);
      const to = String(input.to);
      const prs = input.prs as { canary?: { url: string }; control?: { url: string } };
      const runs = input.runs as { canaryRunUrls?: string[]; controlRunUrls?: string[]; canaryRunUrl?: string; controlRunUrl?: string };
      const canaryJobs = (input.canaryJobs ?? []) as JobExecutionResult[];
      const controlJobs = (input.controlJobs ?? []) as JobExecutionResult[];
      const runsDir = String(input.runsDir || "runs");

      ledger.append("verdict", "started", { repo, sha7 });
      if (onToolStart) await onToolStart("canary_verdict");

      assertRepoAllowed(repo, ledger);

      // Match jobs between lanes by (workflowName, name)
      const jobKeys = Array.from(
        new Set([
          ...canaryJobs.map((j) => `${j.workflowName}:::${j.name}`),
          ...controlJobs.map((j) => `${j.workflowName}:::${j.name}`)
        ])
      );

      const jobComparisons: CanaryJobComparison[] = [];

      for (const key of jobKeys) {
        const [workflowName, name] = key.split(":::");
        const canaryJob = canaryJobs.find((j) => j.workflowName === workflowName && j.name === name) ?? null;
        const controlJob = controlJobs.find((j) => j.workflowName === workflowName && j.name === name) ?? null;

        const verdict = classifyVerdict(
          controlJob?.conclusion ?? null,
          canaryJob?.conclusion ?? null,
          controlJob !== null,
          canaryJob !== null
        );

        jobComparisons.push({
          workflowName,
          name,
          verdict,
          canary: canaryJob,
          control: controlJob
        });
      }

      const canaryResult: CanaryResult = {
        repo,
        baseSha,
        sha7,
        from,
        to,
        timestamp: new Date().toISOString(),
        canaryPrUrl: prs?.canary?.url,
        controlPrUrl: prs?.control?.url,
        canaryRunUrl: runs?.canaryRunUrls?.[0] ?? runs?.canaryRunUrl,
        controlRunUrl: runs?.controlRunUrls?.[0] ?? runs?.controlRunUrl,
        jobs: jobComparisons
      };

      const dateStr = new Date().toISOString().slice(0, 10);
      const sanitizedRepo = repo.replace(/[^a-zA-Z0-9._-]/g, "-");
      const outDir = path.join(runsDir, dateStr);
      fs.mkdirSync(outDir, { recursive: true });
      const outFile = path.join(outDir, `canary-${sanitizedRepo}-${sha7}${own ? `-${own.tag}` : ""}.json`);

      fs.writeFileSync(outFile, JSON.stringify(canaryResult, null, 2), "utf8");

      ledger.append("verdict", "completed", {
        outFile,
        jobCount: jobComparisons.length,
        verdicts: jobComparisons.map((j) => ({ job: `${j.workflowName} / ${j.name}`, verdict: j.verdict }))
      });

      return canaryResult as unknown as JsonObject;
    }
  });

  return [resolveBase, prepareBranches, openPrs, awaitRuns, collectResults, canaryVerdict];
}

export function buildCanaryWorkflow() {
  return defineWorkflow({
    id: "canary-workflow",
    name: "Canary Workflow",
    steps: [
      inputStep(),
      toolStep("canary_resolve_base", "canary_resolve_base", {
        arguments: { repo: "{{input.repo}}", baseRef: "{{input.baseRef}}" }
      }),
      toolStep("canary_prepare_branches", "canary_prepare_branches", {
        arguments: {
          repo: "{{input.repo}}",
          baseSha: "{{nodes.canary_resolve_base.content.baseSha}}",
          sha7: "{{nodes.canary_resolve_base.content.sha7}}",
          from: "{{input.from}}",
          to: "{{input.to}}"
        }
      }),
      toolStep("canary_open_prs", "canary_open_prs", {
        arguments: {
          repo: "{{input.repo}}",
          baseRef: "{{input.baseRef}}",
          sha7: "{{nodes.canary_resolve_base.content.sha7}}",
          from: "{{input.from}}",
          to: "{{input.to}}",
          lanes: "{{nodes.canary_prepare_branches.content.lanes}}"
        }
      }),
      toolStep("canary_await_runs", "canary_await_runs", {
        arguments: {
          repo: "{{input.repo}}",
          sha7: "{{nodes.canary_resolve_base.content.sha7}}",
          from: "{{input.from}}",
          to: "{{input.to}}",
          lanes: "{{nodes.canary_prepare_branches.content.lanes}}",
          pollIntervalMs: "{{input.pollIntervalMs}}",
          settleWindowMs: "{{input.settleWindowMs}}",
          timeoutMs: "{{input.timeoutMs}}",
          runKey: "{{input.runKey}}"
        }
      }),
      toolStep("canary_collect_results", "canary_collect_results", {
        arguments: {
          repo: "{{input.repo}}",
          canaryRuns: "{{nodes.canary_await_runs.content.canaryRuns}}",
          controlRuns: "{{nodes.canary_await_runs.content.controlRuns}}",
          runKey: "{{input.runKey}}"
        }
      }),
      toolStep("canary_verdict", "canary_verdict", {
        arguments: {
          repo: "{{input.repo}}",
          baseSha: "{{nodes.canary_resolve_base.content.baseSha}}",
          sha7: "{{nodes.canary_resolve_base.content.sha7}}",
          from: "{{input.from}}",
          to: "{{input.to}}",
          prs: "{{nodes.canary_open_prs.content.prs}}",
          runs: "{{nodes.canary_await_runs.content}}",
          canaryJobs: "{{nodes.canary_collect_results.content.canaryJobs}}",
          controlJobs: "{{nodes.canary_collect_results.content.controlJobs}}",
          runsDir: "{{input.runsDir}}"
        }
      }),
      outputStep("output", { inputFrom: "nodes.canary_verdict.content" })
    ]
  }).workflow;
}

export interface RunCanaryWorkflowOptions {
  repo: string;
  to: string;
  from?: string;
  baseRef?: string;
  pollIntervalMs?: number;
  settleWindowMs?: number;
  timeoutMs?: number;
  gh: GitHubClient;
  store: CheckpointStore;
  runKey?: string;
  runsDir?: string;
  onToolStart?: (toolName: string) => void | Promise<void>;
  lanes?: CanaryLanes;
}

export async function runCanaryWorkflow({
  repo,
  to,
  from = "ubuntu-24.04",
  baseRef: givenBaseRef,
  pollIntervalMs = 30000,
  settleWindowMs = 90000,
  timeoutMs = 5400000,
  gh,
  store,
  runKey,
  runsDir = "runs",
  onToolStart,
  lanes
}: RunCanaryWorkflowOptions) {
  assertRepoAllowed(repo, undefined, undefined, givenBaseRef);

  const baseRef = await resolveBaseRef(repo, givenBaseRef, () => gh.getDefaultBranch(repo));
  const baseSha = await gh.resolveRef(repo, baseRef);
  const sha7 = baseSha.slice(0, 7);

  const actualRunKey = runKey ?? `canary:v2:${repo}:${sha7}:${from}->${to}`;
  const ledger = new Ledger({ runId: actualRunKey, runsDir });
  ledger.append("workflow", "started", { repo, baseRef, from, to, baseSha });

  const toolsList = createCanaryTools({ gh, ledger, store, onToolStart, lanes });
  const runner = createWorkflowRunner({ toolsList, store, runKey: actualRunKey, ledger });
  const workflow = buildCanaryWorkflow();

  const result = await runner.run(workflow, {
    input: {
      repo,
      baseRef,
      from,
      to,
      pollIntervalMs,
      settleWindowMs,
      timeoutMs,
      runKey: actualRunKey,
      runsDir
    }
  });

  ledger.append("workflow", "completed", { status: result.status });
  assertRunSucceeded(result, "Canary");

  return {
    runKey: actualRunKey,
    status: result.status,
    result: result.output as unknown as CanaryResult
  };
}

export interface ResumeCanaryWorkflowOptions {
  runKey: string;
  gh: GitHubClient;
  store: CheckpointStore;
  runsDir?: string;
  onToolStart?: (toolName: string) => void | Promise<void>;
  /** The same as the run that saved the checkpoint. */
  lanes?: CanaryLanes;
}

export async function resumeCanaryWorkflow({
  runKey,
  gh,
  store,
  runsDir = "runs",
  onToolStart,
  lanes
}: ResumeCanaryWorkflowOptions) {
  const savedData = store.load(runKey);
  if (!savedData || !savedData.checkpoint) {
    throw new Error(`No saved checkpoint found for runKey '${runKey}'`);
  }

  const ledger = new Ledger({ runId: runKey, runsDir });
  ledger.append("workflow", "resumed", { superstep: savedData.checkpoint.superstep });

  const toolsList = createCanaryTools({ gh, ledger, store, onToolStart, lanes });
  const runner = createWorkflowRunner({ toolsList, store, runKey, ledger });
  const workflow = buildCanaryWorkflow();

  const result = await runner.resume(
    workflow,
    { input: savedData.checkpoint.state.input },
    { checkpoint: savedData.checkpoint }
  );

  ledger.append("workflow", "completed", { status: result.status });
  assertRunSucceeded(result, "Canary");

  return {
    runKey,
    status: result.status,
    result: result.output as unknown as CanaryResult
  };
}
