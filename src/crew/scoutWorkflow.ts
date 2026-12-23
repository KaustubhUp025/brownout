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
import { resolveBaseRef } from "../config.js";
import { GitHubClient, WorkflowFile } from "../github/gh.js";
import { parseWorkflows } from "../scout/parseWorkflows.js";
import { ImageShiftManifest, ScoredJob, scoreJobRisk, sortScoredJobs } from "../scout/scoreRisk.js";
import { CheckpointStore, OmegaEvent, omegaCheckpointSaver } from "../store/checkpointStore.js";
import { Ledger } from "../store/ledger.js";
import { createWorkflowRunner } from "./omegaRunner.js";
import { portablePath } from "../util/localPaths.js";

export interface ScoutWorkflowInput {
  repo: string;
  ref: string;
  manifestPath: string;
}

export interface CreateScoutToolsOptions {
  gh: GitHubClient;
  ledger: Ledger;
  onToolStart?: (toolName: string) => void | Promise<void>;
}

export function createScoutTools({ gh, ledger, onToolStart }: CreateScoutToolsOptions) {
  const fetchWorkflows = tool({
    name: "fetch_workflows",
    description: "Fetch all GitHub Actions workflow files for a repository",
    inputSchema: { repo: "string", ref: "string" },
    execute: async (input: Record<string, unknown>) => {
      const repo = String(input.repo);
      const ref = String(input.ref);
      ledger.append("fetch_workflows", "started", { repo, ref });
      if (onToolStart) {
        await onToolStart("fetch_workflows");
      }
      const files = await gh.listWorkflowFiles(repo, ref);
      ledger.append("fetch_workflows", "completed", { fileCount: files.length });
      return { files } as unknown as JsonObject;
    }
  });

  const loadManifest = tool({
    name: "load_manifest",
    description: "Load image shift manifest from JSON file",
    inputSchema: { manifestPath: "string" },
    execute: async (input: Record<string, unknown>) => {
      const manifestPath = String(input.manifestPath);
      ledger.append("load_manifest", "started", { manifestPath });
      if (onToolStart) {
        await onToolStart("load_manifest");
      }
      const raw = fs.readFileSync(manifestPath, "utf8");
      const manifest = JSON.parse(raw) as ImageShiftManifest;
      ledger.append("load_manifest", "completed", { from: manifest.from, to: manifest.to, changesCount: manifest.changes.length });
      return { manifest } as unknown as JsonObject;
    }
  });

  const scoreJobs = tool({
    name: "score_jobs",
    description: "Parse workflows and score job risk against manifest",
    inputSchema: { files: "array", manifest: "object" },
    execute: async (input: Record<string, unknown>) => {
      const files = input.files as WorkflowFile[] | undefined;
      const manifest = input.manifest as ImageShiftManifest;
      ledger.append("score_jobs", "started", { fileCount: Array.isArray(files) ? files.length : 0 });
      if (onToolStart) {
        await onToolStart("score_jobs");
      }
      const parsedWorkflows = parseWorkflows(Array.isArray(files) ? files : [], ledger);
      const scoredJobs: ScoredJob[] = [];
      for (const workflow of parsedWorkflows) {
        for (const job of workflow.jobs) {
          scoredJobs.push(scoreJobRisk(job, manifest));
        }
      }
      const sorted = sortScoredJobs(scoredJobs);
      ledger.append("score_jobs", "completed", {
        totalJobs: sorted.length,
        highRisk: sorted.filter((j) => j.risk === "high").length
      });
      return { scoredJobs: sorted } as unknown as JsonObject;
    }
  });

  return [fetchWorkflows, loadManifest, scoreJobs];
}

export function buildScoutWorkflow() {
  return defineWorkflow({
    id: "scout-workflow",
    name: "Scout Workflow",
    steps: [
      inputStep(),
      toolStep("fetch_workflows", "fetch_workflows", {
        arguments: { repo: "{{input.repo}}", ref: "{{input.ref}}" }
      }),
      toolStep("load_manifest", "load_manifest", {
        arguments: { manifestPath: "{{input.manifestPath}}" }
      }),
      toolStep("score_jobs", "score_jobs", {
        arguments: {
          files: "{{nodes.fetch_workflows.content.files}}",
          manifest: "{{nodes.load_manifest.content.manifest}}"
        }
      }),
      outputStep("output", { inputFrom: "nodes.score_jobs.content" })
    ]
  }).workflow;
}

export interface RunScoutWorkflowOptions {
  repo: string;
  ref?: string;
  manifestPath?: string;
  gh: GitHubClient;
  store: CheckpointStore;
  runId?: string;
  runsDir?: string;
  onToolStart?: (toolName: string) => void | Promise<void>;
}

function extractScoredJobs(output: unknown): ScoredJob[] {
  if (Array.isArray(output)) {
    return output as ScoredJob[];
  }
  if (output && typeof output === "object" && "scoredJobs" in output && Array.isArray((output as { scoredJobs: unknown }).scoredJobs)) {
    return (output as { scoredJobs: ScoredJob[] }).scoredJobs;
  }
  return [];
}

/** Throws the reason of a workflow that did not succeed, so that a failure is never an empty result. */
function assertScoutSucceeded(result: { status: string; statusReason?: string; steps?: ReadonlyArray<{ status: string; nodeId: string; error?: string }> }): void {
  if (result.status === "succeeded") return;
  const failed = result.steps?.find((s) => s.status === "failed");
  const reason = failed ? `step ${failed.nodeId}: ${failed.error ?? "unknown error"}` : (result.statusReason ?? "unknown failure");
  throw new Error(`workflow ${result.status}: ${reason}`);
}

export async function runScoutWorkflow({
  repo,
  ref: givenRef,
  manifestPath = "data/image-shifts/ubuntu-24.04_to_ubuntu-26.04.json",
  gh,
  store,
  runId,
  runsDir = "runs",
  onToolStart
}: RunScoutWorkflowOptions) {
  const ref = await resolveBaseRef(repo, givenRef, () => gh.getDefaultBranch(repo));
  const actualRunId = runId ?? `scout-${Date.now()}`;
  const ledger = new Ledger({ runId: actualRunId, runsDir });
  ledger.append("workflow", "started", { repo, ref, manifestPath });

  const toolsList = createScoutTools({ gh, ledger, onToolStart });
  const runner = createWorkflowRunner({ toolsList, store, runKey: actualRunId, ledger });
  const workflow = buildScoutWorkflow();

  const result = await runner.run(workflow, {
    input: { repo, ref, manifestPath }
  });

  ledger.append("workflow", "completed", { status: result.status });
  assertScoutSucceeded(result);
  const scoredJobs = extractScoredJobs(result.output);

  return {
    runId: actualRunId,
    runKey: actualRunId,
    status: result.status,
    scoredJobs,
    result
  };
}

export interface ScoutResultFile {
  repo: string;
  ref: string;
  manifestPath: string;
  runId: string;
  jobs: ScoredJob[];
}

/** Writes `scout-<repo>.json` under the day's runs folder and returns its path. */
export function writeScoutResult(runsDir: string, { repo, ref, manifestPath, runId, jobs }: ScoutResultFile): string {
  const scoutedAt = new Date().toISOString();
  const outDir = path.join(runsDir, scoutedAt.slice(0, 10));
  fs.mkdirSync(outDir, { recursive: true });
  const outFile = path.join(outDir, `scout-${repo.replace(/[^a-zA-Z0-9._-]/g, "-")}.json`);
  const data = { repo, ref, manifestPath: portablePath(manifestPath), runId, scoutedAt, jobs };
  fs.writeFileSync(outFile, JSON.stringify(data, null, 2), "utf8");
  return outFile;
}

export interface ResumeScoutWorkflowOptions {
  runId: string;
  gh: GitHubClient;
  store: CheckpointStore;
  runsDir?: string;
  onToolStart?: (toolName: string) => void | Promise<void>;
}

export async function resumeScoutWorkflow({
  runId,
  gh,
  store,
  runsDir = "runs",
  onToolStart
}: ResumeScoutWorkflowOptions) {
  const savedData = store.load(runId);
  if (!savedData || !savedData.checkpoint) {
    throw new Error(`No saved checkpoint found for runId '${runId}'`);
  }

  const ledger = new Ledger({ runId, runsDir });
  ledger.append("workflow", "resumed", { superstep: savedData.checkpoint.superstep });

  const toolsList = createScoutTools({ gh, ledger, onToolStart });
  const runner = createWorkflowRunner({ toolsList, store, runKey: runId, ledger });
  const workflow = buildScoutWorkflow();

  const result = await runner.resume(
    workflow,
    { input: savedData.checkpoint.state.input },
    { checkpoint: savedData.checkpoint }
  );

  ledger.append("workflow", "completed", { status: result.status });
  assertScoutSucceeded(result);
  const scoredJobs = extractScoredJobs(result.output);

  return {
    runId,
    runKey: runId,
    status: result.status,
    scoredJobs,
    result
  };
}
