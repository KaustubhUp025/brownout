// Branch, pull request, polling and job collection steps shared by the canary and verifier workflows.
import fs from "node:fs";
import path from "node:path";
import { JobExecutionResult, extractLogExcerpt } from "../canary/canary.js";
import { rewriteRunsOn } from "../canary/rewriteRunsOn.js";
import { GitHubClient, RunJob, WorkflowFile, WorkflowRun } from "../github/gh.js";
import { CheckpointStore } from "../store/checkpointStore.js";
import { Ledger } from "../store/ledger.js";

export interface RunInfo {
  id: number;
  name: string;
}

export interface LaneBranch {
  branch: string;
  headSha: string;
  reused: boolean;
}

export interface LanePr {
  number: number;
  url: string;
  reused: boolean;
}

export interface LaneBranchSpec {
  lane: string;
  branch: string;
  toLabel: string;
  commitMessage: string;
}

export interface LanePrSpec {
  lane: string;
  branch: string;
  title: string;
  body: string;
}

export interface PrepareLaneBranchesOptions {
  gh: GitHubClient;
  ledger: Ledger;
  repo: string;
  /** Commit each lane branch sits on top of. */
  parentSha: string;
  /** Runner label being replaced in `runs-on`. */
  from: string;
  specs: LaneBranchSpec[];
  /** Also check that a reused branch differs from its parent only in `runs-on`. */
  verifyReused?: boolean;
}

function rewriteWorkflows(files: WorkflowFile[], from: string, toLabel: string) {
  return files.map((file) => ({ path: file.path, content: rewriteRunsOn(file.content, from, toLabel).content }));
}

async function assertOnlyRunsOnChanged(
  options: PrepareLaneBranchesOptions,
  spec: LaneBranchSpec,
  headSha: string
): Promise<void> {
  const { gh, repo, parentSha, from } = options;
  const expected = rewriteWorkflows(await gh.listWorkflowFiles(repo, parentSha), from, spec.toLabel);
  const workflowPaths = new Set(expected.map((f) => f.path));
  const comparison = await gh.compareCommits(repo, parentSha, headSha);
  let matches = !comparison.truncated && comparison.files.every((f) => workflowPaths.has(f.filename));

  for (const file of expected) {
    matches = matches && (await gh.readFile(repo, headSha, file.path)) === file.content;
  }
  if (!matches) {
    throw new Error(`Existing branch '${spec.branch}' changes more than runs-on. Delete it and run again.`);
  }
}

async function createLaneBranch(options: PrepareLaneBranchesOptions, spec: LaneBranchSpec): Promise<string> {
  const { gh, repo, parentSha, from } = options;
  const parent = await gh.getCommit(repo, parentSha);
  if (!parent) {
    throw new Error(`Commit ${parentSha} not found in ${repo}`);
  }

  const treeEntries = [];
  for (const file of rewriteWorkflows(await gh.listWorkflowFiles(repo, parentSha), from, spec.toLabel)) {
    const blob = await gh.createBlob(repo, file.content);
    treeEntries.push({ path: file.path, mode: "100644", type: "blob", sha: blob.sha });
  }

  const tree = await gh.createTree(repo, parent.tree.sha, treeEntries);
  const commit = await gh.createCommit(repo, spec.commitMessage, tree.sha, [parentSha]);
  await gh.createRef(repo, spec.branch, commit.sha);
  return commit.sha;
}

/** Creates one single-commit branch per lane, or reuses the branch left by an earlier run. */
export async function prepareLaneBranches(options: PrepareLaneBranchesOptions): Promise<Record<string, LaneBranch>> {
  const { gh, ledger, repo, parentSha, specs } = options;
  const lanes: Record<string, LaneBranch> = {};

  for (const spec of specs) {
    const existingRef = await gh.getRef(repo, spec.branch);

    if (existingRef) {
      const headSha = existingRef.object.sha;
      const headCommit = await gh.getCommit(repo, headSha);
      if (headCommit?.parents?.[0]?.sha === parentSha) {
        if (options.verifyReused) {
          await assertOnlyRunsOnChanged(options, spec, headSha);
        }
        ledger.append("prepare_branches", "resume.reused", { lane: spec.lane, branch: spec.branch, headSha });
        lanes[spec.lane] = { branch: spec.branch, headSha, reused: true };
        continue;
      }
    }

    const commitSha = await createLaneBranch(options, spec);
    ledger.append("prepare_branches", "branch.created", { lane: spec.lane, branch: spec.branch, commitSha });
    lanes[spec.lane] = { branch: spec.branch, headSha: commitSha, reused: false };
  }

  return lanes;
}

export interface OpenLanePrsOptions {
  gh: GitHubClient;
  ledger: Ledger;
  repo: string;
  baseRef: string;
  specs: LanePrSpec[];
}

/** Opens one draft PR per lane, or reuses the open one. */
export async function openLanePrs({ gh, ledger, repo, baseRef, specs }: OpenLanePrsOptions): Promise<Record<string, LanePr>> {
  const prs: Record<string, LanePr> = {};

  for (const spec of specs) {
    const existingPr = await gh.findOpenPr(repo, spec.branch);
    const pr = existingPr ?? (await gh.createDraftPr(repo, spec.title, spec.body, spec.branch, baseRef));

    ledger.append("open_prs", existingPr ? "resume.reused" : "pr.created", {
      lane: spec.lane,
      prNumber: pr.number,
      prUrl: pr.html_url
    });
    prs[spec.lane] = { number: pr.number, url: pr.html_url, reused: existingPr !== null };
  }

  return prs;
}

export interface AwaitLaneRunsOptions {
  gh: GitHubClient;
  ledger: Ledger;
  store: CheckpointStore;
  repo: string;
  runKey: string;
  /** Head commit of each lane, in the order the lanes are polled. */
  heads: Record<string, string>;
  pollIntervalMs: number;
  settleWindowMs: number;
  timeoutMs: number;
  onPoll?: () => void | Promise<void>;
}

export interface LaneRunsResult {
  runs: Record<string, RunInfo[]>;
  completed: Record<string, WorkflowRun[]>;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function listLaneRuns(gh: GitHubClient, repo: string, headSha: string): Promise<WorkflowRun[]> {
  const all = await gh.listWorkflowRuns(repo, headSha);
  return all.filter((r) => r.head_sha === headSha && (!r.event || r.event === "pull_request" || r.event === "push"));
}

/** Waits until every lane has runs and the set of run ids has stopped changing. */
async function settleRuns(options: AwaitLaneRunsOptions): Promise<Record<string, RunInfo[]>> {
  const { gh, repo, heads, pollIntervalMs, settleWindowMs, timeoutMs, onPoll } = options;
  const start = Date.now();
  let lastIds = "";
  let lastChangedTime = 0;
  let consecutivePolls = 0;

  while (Date.now() - start < timeoutMs) {
    if (onPoll && consecutivePolls === 0) {
      await onPoll();
    }

    const found: Array<[string, WorkflowRun[]]> = [];
    for (const [lane, headSha] of Object.entries(heads)) {
      found.push([lane, await listLaneRuns(gh, repo, headSha)]);
    }

    if (found.every(([, runs]) => runs.length > 0)) {
      const ids = JSON.stringify(found.map(([, runs]) => runs.map((r) => r.id).sort((a, b) => a - b)));
      if (ids === lastIds) {
        consecutivePolls++;
        if (Date.now() - lastChangedTime >= settleWindowMs && consecutivePolls >= 2) {
          return Object.fromEntries(
            found.map(([lane, runs]) => [lane, runs.map((r) => ({ id: r.id, name: r.name ?? "Workflow" }))])
          );
        }
      } else {
        lastIds = ids;
        lastChangedTime = Date.now();
        consecutivePolls = 1;
      }
    } else {
      lastIds = "";
      lastChangedTime = 0;
      consecutivePolls = 0;
    }

    await sleep(Math.min(pollIntervalMs, 2000));
  }

  throw new Error(`Timed out waiting for workflow runs to appear and settle for ${repo}`);
}

/** Polls the settled runs until all have completed. Throws when the deadline passes first. */
async function completeRuns(
  options: AwaitLaneRunsOptions,
  runs: Record<string, RunInfo[]>
): Promise<Record<string, WorkflowRun[]>> {
  const { gh, repo, pollIntervalMs, timeoutMs } = options;
  const start = Date.now();
  let unfinished: string[] = [];

  while (Date.now() - start < timeoutMs) {
    const completed: Record<string, WorkflowRun[]> = {};
    unfinished = [];

    for (const [lane, infos] of Object.entries(runs)) {
      const current = await Promise.all(infos.map((r) => gh.getWorkflowRun(repo, r.id)));
      completed[lane] = current.filter((r): r is WorkflowRun => r !== null);
      current.forEach((run, i) => {
        if (run?.status !== "completed") {
          unfinished.push(`${lane} '${infos[i].name}' run ${infos[i].id} (${run?.status ?? "not found"})`);
        }
      });
    }

    if (unfinished.length === 0) {
      return completed;
    }
    await sleep(Math.min(pollIntervalMs, 2000));
  }

  throw new Error(
    `Timed out after ${timeoutMs} ms waiting for workflow runs to complete for ${repo}: ${unfinished.join(", ")}`
  );
}

/** Settles the run ids (saved for crash resume), then waits for every run to complete. */
export async function awaitLaneRuns(options: AwaitLaneRunsOptions): Promise<LaneRunsResult> {
  const { ledger, store, runKey, heads, onPoll } = options;
  const lanes = Object.keys(heads);
  const storeKey = `${runKey}:runs`;
  const saved = store.load<Record<string, RunInfo[] | undefined>>(storeKey);
  let runs: Record<string, RunInfo[]>;

  if (saved && lanes.every((lane) => saved[`${lane}Runs`])) {
    ledger.append("await_runs", "resume.reused", { runs: saved });
    runs = Object.fromEntries(lanes.map((lane) => [lane, saved[`${lane}Runs`] as RunInfo[]]));
  } else {
    runs = await settleRuns(options);
    const data = Object.fromEntries(lanes.map((lane) => [`${lane}Runs`, runs[lane]]));
    // Persist run IDs immediately before completion polling!
    store.save(storeKey, data);
    ledger.append("await_runs", "runs.settled", { runs: data });
  }

  if (onPoll) await onPoll();

  return { runs, completed: await completeRuns(options, runs) };
}

function durationSeconds(job: RunJob): number {
  if (!job.started_at || !job.completed_at) return 0;
  return Math.round((new Date(job.completed_at).getTime() - new Date(job.started_at).getTime()) / 1000);
}

const safeFilePart = (value: string) => value.replace(/[^a-zA-Z0-9._-]/g, "-");

export interface CollectLaneJobsOptions {
  gh: GitHubClient;
  repo: string;
  runKey: string;
  laneName: string;
  runInfos: RunInfo[];
}

/** Collects every job of a lane's runs, saving a log excerpt for each failed one. */
export async function collectLaneJobs(options: CollectLaneJobsOptions): Promise<JobExecutionResult[]> {
  const { gh, repo, runKey, laneName, runInfos } = options;
  const logsDir = path.join(".brownout-state", safeFilePart(runKey), "logs");
  const results: JobExecutionResult[] = [];

  for (const runInfo of runInfos) {
    const jobs = await gh.getRunJobs(repo, runInfo.id);

    for (const job of jobs) {
      let failedStep: string | undefined;
      let logExcerptPath: string | undefined;

      if (job.conclusion === "failure") {
        failedStep = job.steps?.find((s) => s.conclusion === "failure")?.name ?? job.name;
        const excerpt = extractLogExcerpt(await gh.getJobLog(repo, job.id), failedStep);

        if (excerpt) {
          fs.mkdirSync(logsDir, { recursive: true });
          const fileName = `${laneName}-${safeFilePart(runInfo.name)}-${safeFilePart(job.name)}.log`;
          logExcerptPath = path.join(logsDir, fileName);
          fs.writeFileSync(logExcerptPath, excerpt, "utf8");
        }
      }

      results.push({
        workflowName: runInfo.name,
        name: job.name,
        conclusion: job.conclusion,
        durationS: durationSeconds(job),
        url: job.html_url,
        failedStep,
        logExcerptPath
      });
    }
  }

  return results;
}
