// The replay's local world: one HTTP server that answers like GitHub, SonarQube and the model endpoint.
// Git data is read from and written to the bare repository; everything else lives in this process.
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { DEFAULT_REQUIRED_CONTEXTS, buildRuleset } from "../crew/readySetup.js";
import { GUARD_CONTEXT, SONAR_CONTEXT, SONAR_INTEGRATION_ID, isReadyBranch } from "../github/ready.js";
import { type RecordedJob, type Recording, git, gitEnv, gitRaw } from "./remote.js";

export interface WorldRequest {
  method: string;
  path: string;
  phase: "before" | "effect-done";
}

export interface WorldOptions {
  bare: string;
  recording: Recording;
  /** Called before the request is handled and after its effect, before the answer. The server waits for it. */
  onRequest?: (request: WorldRequest) => void | Promise<void>;
}

export interface WorldCounts {
  fixPullRequests: number;
  modelCalls: number;
  unknownEndpoints: string[];
}

export interface PullRecord {
  number: number;
  title: string;
  body: string;
  head: string;
  base: string;
  /** The tip of `base` when the pull request was made; it does not follow the branch afterwards. */
  baseSha: string;
  draft: boolean;
  state: "open" | "closed";
  merged: boolean;
  mergeCommitSha: string | null;
  mergedAt: string | null;
  closedAt: string | null;
  autoMerge: boolean;
  createdAt: string;
}

export interface StatusRecord {
  id: number;
  sha: string;
  context: string;
  state: string;
  description: string;
  target_url: string | null;
  updated_at: string;
}

export interface CommentRecord {
  id: number;
  issue: number;
  body: string;
}

export interface WorldState {
  pulls: PullRecord[];
  statuses: StatusRecord[];
  comments: CommentRecord[];
}

export interface World {
  url: string;
  counts: WorldCounts;
  state: WorldState;
  close(): Promise<void>;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;

interface Reply {
  status: number;
  body: unknown;
  text?: boolean;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
  }
}

interface RecordedRun {
  id: number;
  set: string;
  name: string;
  conclusion: string;
  url: string;
  jobs: RecordedJobEntry[];
}

interface RecordedJobEntry extends RecordedJob {
  id: number;
  runId: number;
}

interface Env {
  bare: string;
  repo: string;
  recording: Recording;
  gitEnv: NodeJS.ProcessEnv;
  counts: WorldCounts;
  state: WorldState;
  runs: RecordedRun[];
  runShas: Map<number, string>;
  url: string;
  nextId: number;
}

interface Ctx {
  env: Env;
  match: RegExpExecArray;
  query: URLSearchParams;
  body: Json;
}

interface Route {
  method: string;
  pattern: RegExp;
  handle: (ctx: Ctx) => Reply | Promise<Reply>;
}

const LOGIN = "brownout-replay";
const RECORDED_AT = "2026-12-18T00:00:00Z";
const SAFE_REV = /^[\w./@-]+$/;
const SHA_PATTERN = /^[0-9a-f]{40}$/;
const NULL_SHA = "0".repeat(40);
const STATUS_STATES = new Set(["pending", "success", "failure", "error"]);
const JOB_URL = /\/actions\/runs\/(\d+)\/job\/(\d+)/;

const json = (body: unknown, status = 200): Reply => ({ status, body });
const text = (body: string): Reply => ({ status: 200, body, text: true });
const fail = (status: number, message: string): never => {
  throw new HttpError(status, message);
};
const now = () => new Date().toISOString();
const byName = (a: string, b: string) => a.localeCompare(b);

// ---- git ---------------------------------------------------------------------------------------------------------

function run(env: Env, args: string[], input?: string, extra: NodeJS.ProcessEnv = {}): string {
  return git(env.bare, args, { env: { ...env.gitEnv, ...extra }, input });
}

function tryRun(env: Env, args: string[], input?: string): string | undefined {
  try {
    return run(env, args, input);
  } catch {
    return undefined;
  }
}

/** The commit a branch name, a ref or a SHA names; undefined when there is none. */
function commitOf(env: Env, rev: string): string | undefined {
  if (!SAFE_REV.test(rev) || rev.startsWith("-")) return undefined;
  return tryRun(env, ["rev-parse", "--verify", "--quiet", `${rev}^{commit}`]);
}

const mustCommit = (env: Env, rev: string): string => commitOf(env, rev) ?? fail(404, `Not Found: ${rev}`);

const branchSha = (env: Env, branch: string): string | undefined => commitOf(env, `refs/heads/${branch}`);

/** The tree a tree or a commit names; Brownout sends the SHA of a tree where a commit is not meant. */
function treeOf(env: Env, rev: string): string | undefined {
  if (!SAFE_REV.test(rev) || rev.startsWith("-")) return undefined;
  return tryRun(env, ["rev-parse", "--verify", "--quiet", `${rev}^{tree}`]);
}

const mustTree = (env: Env, rev: string): string => treeOf(env, rev) ?? fail(404, `Not Found: ${rev}`);

function refObject(env: Env, ref: string): Json | undefined {
  if (!SAFE_REV.test(ref) || ref.startsWith("-")) return undefined;
  const sha = tryRun(env, ["rev-parse", "--verify", "--quiet", ref]);
  return sha ? { ref, object: { sha, type: "commit" } } : undefined;
}

function parseCommit(env: Env, sha: string): Json {
  const raw = tryRun(env, ["cat-file", "commit", sha]) ?? fail(404, `Not Found: ${sha}`);
  const [header, ...rest] = raw.split("\n\n");
  const lines = header.split("\n");
  const tree = lines.find((l) => l.startsWith("tree "))?.slice(5) ?? "";
  const parents = lines.filter((l) => l.startsWith("parent ")).map((l) => ({ sha: l.slice(7) }));
  return { sha, tree: { sha: tree }, parents, message: rest.join("\n\n") };
}

/** The revision goes before `--`; after it git reads it as a path. */
function treeEntries(env: Env, rev: string, flags: string[], paths: string[] = []): Json[] {
  const raw = gitRaw(env.bare, ["ls-tree", "-z", ...flags, rev, ...(paths.length > 0 ? ["--", ...paths] : [])], { env: env.gitEnv });
  return raw
    .split("\0")
    .filter((entry) => entry !== "")
    .map((entry) => {
      const [meta, entryPath] = entry.split("\t");
      const [mode, type, sha] = meta.split(" ");
      return { path: entryPath, mode, type, sha };
    });
}

function fileAt(env: Env, ref: string, filePath: string): string {
  const sha = mustCommit(env, ref);
  try {
    return gitRaw(env.bare, ["cat-file", "blob", `${sha}:${filePath}`], { env: env.gitEnv });
  } catch {
    return fail(404, `Not Found: ${filePath}`);
  }
}

function indexLine(item: Json): string {
  const itemPath = String(item.path ?? "");
  if (itemPath === "" || /[\t\n]/.test(itemPath)) fail(422, "Invalid tree path");
  if (item.sha === null) return `0 ${NULL_SHA}\t${itemPath}`;
  const mode = String(item.mode ?? "100644");
  if (!/^\d+$/.test(mode) || !SHA_PATTERN.test(String(item.sha))) fail(422, "Invalid tree entry");
  return `${mode} ${item.sha}\t${itemPath}`;
}

function createTree(env: Env, body: Json): string {
  const lines = (Array.isArray(body.tree) ? body.tree : []).map(indexLine);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "replay-tree-"));
  const extra = { GIT_DIR: env.bare, GIT_INDEX_FILE: path.join(dir, "index"), GIT_WORK_TREE: dir };
  try {
    if (body.base_tree) run(env, ["read-tree", mustTree(env, String(body.base_tree))], undefined, extra);
    run(env, ["update-index", "--index-info"], `${lines.join("\n")}\n`, extra);
    return run(env, ["write-tree"], undefined, extra);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function createCommit(env: Env, body: Json): string {
  const tree = String(body.tree ?? "");
  if (!SHA_PATTERN.test(tree)) fail(422, "Invalid tree");
  const parents = (Array.isArray(body.parents) ? body.parents : []).flatMap((p: unknown) => ["-p", mustCommit(env, String(p))]);
  return run(env, ["commit-tree", tree, ...parents, "-F", "-"], String(body.message ?? ""));
}

function compare(env: Env, base: string, head: string): Json {
  const baseSha = mustCommit(env, base);
  const headSha = mustCommit(env, head);
  const mergeBase = tryRun(env, ["merge-base", baseSha, headSha]) ?? fail(404, "No common ancestor");
  const diff = (flag: string) => gitRaw(env.bare, ["diff", flag, "-z", "--no-renames", mergeBase, headSha], { env: env.gitEnv });
  const counts = new Map<string, [number, number]>();
  for (const entry of diff("--numstat").split("\0").filter((e) => e !== "")) {
    const [added, removed, ...pathParts] = entry.split("\t");
    counts.set(pathParts.join("\t"), [Number(added) || 0, Number(removed) || 0]);
  }
  const parts = diff("--name-status").split("\0").filter((e) => e !== "");
  const statusNames: Record<string, string> = { A: "added", D: "removed" };
  const files: Json[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const [additions, deletions] = counts.get(parts[i + 1]) ?? [0, 0];
    files.push({ filename: parts[i + 1], status: statusNames[parts[i]] ?? "modified", additions, deletions });
  }
  return { merge_base_commit: { sha: mergeBase }, files };
}

// ---- pull requests ----------------------------------------------------------------------------------------------

function pullJson(env: Env, p: PullRecord): Json {
  return {
    number: p.number,
    node_id: `PR_${p.number}`,
    state: p.state,
    draft: p.draft,
    merged: p.merged,
    merge_commit_sha: p.mergeCommitSha,
    merged_at: p.mergedAt,
    closed_at: p.closedAt,
    auto_merge: p.autoMerge ? { merge_method: "squash" } : null,
    html_url: `${env.url}/${env.repo}/pull/${p.number}`,
    title: p.title,
    body: p.body,
    head: { ref: p.head, sha: branchSha(env, p.head) ?? "", repo: { full_name: env.repo } },
    base: { ref: p.base, sha: p.baseSha }
  };
}

function pullByNumber(env: Env, n: number): PullRecord {
  return env.state.pulls.find((p) => p.number === n) ?? fail(404, `Not Found: pull request ${n}`);
}

function latestStatus(env: Env, sha: string, context: string): StatusRecord | undefined {
  return env.state.statuses.filter((s) => s.sha === sha && s.context === context).at(-1);
}

function latestStatuses(env: Env, sha: string): StatusRecord[] {
  const contexts = [...new Set(env.state.statuses.filter((s) => s.sha === sha).map((s) => s.context))];
  return contexts.map((context) => latestStatus(env, sha, context) as StatusRecord);
}

/** SonarQube's check run exists on the head of every fix pull request, with the recorded gate result. */
function sonarCheckRun(env: Env, sha: string): Json | undefined {
  const fix = env.state.pulls.find((p) => isReadyBranch(p.base) && branchSha(env, p.head) === sha);
  if (!fix) return undefined;
  const passed = env.recording.sonar.status === "OK";
  return {
    id: 1000 + fix.number,
    name: SONAR_CONTEXT,
    head_sha: sha,
    status: "completed",
    conclusion: passed ? "success" : "failure",
    app: { id: SONAR_INTEGRATION_ID, slug: "sonarqubecloud" },
    output: { title: `Quality Gate ${passed ? "passed" : "failed"}`, summary: `Recorded gate status: ${env.recording.sonar.status}` }
  };
}

function isLandable(env: Env, p: PullRecord): boolean {
  if (p.state !== "open" || p.draft || !p.autoMerge || !isReadyBranch(p.base)) return false;
  const sha = branchSha(env, p.head);
  if (!sha) return false;
  return sonarCheckRun(env, sha)?.conclusion === "success" && latestStatus(env, sha, GUARD_CONTEXT)?.state === "success";
}

/** The tree that applying the pull request on the branch tip gives; undefined when it does not apply cleanly. */
function squashTree(env: Env, tip: string, head: string): string | undefined {
  if (tryRun(env, ["merge-base", tip, head]) === tip) return tryRun(env, ["rev-parse", `${head}^{tree}`]);
  return tryRun(env, ["merge-tree", "--write-tree", tip, head])?.split("\n")[0];
}

/** One squash commit on the `ready/` branch. Nothing else moves, and never the default branch. */
function land(env: Env, p: PullRecord): void {
  const tip = branchSha(env, p.base);
  const head = branchSha(env, p.head);
  if (!tip || !head || !isReadyBranch(p.base)) return;
  const tree = squashTree(env, tip, head);
  if (!tree) return;
  const sha = run(env, ["commit-tree", tree, "-p", tip, "-F", "-"], `${p.title} (#${p.number})\n\n${p.body}`);
  run(env, ["update-ref", `refs/heads/${p.base}`, sha, tip]);
  const at = now();
  Object.assign(p, { state: "closed", merged: true, mergeCommitSha: sha, mergedAt: at, closedAt: at, autoMerge: false });
}

function landWhenReady(env: Env): void {
  for (const p of env.state.pulls) if (isLandable(env, p)) land(env, p);
}

function createPull(env: Env, body: Json): Reply {
  const head = String(body.head ?? "").replace(/^[^:]+:/, "");
  const base = String(body.base ?? "");
  if (!branchSha(env, head) || !branchSha(env, base)) return json({ message: "Validation Failed" }, 422);
  if (env.state.pulls.some((p) => p.state === "open" && p.head === head)) {
    return json({ message: "A pull request already exists" }, 422);
  }
  const record: PullRecord = {
    number: env.state.pulls.length + 1,
    title: String(body.title ?? ""),
    body: String(body.body ?? ""),
    head,
    base,
    baseSha: branchSha(env, base) ?? "",
    draft: body.draft === true,
    state: "open",
    merged: false,
    mergeCommitSha: null,
    mergedAt: null,
    closedAt: null,
    autoMerge: false,
    createdAt: now()
  };
  env.state.pulls.push(record);
  if (head.startsWith("tm/fix/")) env.counts.fixPullRequests++;
  return json(pullJson(env, record), 201);
}

function listPulls(ctx: Ctx): Reply {
  const { env, query } = ctx;
  const state = query.get("state") ?? "open";
  const head = query.get("head")?.replace(/^[^:]+:/, "");
  const found = env.state.pulls.filter((p) => (state === "all" || p.state === state) && (!head || p.head === head));
  return json(paginate(found, query).map((p) => pullJson(env, p)));
}

// ---- workflow runs ----------------------------------------------------------------------------------------------

function recordedRuns(recording: Recording): RecordedRun[] {
  const sets: Array<[string, RecordedJob[]]> = [
    ["canary.old", recording.canary.old],
    ["canary.new", recording.canary.new],
    ["verify.old", recording.verify.old.jobs],
    ["verify.new", recording.verify.new.jobs]
  ];
  const runs: RecordedRun[] = [];
  for (const [set, jobs] of sets) {
    for (const job of jobs) {
      const ids = JOB_URL.exec(job.url);
      if (!ids) continue;
      const entry: RecordedJobEntry = { ...job, runId: Number(ids[1]), id: Number(ids[2]) };
      const existing = runs.find((r) => r.set === set && r.id === entry.runId);
      if (existing) existing.jobs.push(entry);
      else runs.push({ id: entry.runId, set, name: job.workflowName, conclusion: "success", url: job.url.split("/job/")[0], jobs: [entry] });
    }
  }
  for (const r of runs) r.conclusion = r.jobs.every((j) => j.conclusion === "success") ? "success" : "failure";
  return runs;
}

/** Whether the commit has a landed fix pull request's commit on `ready/` among its ancestors. */
function hasLandedFix(env: Env, sha: string): boolean {
  return env.state.pulls.some((p) => p.merged && p.mergeCommitSha !== null && tryRun(env, ["merge-base", "--is-ancestor", p.mergeCommitSha, sha]) !== undefined);
}

/** Which recorded set the branches at `sha` belong to. After the fix has landed, a re-check runs the verify jobs. */
function setOfSha(env: Env, sha: string): string | undefined {
  const raw = tryRun(env, ["for-each-ref", "--points-at", sha, "--format=%(refname)", "refs/heads/"]) ?? "";
  const branches = raw.split("\n").filter((b) => b !== "").map((b) => b.replace(/^refs\/heads\//, "")).sort(byName);
  const { to, from } = env.recording;
  for (const branch of branches) {
    if (branch.startsWith("tm/canary/")) return hasLandedFix(env, sha) ? "verify.new" : "canary.new";
    if (branch.startsWith("tm/control/")) return hasLandedFix(env, sha) ? "verify.old" : "canary.old";
    if (branch.startsWith("tm/verify/") && branch.endsWith(`/${to}`)) return "verify.new";
    if (branch.startsWith("tm/verify/") && branch.endsWith(`/${from}`)) return "verify.old";
  }
  return undefined;
}

function runJson(env: Env, r: RecordedRun, sha: string): Json {
  return {
    id: r.id,
    name: r.name,
    status: "completed",
    conclusion: r.conclusion,
    html_url: r.url,
    created_at: RECORDED_AT,
    head_sha: sha,
    event: "pull_request"
  };
}

function jobJson(job: RecordedJobEntry): Json {
  const started = Date.parse(RECORDED_AT);
  const steps = job.failedStep
    ? [
        { name: "Set up job", status: "completed", conclusion: "success", number: 1 },
        { name: job.failedStep, status: "completed", conclusion: "failure", number: 2 }
      ]
    : undefined;
  return {
    id: job.id,
    name: job.name,
    status: "completed",
    conclusion: job.conclusion,
    html_url: job.url,
    started_at: RECORDED_AT,
    ...(job.durationS === undefined ? {} : { completed_at: new Date(started + job.durationS * 1000).toISOString().replace(".000", "") }),
    ...(steps ? { steps } : {})
  };
}

function runsOfSha(ctx: Ctx): Reply {
  const { env, query } = ctx;
  const sha = query.get("head_sha") ?? "";
  const set = commitOf(env, sha) ? setOfSha(env, sha) : undefined;
  const runs = env.runs.filter((r) => r.set === set);
  for (const r of runs) env.runShas.set(r.id, sha);
  return json(wrapped("workflow_runs", runs.map((r) => runJson(env, r, sha)), query));
}

function runById(env: Env, id: number): RecordedRun {
  return env.runs.find((r) => r.id === id) ?? fail(404, `Not Found: run ${id}`);
}

function jobLog(env: Env, jobId: number): Reply {
  const job = env.runs.flatMap((r) => r.jobs).find((j) => j.id === jobId) ?? fail(404, `Not Found: job ${jobId}`);
  const log = env.recording.canary.failureLog;
  if (!log || log.source !== job.url) return fail(404, "Not Found: no log for this job");
  return text(`${log.lines.join("\n")}\n`);
}

// ---- small helpers ----------------------------------------------------------------------------------------------

function paginate<T>(items: T[], query: URLSearchParams): T[] {
  const perPage = Math.max(1, Number(query.get("per_page")) || 30);
  const page = Math.max(1, Number(query.get("page")) || 1);
  return items.slice((page - 1) * perPage, page * perPage);
}

function wrapped(key: string, items: unknown[], query: URLSearchParams): Json {
  return { total_count: items.length, [key]: paginate(items, query) };
}

const numberOf = (ctx: Ctx, group = 1) => Number(ctx.match[group]);

// ---- handlers ---------------------------------------------------------------------------------------------------

function postStatus(ctx: Ctx): Reply {
  const { env, body } = ctx;
  const sha = mustCommit(env, ctx.match[1]);
  const state = String(body.state ?? "");
  if (!STATUS_STATES.has(state) || !body.context) return json({ message: "Validation Failed" }, 422);
  const record: StatusRecord = {
    id: env.nextId++,
    sha,
    context: String(body.context),
    state,
    description: String(body.description ?? ""),
    target_url: typeof body.target_url === "string" ? body.target_url : null,
    updated_at: now()
  };
  env.state.statuses.push(record);
  landWhenReady(env);
  return json(record, 201);
}

function commitStatus(ctx: Ctx): Reply {
  const sha = mustCommit(ctx.env, ctx.match[1]);
  const statuses = latestStatuses(ctx.env, sha);
  const state = statuses.some((s) => s.state !== "success") ? "pending" : "success";
  return json({ sha, state, ...wrapped("statuses", statuses, ctx.query) });
}

function checkRuns(ctx: Ctx): Reply {
  const sha = mustCommit(ctx.env, ctx.match[1]);
  const run = sonarCheckRun(ctx.env, sha);
  return json(wrapped("check_runs", run ? [run] : [], ctx.query));
}

function listWorkflows(ctx: Ctx): Reply {
  const sha = mustCommit(ctx.env, ctx.query.get("ref") ?? "main");
  const entries = tryRun(ctx.env, ["cat-file", "-t", `${sha}:.github/workflows`]) === "tree" ? treeEntries(ctx.env, sha, [], [".github/workflows/"]) : [];
  return json(
    entries.map((e) => ({ type: e.type === "blob" ? "file" : "dir", name: String(e.path).split("/").pop(), path: e.path, sha: e.sha }))
  );
}

function createRef(ctx: Ctx): Reply {
  const { env, body } = ctx;
  const ref = String(body.ref ?? "");
  const sha = commitOf(env, String(body.sha ?? ""));
  if (!ref.startsWith("refs/heads/") || !SAFE_REV.test(ref) || !sha) return json({ message: "Validation Failed" }, 422);
  if (refObject(env, ref)) return json({ message: "Reference already exists" }, 422);
  run(env, ["update-ref", ref, sha, NULL_SHA]);
  return json(refObject(env, ref), 201);
}

function createBlob(ctx: Ctx): Reply {
  const { body } = ctx;
  const content = Buffer.from(String(body.content ?? ""), body.encoding === "base64" ? "base64" : "utf8");
  const sha = git(ctx.env.bare, ["hash-object", "-w", "--stdin"], { env: ctx.env.gitEnv, input: content });
  return json({ sha }, 201);
}

function issueComments(ctx: Ctx): Reply {
  const issue = numberOf(ctx);
  const mine = ctx.env.state.comments.filter((c) => c.issue === issue);
  return json(paginate(mine, ctx.query).map((c) => commentJson(c)));
}

const commentJson = (c: CommentRecord): Json => ({ id: c.id, body: c.body, user: { login: LOGIN } });

function addComment(ctx: Ctx): Reply {
  const record = { id: ctx.env.nextId++, issue: numberOf(ctx), body: String(ctx.body.body ?? "") };
  ctx.env.state.comments.push(record);
  return json(commentJson(record), 201);
}

function editComment(ctx: Ctx): Reply {
  const found = ctx.env.state.comments.find((c) => c.id === numberOf(ctx)) ?? fail(404, "Not Found: comment");
  found.body = String(ctx.body.body ?? "");
  return json(commentJson(found));
}

const rulesetBody = () => ({ id: 1, ...buildRuleset(DEFAULT_REQUIRED_CONTEXTS) });

// ---- GraphQL ----------------------------------------------------------------------------------------------------

/** Each returns a refusal message, or undefined when it was done. */
type Mutation = (env: Env, p: PullRecord, variables: Json) => string | undefined;

const MUTATIONS: Record<string, Mutation> = {
  markPullRequestReadyForReview: (_env, p) => {
    p.draft = false;
    return undefined;
  },
  enablePullRequestAutoMerge: (env, p, variables) => {
    if (p.state !== "open") return "Pull request is not open";
    if (p.draft) return "Pull request is in draft state";
    if (variables.oid !== branchSha(env, p.head)) return "Head branch was modified. Review the changes and try again.";
    p.autoMerge = true;
    landWhenReady(env);
    return undefined;
  },
  disablePullRequestAutoMerge: (_env, p) => {
    p.autoMerge = false;
    return undefined;
  }
};

function graphql(ctx: Ctx): Reply {
  const query = String(ctx.body.query ?? "");
  const name = Object.keys(MUTATIONS).find((n) => query.includes(n));
  if (!name) return unknown(ctx.env, "POST", "/graphql");
  const variables: Json = ctx.body.variables ?? {};
  const p = ctx.env.state.pulls.find((x) => `PR_${x.number}` === variables.id);
  const refusal = p ? MUTATIONS[name](ctx.env, p, variables) : "Could not resolve to a PullRequest";
  return json(refusal ? { errors: [{ message: refusal }] } : { data: { [name]: { pullRequest: { id: variables.id } } } });
}

// ---- SonarQube and the model ------------------------------------------------------------------------------------

function sonarPullRequests(ctx: Ctx): Reply {
  const { env } = ctx;
  const pullRequests = env.state.pulls
    .filter((p) => isReadyBranch(p.base) && branchSha(env, p.head))
    .map((p) => ({
      key: String(p.number),
      branch: p.head,
      base: p.base,
      commit: { sha: branchSha(env, p.head) },
      analysisDate: p.createdAt,
      status: { qualityGateStatus: env.recording.sonar.status }
    }));
  return json({ pullRequests });
}

const sonarGate = (ctx: Ctx): Reply => json({ projectStatus: { status: ctx.env.recording.sonar.status, conditions: [] } });

const sonarIssues = (): Reply => json({ total: 0, issues: [] });

function modelCall(ctx: Ctx): Reply {
  ctx.env.counts.modelCalls++;
  return json({ ok: true });
}

// ---- routing ----------------------------------------------------------------------------------------------------

const get = (pattern: RegExp, handle: Route["handle"]): Route => ({ method: "GET", pattern, handle });
const post = (pattern: RegExp, handle: Route["handle"]): Route => ({ method: "POST", pattern, handle });

const ROOT_ROUTES: Route[] = [
  get(/^\/user$/, () => json({ login: LOGIN })),
  post(/^\/graphql$/, graphql),
  post(/^\/model$/, modelCall),
  get(/^\/api\/project_pull_requests\/list$/, sonarPullRequests),
  get(/^\/api\/qualitygates\/project_status$/, sonarGate),
  get(/^\/api\/issues\/search$/, sonarIssues)
];

const REPO_ROUTES: Route[] = [
  get(/^$/, ({ env }) => json({ full_name: env.repo, fork: true, default_branch: "main", allow_auto_merge: true })),
  get(/^\/contents\/\.github\/workflows$/, listWorkflows),
  get(/^\/contents\/(.+)$/, ({ env, match, query }) => text(fileAt(env, query.get("ref") ?? "main", match[1]))),
  get(/^\/commits\/(.+)\/check-runs$/, checkRuns),
  get(/^\/commits\/(.+)\/status$/, commitStatus),
  get(/^\/commits\/(.+)$/, ({ env, match }) => json({ sha: mustCommit(env, match[1]) })),
  get(/^\/git\/commits\/([0-9a-f]+)$/, ({ env, match }) => json(parseCommit(env, mustCommit(env, match[1])))),
  post(/^\/git\/commits$/, ({ env, body }) => json({ sha: createCommit(env, body) }, 201)),
  get(/^\/git\/(refs\/.+)$/, ({ env, match }) => json(refObject(env, match[1]) ?? fail(404, "Not Found"))),
  post(/^\/git\/refs$/, createRef),
  post(/^\/git\/blobs$/, createBlob),
  post(/^\/git\/trees$/, ({ env, body }) => json({ sha: createTree(env, body) }, 201)),
  get(/^\/git\/trees\/([0-9a-f]+)$/, ({ env, match }) =>
    json({ sha: match[1], tree: treeEntries(env, mustTree(env, match[1]), ["-r", "-t"]), truncated: false })
  ),
  get(/^\/compare\/([0-9a-f]{40})\.\.\.([0-9a-f]{40})$/, ({ env, match }) => json(compare(env, match[1], match[2]))),
  get(/^\/pulls$/, listPulls),
  post(/^\/pulls$/, ({ env, body }) => createPull(env, body)),
  get(/^\/pulls\/(\d+)$/, (ctx) => json(pullJson(ctx.env, pullByNumber(ctx.env, numberOf(ctx))))),
  get(/^\/actions\/runs$/, runsOfSha),
  get(/^\/actions\/runs\/(\d+)$/, (ctx) => json(runJson(ctx.env, runById(ctx.env, numberOf(ctx)), ctx.env.runShas.get(numberOf(ctx)) ?? ""))),
  get(/^\/actions\/runs\/(\d+)\/jobs$/, (ctx) => json(wrapped("jobs", runById(ctx.env, numberOf(ctx)).jobs.map(jobJson), ctx.query))),
  get(/^\/actions\/jobs\/(\d+)\/logs$/, (ctx) => jobLog(ctx.env, numberOf(ctx))),
  post(/^\/statuses\/([0-9a-f]+)$/, postStatus),
  get(/^\/issues\/(\d+)\/comments$/, issueComments),
  post(/^\/issues\/(\d+)\/comments$/, addComment),
  { method: "PATCH", pattern: /^\/issues\/comments\/(\d+)$/, handle: editComment },
  get(/^\/rulesets$/, () => json([{ id: 1, name: rulesetBody().name }])),
  get(/^\/rulesets\/(\d+)$/, () => json(rulesetBody()))
];

function unknown(env: Env, method: string, requestPath: string): Reply {
  env.counts.unknownEndpoints.push(`${method} ${requestPath}`);
  return json({ message: `Not implemented: ${method} ${requestPath}` }, 501);
}

function dispatch(env: Env, method: string, requestPath: string, query: URLSearchParams, body: Json): Reply | Promise<Reply> {
  const prefix = `/repos/${env.repo}`;
  const inRepo = requestPath === prefix || requestPath.startsWith(`${prefix}/`);
  const table = inRepo ? REPO_ROUTES : ROOT_ROUTES;
  const relative = inRepo ? requestPath.slice(prefix.length) : requestPath;
  for (const route of table) {
    const match = route.method === method ? route.pattern.exec(relative) : null;
    if (match) return route.handle({ env, match, query, body });
  }
  return unknown(env, method, requestPath);
}

// ---- the server -------------------------------------------------------------------------------------------------

async function readBody(req: http.IncomingMessage): Promise<Json> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const raw = Buffer.concat(chunks).toString("utf8");
  if (raw === "") return {};
  try {
    return JSON.parse(raw) as Json;
  } catch {
    return fail(400, "Problems parsing JSON");
  }
}

const safeDecode = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

function send(res: http.ServerResponse, reply: Reply): void {
  const payload = reply.text ? String(reply.body) : JSON.stringify(reply.body);
  res.writeHead(reply.status, { "content-type": reply.text ? "text/plain; charset=utf-8" : "application/json" });
  res.end(payload);
}

function errorReply(err: unknown): Reply {
  if (err instanceof HttpError) return json({ message: err.message }, err.status);
  return json({ message: err instanceof Error ? err.message : String(err) }, 500);
}

async function serve(env: Env, options: WorldOptions, req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const method = req.method ?? "GET";
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  const requestPath = safeDecode(url.pathname);
  const notify = async (phase: WorldRequest["phase"]) => options.onRequest?.({ method, path: requestPath, phase });
  try {
    const body = await readBody(req);
    await notify("before");
    const reply = await dispatch(env, method, requestPath, url.searchParams, body);
    await notify("effect-done");
    send(res, reply);
  } catch (err: unknown) {
    send(res, errorReply(err));
  }
}

/** Starts the world on 127.0.0.1 at a free port. Its state lives in this process, so it outlives any child. */
export async function startWorld(options: WorldOptions): Promise<World> {
  const { bare, recording } = options;
  const counts: WorldCounts = { fixPullRequests: 0, modelCalls: 0, unknownEndpoints: [] };
  const state: WorldState = { pulls: [], statuses: [], comments: [] };
  const env: Env = {
    bare,
    repo: recording.repo,
    recording,
    gitEnv: { ...process.env, ...gitEnv(bare, recording.repo) },
    counts,
    state,
    runs: recordedRuns(recording),
    runShas: new Map(),
    url: "",
    nextId: 1
  };
  const server = http.createServer((req, res) => void serve(env, options, req, res));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  env.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const close = () =>
    new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  return { url: env.url, counts, state, close };
}
