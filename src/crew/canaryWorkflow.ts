import fs from "node:fs";
import path from "node:path";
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
import { CanaryJobComparison, CanaryResult, JobExecutionResult, classifyVerdict, extractLogExcerpt } from "../canary/canary.js";
import { rewriteRunsOn } from "../canary/rewriteRunsOn.js";
import { assertRepoAllowed } from "../config.js";
import { GitHubClient, PullRequest, RunJob, WorkflowRun } from "../github/gh.js";
import { CheckpointStore, OmegaEvent, omegaCheckpointSaver } from "../store/checkpointStore.js";
import { Ledger } from "../store/ledger.js";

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

export interface RunInfo {
  id: number;
  name: string;
}

export interface SavedRunsData {
  canaryRuns: RunInfo[];
  controlRuns: RunInfo[];
}

export interface CreateCanaryToolsOptions {
  gh: GitHubClient;
  ledger: Ledger;
  store: CheckpointStore;
  onToolStart?: (toolName: string) => void | Promise<void>;
}

export function createCanaryTools({ gh, ledger, store, onToolStart }: CreateCanaryToolsOptions) {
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

      const lanes: Record<string, { branch: string; headSha: string; reused: boolean }> = {};

      const laneSpecs = [
        { lane: "canary", toLabel: to },
        { lane: "control", toLabel: from }
      ];

      for (const spec of laneSpecs) {
        const branchName = `tm/${spec.lane}/${sha7}/${spec.toLabel}`;
        const existingRef = await gh.getRef(repo, branchName);

        if (existingRef) {
          const headCommit = await gh.getCommit(repo, existingRef.object.sha);
          if (headCommit?.parents?.[0]?.sha === baseSha) {
            ledger.append("prepare_branches", "resume.reused", {
              lane: spec.lane,
              branch: branchName,
              headSha: existingRef.object.sha
            });
            lanes[spec.lane] = {
              branch: branchName,
              headSha: existingRef.object.sha,
              reused: true
            };
            continue;
          }
        }

        const baseCommit = await gh.getCommit(repo, baseSha);
        const baseTreeSha = baseCommit?.tree.sha ?? "";
        const workflowFiles = await gh.listWorkflowFiles(repo, baseSha);

        const treeEntries = [];
        for (const file of workflowFiles) {
          const rewritten = rewriteRunsOn(file.content, from, spec.toLabel);
          const blob = await gh.createBlob(repo, rewritten.content);
          treeEntries.push({
            path: file.path,
            mode: "100644",
            type: "blob",
            sha: blob.sha
          });
        }

        const tree = await gh.createTree(repo, baseTreeSha, treeEntries);
        const commitMsg = `[brownout] ${spec.lane} ${spec.toLabel} @ ${sha7}`;
        const commit = await gh.createCommit(repo, commitMsg, tree.sha, [baseSha]);
        await gh.createRef(repo, branchName, commit.sha);

        ledger.append("prepare_branches", "branch.created", {
          lane: spec.lane,
          branch: branchName,
          commitSha: commit.sha
        });

        lanes[spec.lane] = {
          branch: branchName,
          headSha: commit.sha,
          reused: false
        };
      }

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
      const baseRef = String(input.baseRef);
      const sha7 = String(input.sha7);
      const from = String(input.from);
      const to = String(input.to);
      const lanes = input.lanes as Record<string, { branch: string; headSha: string }>;

      ledger.append("open_prs", "started", { repo, baseRef });
      if (onToolStart) await onToolStart("canary_open_prs");

      assertRepoAllowed(repo, ledger);

      const prs: Record<string, { number: number; url: string; reused: boolean }> = {};

      const laneList = [
        { lane: "canary", label: to },
        { lane: "control", label: from }
      ];

      for (const item of laneList) {
        const laneInfo = lanes[item.lane];
        const existingPr = await gh.findOpenPr(repo, laneInfo.branch);

        if (existingPr) {
          ledger.append("open_prs", "resume.reused", {
            lane: item.lane,
            prNumber: existingPr.number,
            prUrl: existingPr.html_url
          });
          prs[item.lane] = {
            number: existingPr.number,
            url: existingPr.html_url,
            reused: true
          };
        } else {
          const title = `[brownout] ${item.lane} ${item.label} @ ${sha7}`;
          const body = `Brownout ${item.lane} test run for ${item.label}.\nChanges only runs-on in workflow files.\nSafe to close.`;
          const newPr = await gh.createDraftPr(repo, title, body, laneInfo.branch, baseRef);

          ledger.append("open_prs", "pr.created", {
            lane: item.lane,
            prNumber: newPr.number,
            prUrl: newPr.html_url
          });
          prs[item.lane] = {
            number: newPr.number,
            url: newPr.html_url,
            reused: false
          };
        }
      }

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

      // Check stored run ids first to be idempotent across crashes/resumes
      const runIdsKey = `${runKey}:runs`;
      let savedRunsData = store.load<SavedRunsData>(runIdsKey);

      if (savedRunsData && savedRunsData.canaryRuns && savedRunsData.controlRuns) {
        ledger.append("await_runs", "resume.reused", { runs: savedRunsData });
      } else {
        const settleStart = Date.now();
        let lastCanaryIds: number[] = [];
        let lastControlIds: number[] = [];
        let lastChangedTime = 0;
        let consecutivePolls = 0;

        let canaryRunsList: WorkflowRun[] = [];
        let controlRunsList: WorkflowRun[] = [];

        while (Date.now() - settleStart < timeoutMs) {
          if (onToolStart && consecutivePolls === 0) {
            await onToolStart("canary_await_runs");
          }

          const canaryAll = await gh.listWorkflowRuns(repo, lanes.canary.headSha);
          const controlAll = await gh.listWorkflowRuns(repo, lanes.control.headSha);

          const canaryFiltered = canaryAll.filter(
            (r) => r.head_sha === lanes.canary.headSha && (!r.event || r.event === "pull_request" || r.event === "push")
          );
          const controlFiltered = controlAll.filter(
            (r) => r.head_sha === lanes.control.headSha && (!r.event || r.event === "pull_request" || r.event === "push")
          );

          const canaryIds = canaryFiltered.map((r) => r.id).sort((a, b) => a - b);
          const controlIds = controlFiltered.map((r) => r.id).sort((a, b) => a - b);

          if (canaryIds.length > 0 && controlIds.length > 0) {
            const canarySame =
              canaryIds.length === lastCanaryIds.length &&
              canaryIds.every((id, idx) => id === lastCanaryIds[idx]);
            const controlSame =
              controlIds.length === lastControlIds.length &&
              controlIds.every((id, idx) => id === lastControlIds[idx]);

            if (canarySame && controlSame) {
              consecutivePolls++;
              const elapsed = Date.now() - lastChangedTime;
              if (elapsed >= settleWindowMs && consecutivePolls >= 2) {
                canaryRunsList = canaryFiltered;
                controlRunsList = controlFiltered;
                break;
              }
            } else {
              lastCanaryIds = canaryIds;
              lastControlIds = controlIds;
              lastChangedTime = Date.now();
              consecutivePolls = 1;
              canaryRunsList = canaryFiltered;
              controlRunsList = controlFiltered;
            }
          } else {
            lastCanaryIds = [];
            lastControlIds = [];
            lastChangedTime = 0;
            consecutivePolls = 0;
          }

          await new Promise((resolve) => setTimeout(resolve, Math.min(pollIntervalMs, 2000)));
        }

        if (canaryRunsList.length === 0 || controlRunsList.length === 0) {
          throw new Error(`Timed out waiting for workflow runs to appear and settle for ${repo}`);
        }

        savedRunsData = {
          canaryRuns: canaryRunsList.map((r) => ({ id: r.id, name: r.name ?? "Workflow" })),
          controlRuns: controlRunsList.map((r) => ({ id: r.id, name: r.name ?? "Workflow" }))
        };

        // Persist run IDs immediately before completion polling!
        store.save(runIdsKey, savedRunsData);
        ledger.append("await_runs", "runs.settled", { runs: savedRunsData });
      }

      if (onToolStart) await onToolStart("canary_await_runs");

      // Now poll for completion of all runs
      const pollStart = Date.now();
      let canaryWorkflowRuns: WorkflowRun[] = [];
      let controlWorkflowRuns: WorkflowRun[] = [];

      while (Date.now() - pollStart < timeoutMs) {
        canaryWorkflowRuns = (
          await Promise.all(savedRunsData.canaryRuns.map((r) => gh.getWorkflowRun(repo, r.id)))
        ).filter((r): r is WorkflowRun => r !== null);

        controlWorkflowRuns = (
          await Promise.all(savedRunsData.controlRuns.map((r) => gh.getWorkflowRun(repo, r.id)))
        ).filter((r): r is WorkflowRun => r !== null);

        const canaryDone =
          canaryWorkflowRuns.length === savedRunsData.canaryRuns.length &&
          canaryWorkflowRuns.every((r) => r.status === "completed");
        const controlDone =
          controlWorkflowRuns.length === savedRunsData.controlRuns.length &&
          controlWorkflowRuns.every((r) => r.status === "completed");

        if (canaryDone && controlDone) {
          break;
        }

        await new Promise((resolve) => setTimeout(resolve, Math.min(pollIntervalMs, 2000)));
      }

      ledger.append("await_runs", "completed", {
        canaryRuns: savedRunsData.canaryRuns,
        controlRuns: savedRunsData.controlRuns,
        canaryStatuses: canaryWorkflowRuns.map((r) => r.status),
        controlStatuses: controlWorkflowRuns.map((r) => r.status)
      });

      return {
        canaryRuns: savedRunsData.canaryRuns,
        controlRuns: savedRunsData.controlRuns,
        canaryRunUrls: canaryWorkflowRuns.map((r) => r.html_url),
        controlRunUrls: controlWorkflowRuns.map((r) => r.html_url)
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

      const safeRunKey = runKey.replace(/[^a-zA-Z0-9._-]/g, "-");
      const logsDir = path.join(".brownout-state", safeRunKey, "logs");

      const processRuns = async (laneName: string, runInfos: RunInfo[]): Promise<JobExecutionResult[]> => {
        const results: JobExecutionResult[] = [];

        for (const runInfo of runInfos) {
          const jobs = await gh.getRunJobs(repo, runInfo.id);

          for (const job of jobs) {
            let durationS = 0;
            if (job.started_at && job.completed_at) {
              durationS = Math.round(
                (new Date(job.completed_at).getTime() - new Date(job.started_at).getTime()) / 1000
              );
            }

            let failedStep: string | undefined;
            let logExcerptPath: string | undefined;

            if (job.conclusion === "failure") {
              const failedStepObj = job.steps?.find((s) => s.conclusion === "failure");
              failedStep = failedStepObj?.name ?? job.name;

              const rawLog = await gh.getJobLog(repo, job.id);
              const excerpt = extractLogExcerpt(rawLog, failedStep);

              if (excerpt) {
                fs.mkdirSync(logsDir, { recursive: true });
                const safeWorkflowName = runInfo.name.replace(/[^a-zA-Z0-9._-]/g, "-");
                const safeJobName = job.name.replace(/[^a-zA-Z0-9._-]/g, "-");
                logExcerptPath = path.join(logsDir, `${laneName}-${safeWorkflowName}-${safeJobName}.log`);
                fs.writeFileSync(logExcerptPath, excerpt, "utf8");
              }
            }

            results.push({
              workflowName: runInfo.name,
              name: job.name,
              conclusion: job.conclusion,
              durationS,
              url: job.html_url,
              failedStep,
              logExcerptPath
            });
          }
        }
        return results;
      };

      const canaryJobs = await processRuns("canary", canaryRunInfos);
      const controlJobs = await processRuns("control", controlRunInfos);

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
      const outFile = path.join(outDir, `canary-${sanitizedRepo}-${sha7}.json`);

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
}

export async function runCanaryWorkflow({
  repo,
  to,
  from = "ubuntu-24.04",
  baseRef = "main",
  pollIntervalMs = 30000,
  settleWindowMs = 90000,
  timeoutMs = 5400000,
  gh,
  store,
  runKey,
  runsDir = "runs",
  onToolStart
}: RunCanaryWorkflowOptions) {
  assertRepoAllowed(repo);

  const baseSha = await gh.resolveRef(repo, baseRef);
  const sha7 = baseSha.slice(0, 7);

  const actualRunKey = runKey ?? `canary:v2:${repo}:${sha7}:${from}->${to}`;
  const ledger = new Ledger({ runId: actualRunKey, runsDir });
  ledger.append("workflow", "started", { repo, baseRef, from, to, baseSha });

  const toolsList = createCanaryTools({ gh, ledger, store, onToolStart });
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

  ledger.append("workflow", "completed", { status: result.status });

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
}

export async function resumeCanaryWorkflow({
  runKey,
  gh,
  store,
  runsDir = "runs",
  onToolStart
}: ResumeCanaryWorkflowOptions) {
  const savedData = store.load(runKey);
  if (!savedData || !savedData.checkpoint) {
    throw new Error(`No saved checkpoint found for runKey '${runKey}'`);
  }

  const ledger = new Ledger({ runId: runKey, runsDir });
  ledger.append("workflow", "resumed", { superstep: savedData.checkpoint.superstep });

  const toolsList = createCanaryTools({ gh, ledger, store, onToolStart });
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
  const workflow = buildCanaryWorkflow();

  const result = await runner.resume(
    workflow,
    { input: savedData.checkpoint.state.input },
    { checkpoint: savedData.checkpoint }
  );

  ledger.append("workflow", "completed", { status: result.status });

  return {
    runKey,
    status: result.status,
    result: result.output as unknown as CanaryResult
  };
}
