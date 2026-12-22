import { Ledger } from "../store/ledger.js";
import { CommandTimeoutError, TIME_LIMIT_MS, runCommand } from "../util/exec.js";
import { stripTerminalSequences } from "../util/sanitize.js";

// Job logs and lockfiles are often larger than Node's 1 MB default.
const MAX_GH_OUTPUT_BYTES = 100 * 1024 * 1024;
const PAGE_SIZE = 100;
const MAX_PAGES = 100;
/** GitHub's compare API lists at most this many files. */
const MAX_COMPARE_FILES = 300;
/** A newer gh refuses such a response without a flag that an older gh does not know. */
const ESCAPE_REFUSAL = "the response contains terminal escape sequences; pass --allow-escape-sequences";

export type GhExec = (ghBin: string, args: string[], inputStr?: string) => Promise<{ stdout: string; stderr: string }>;

function execGh(ghBin: string, args: string[], inputStr?: string): Promise<{ stdout: string; stderr: string }> {
  const limits = { timeoutMs: TIME_LIMIT_MS.gh, killSignal: "SIGKILL" as const, maxBuffer: MAX_GH_OUTPUT_BYTES };
  return runCommand(ghBin, args, { ...limits, input: inputStr });
}

/** True when gh sends a GET. Anything else may have written before a time limit stopped it. */
function isRead(args: string[]): boolean {
  const flag = args.indexOf("-X");
  if (flag >= 0) return args[flag + 1].toUpperCase() === "GET";
  return !args.includes("--input");
}

/**
 * gh prints `error connecting to <host>` only when the name lookup failed, so the request was never sent.
 * Only a line that starts with it counts; a response body or another error that mentions it does not.
 */
export function isConnectionLost(message: string): boolean {
  return /^error connecting to /m.test(message);
}

/** Waits before each new try while the connection is lost: 5, 10, 20, then every 30 seconds. */
const CONNECTION_WAITS_MS = [5_000, 10_000, 20_000, 30_000];
/** The most time one request waits for the connection, in total. */
const CONNECTION_LIMIT_MS = 5 * 60_000;

export type GhWait = (ms: number) => Promise<void>;

const realWait: GhWait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isRetryable(err: unknown, message: string, args: string[]): boolean {
  if (err instanceof CommandTimeoutError) return isRead(args);
  // 5xx or transient errors
  return /HTTP 5\d\d|ECONNRESET|ETIMEDOUT|network/i.test(message);
}

export interface WorkflowFile {
  name: string;
  path: string;
  content: string;
}

export interface GitRef {
  ref: string;
  node_id?: string;
  url?: string;
  object: {
    sha: string;
    type: string;
    url?: string;
  };
}

export interface GitCommit {
  sha: string;
  tree: { sha: string };
  parents: Array<{ sha: string }>;
  message?: string;
}

export interface TreeItemInput {
  path: string;
  mode: string;
  type: string;
  sha: string;
}

export interface PullRequest {
  number: number;
  html_url: string;
  head: { sha: string; ref?: string; repo?: string };
  base?: { ref: string; sha?: string };
  draft: boolean;
  state?: string;
  title?: string;
  body?: string;
  /** GraphQL id, needed to mark a draft ready and to arm auto-merge. */
  nodeId?: string;
  /** True once GitHub has merged it. */
  merged?: boolean;
  mergeCommitSha?: string;
  /** True when auto-merge is armed on it. */
  autoMerge?: boolean;
  mergedAt?: string;
  closedAt?: string;
}

export interface CheckRun {
  name: string;
  status: string;
  conclusion: string | null;
  /** The GitHub App that reported it. */
  appId: number | null;
  /** What the app wrote on the run; absent when it wrote nothing. */
  outputTitle?: string;
  outputSummary?: string;
}

/** The latest status of one context on a commit. */
export interface CommitStatus {
  context: string;
  state: string;
  description: string;
  updatedAt: string;
}

export interface RepoInfo {
  fork: boolean;
  defaultBranch: string;
  allowAutoMerge: boolean;
}

export interface RulesetRule {
  type: string;
  parameters?: Record<string, unknown>;
}

/** The parts of a repository ruleset that Brownout sets. */
export interface RulesetBody {
  name: string;
  target: string;
  enforcement: string;
  conditions: { ref_name: { include: string[]; exclude: string[] } };
  bypass_actors: unknown[];
  rules: RulesetRule[];
}

/** A ruleset as GitHub returns it; a list entry has the id and name only. */
export type Ruleset = { id: number; name: string } & Partial<RulesetBody>;

export interface CommitStatusInput {
  state: "pending" | "success" | "failure" | "error";
  context: string;
  description: string;
  targetUrl: string;
}

export interface CompareFile {
  filename: string;
  status: string;
  previousFilename?: string;
  additions: number;
  deletions: number;
}

export interface CompareResult {
  mergeBaseSha: string;
  files: CompareFile[];
  /** True when GitHub may have left files out of the list. */
  truncated: boolean;
}

export interface IssueComment {
  id: number;
  body: string;
  author: string;
}

export interface WorkflowRun {
  id: number;
  name?: string;
  status: string;
  conclusion: string | null;
  html_url: string;
  created_at?: string;
  head_sha: string;
  event?: string;
}

export interface JobStep {
  name: string;
  status: string;
  conclusion: string | null;
  number: number;
}

export interface RunJob {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  html_url: string;
  started_at?: string;
  completed_at?: string;
  steps?: JobStep[];
}

export interface GitHubClient {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  api<T = any>(endpoint: string, headers?: Record<string, string>, body?: unknown, method?: string): Promise<T>;
  readFile(repo: string, ref: string, filePath: string): Promise<string>;
  listWorkflowFiles(repo: string, ref?: string): Promise<WorkflowFile[]>;
  resolveRef(repo: string, ref: string): Promise<string>;
  getRef(repo: string, ref: string): Promise<GitRef | null>;
  createRef(repo: string, ref: string, sha: string): Promise<GitRef>;
  createBlob(repo: string, content: string, encoding?: string): Promise<{ sha: string }>;
  createTree(repo: string, baseTreeSha: string, tree: TreeItemInput[]): Promise<{ sha: string }>;
  createCommit(repo: string, message: string, treeSha: string, parents: string[]): Promise<{ sha: string }>;
  getCommit(repo: string, sha: string): Promise<GitCommit | null>;
  findOpenPr(repo: string, headBranch: string): Promise<PullRequest | null>;
  createDraftPr(repo: string, title: string, body: string, head: string, base: string): Promise<PullRequest>;
  listWorkflowRuns(repo: string, headSha: string): Promise<WorkflowRun[]>;
  getWorkflowRun(repo: string, runId: number): Promise<WorkflowRun | null>;
  getRunJobs(repo: string, runId: number): Promise<RunJob[]>;
  getJobLog(repo: string, jobId: number): Promise<string>;
  getDefaultBranch(repo: string): Promise<string>;
  getPullRequest(repo: string, prNumber: number): Promise<PullRequest>;
  compareCommits(repo: string, base: string, head: string): Promise<CompareResult>;
  /** Git mode of every file at a commit, by path. */
  listFileModes(repo: string, sha: string): Promise<Map<string, string>>;
  getViewerLogin(): Promise<string>;
  listIssueComments(repo: string, issueNumber: number): Promise<IssueComment[]>;
  createIssueComment(repo: string, issueNumber: number, body: string): Promise<void>;
  updateIssueComment(repo: string, commentId: number, body: string): Promise<void>;
  getRepoInfo(repo: string): Promise<RepoInfo>;
  setAutoMergeAllowed(repo: string, allowed: boolean): Promise<void>;
  /** Ids and names only; read one with getRuleset. */
  listRulesets(repo: string): Promise<Ruleset[]>;
  getRuleset(repo: string, id: number): Promise<Ruleset>;
  createRuleset(repo: string, body: RulesetBody): Promise<Ruleset>;
  updateRuleset(repo: string, id: number, body: RulesetBody): Promise<Ruleset>;
  createCommitStatus(repo: string, sha: string, status: CommitStatusInput): Promise<void>;
  listCheckRuns(repo: string, sha: string): Promise<CheckRun[]>;
  /** The combined status: the latest state per context. */
  listCommitStatuses(repo: string, sha: string): Promise<CommitStatus[]>;
  /** Takes a draft pull request out of draft. */
  markReadyForReview(repo: string, prNumber: number): Promise<void>;
  /**
   * Arms GitHub's auto-merge (squash). GitHub merges when its own rules are met; this never merges.
   * GitHub refuses it if the PR head is not `expectedHeadOid`, the SHA that was verified.
   */
  enableAutoMerge(repo: string, prNumber: number, expectedHeadOid: string): Promise<void>;
  /** Turns GitHub's auto-merge off again. */
  disableAutoMerge(repo: string, prNumber: number): Promise<void>;
}

export function isNotFound(err: unknown): boolean {
  return /HTTP 404/i.test(String(err));
}

function ghBinary(): string {
  return process.platform === "win32" ? "gh.exe" : "gh";
}

function encodeRepoPath(filePath: string): string {
  return filePath.split("/").map(encodeURIComponent).join("/");
}

export class GhCliClient implements GitHubClient {
  private ledger?: Ledger;
  private exec: GhExec;
  private wait: GhWait;

  constructor(ledger?: Ledger, exec: GhExec = execGh, wait: GhWait = realWait) {
    this.ledger = ledger;
    this.exec = exec;
    this.wait = wait;
  }

  /**
   * Runs gh with retries on transient errors. A real 404 becomes `HTTP 404: <url>`; every other error is rethrown.
   * A lost connection (the request was never sent, so reads and writes alike) is waited out for at most 5 minutes,
   * apart from the three tries for other errors.
   */
  private async run(url: string, args: string[], inputStr?: string): Promise<string> {
    const maxRetries = 3;
    let attempt = 0;
    let lostTries = 0;
    let waitedMs = 0;
    let lost = false;
    const back = () => {
      if (!lost) return;
      lost = false;
      this.ledger?.append("gh_client", "connection_back", { waitedSeconds: Math.round(waitedMs / 1000) });
    };

    for (;;) {
      try {
        const { stdout } = await this.exec(ghBinary(), args, inputStr);
        back();
        return stdout;
      } catch (err: unknown) {
        const errObj = err as { stderr?: string; message?: string };
        const errMsg = (errObj.stderr ?? "") + (errObj.message ?? "");

        if (!(err instanceof CommandTimeoutError) && isConnectionLost(errMsg)) {
          const ms = Math.min(CONNECTION_WAITS_MS[Math.min(lostTries, CONNECTION_WAITS_MS.length - 1)], CONNECTION_LIMIT_MS - waitedMs);
          if (ms <= 0) throw err;
          if (!lost && lostTries === 0) this.ledger?.append("gh_client", "connection_lost", {});
          lost = true;
          lostTries++;
          await this.wait(ms);
          waitedMs += ms;
          continue;
        }
        back();

        if (/HTTP 404/i.test(errMsg)) {
          throw new Error(`HTTP 404: ${url}`);
        }

        attempt++;
        if (!isRetryable(err, errMsg, args) || attempt >= maxRetries) {
          throw err;
        }
        await this.wait(attempt * 500);
      }
    }
  }

  /** Reads every page of a list endpoint. `field` names the array inside an object response. */
  private async listAll<T>(endpoint: string, field?: string): Promise<T[]> {
    const separator = endpoint.includes("?") ? "&" : "?";
    const items: T[] = [];

    for (let page = 1; page <= MAX_PAGES; page++) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const res = await this.api<any>(`${endpoint}${separator}per_page=${PAGE_SIZE}&page=${page}`);
      const batch = field ? res?.[field] : res;
      if (!Array.isArray(batch)) {
        throw new Error(`Unexpected response from ${endpoint}: no ${field ?? "result"} list`);
      }
      items.push(...(batch as T[]));
      if (batch.length < PAGE_SIZE) {
        if (field && typeof res.total_count === "number" && items.length < res.total_count) {
          throw new Error(`Incomplete list from ${endpoint}: got ${items.length} of ${res.total_count}`);
        }
        return items;
      }
    }
    throw new Error(`Too many pages from ${endpoint}`);
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  public async api<T = any>(
    endpoint: string,
    headers?: Record<string, string>,
    body?: unknown,
    method?: string
  ): Promise<T> {
    const url = endpoint.startsWith("http")
      ? endpoint
      : `https://api.github.com/${endpoint.replace(/^\//, "")}`;
    const args = ["api", url, "-i"]; // -i to include headers
    if (method) {
      args.push("-X", method);
    } else if (body) {
      args.push("-X", "POST");
    }

    if (headers) {
      for (const [key, value] of Object.entries(headers)) {
        args.push("-H", `${key}: ${value}`);
      }
    }

    if (body !== undefined) {
      args.push("--input", "-");
    }

    const inputStr = body !== undefined ? JSON.stringify(body) : undefined;
    const stdout = await this.run(url, args, inputStr);

    // Parse response headers and body
    const parts = stdout.split(/\r?\n\r?\n/);
    const headerText = parts[0] ?? "";
    const bodyText = parts.slice(1).join("\n\n");

    // Check rate limit header
    const rateRemainingMatch = /x-ratelimit-remaining:\s*(\d+)/i.exec(headerText);
    if (rateRemainingMatch) {
      const remaining = parseInt(rateRemainingMatch[1], 10);
      if (remaining < 100 && this.ledger) {
        this.ledger.append("gh_client", "rate_limit_low", { remaining });
      }
    }

    try {
      return JSON.parse(bodyText) as T;
    } catch {
      return bodyText as unknown as T;
    }
  }

  public async readFile(repo: string, ref: string, filePath: string): Promise<string> {
    const url = `https://api.github.com/repos/${repo}/contents/${encodeRepoPath(filePath)}?ref=${ref}`;
    return this.run(url, ["api", url, "-H", "Accept: application/vnd.github.raw+json"]);
  }

  public async listWorkflowFiles(repo: string, ref: string = "main"): Promise<WorkflowFile[]> {
    const endpoint = `repos/${repo}/contents/.github/workflows?ref=${ref}`;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const items = await this.api<any[]>(endpoint);
    if (!Array.isArray(items)) {
      throw new Error(`Unexpected response from ${endpoint}: not a directory listing`);
    }

    const workflowFiles: WorkflowFile[] = [];
    for (const item of items) {
      if (item.type === "file" && (item.name.endsWith(".yml") || item.name.endsWith(".yaml"))) {
        const content = await this.readFile(repo, ref, item.path);
        workflowFiles.push({ name: item.name, path: item.path, content });
      }
    }
    return workflowFiles;
  }

  public async resolveRef(repo: string, ref: string): Promise<string> {
    const res = await this.api<{ sha: string }>(`repos/${repo}/commits/${ref}`);
    return res.sha;
  }

  public async getRef(repo: string, ref: string): Promise<GitRef | null> {
    const cleanRef = ref.startsWith("refs/")
      ? ref
      : ref.startsWith("heads/")
        ? `refs/${ref}`
        : `refs/heads/${ref}`;
    try {
      return await this.api<GitRef>(`repos/${repo}/git/${cleanRef}`);
    } catch (err: unknown) {
      if (isNotFound(err)) {
        return null;
      }
      throw err;
    }
  }

  public async createRef(repo: string, ref: string, sha: string): Promise<GitRef> {
    const cleanRef = ref.startsWith("refs/") ? ref : `refs/heads/${ref}`;
    return await this.api<GitRef>(`repos/${repo}/git/refs`, undefined, {
      ref: cleanRef,
      sha
    });
  }

  public async createBlob(
    repo: string,
    content: string,
    encoding = "utf-8"
  ): Promise<{ sha: string }> {
    return await this.api<{ sha: string }>(`repos/${repo}/git/blobs`, undefined, {
      content,
      encoding
    });
  }

  public async createTree(
    repo: string,
    baseTreeSha: string,
    tree: TreeItemInput[]
  ): Promise<{ sha: string }> {
    return await this.api<{ sha: string }>(`repos/${repo}/git/trees`, undefined, {
      base_tree: baseTreeSha,
      tree
    });
  }

  public async createCommit(
    repo: string,
    message: string,
    treeSha: string,
    parents: string[]
  ): Promise<{ sha: string }> {
    return await this.api<{ sha: string }>(`repos/${repo}/git/commits`, undefined, {
      message,
      tree: treeSha,
      parents
    });
  }

  public async getCommit(repo: string, sha: string): Promise<GitCommit | null> {
    try {
      return await this.api<GitCommit>(`repos/${repo}/git/commits/${sha}`);
    } catch (err: unknown) {
      if (isNotFound(err)) {
        return null;
      }
      throw err;
    }
  }

  public async findOpenPr(repo: string, headBranch: string): Promise<PullRequest | null> {
    const owner = repo.split("/")[0];
    try {
      const res = await this.api<PullRequest[]>(
        `repos/${repo}/pulls?state=open&head=${owner}:${headBranch}`
      );
      if (Array.isArray(res) && res.length > 0) {
        const item = res[0];
        return {
          number: item.number,
          html_url: item.html_url,
          head: { sha: item.head.sha, ref: item.head.ref },
          base: item.base,
          draft: item.draft,
          title: item.title,
          body: item.body
        };
      }
      return null;
    } catch (err: unknown) {
      if (isNotFound(err)) {
        return null;
      }
      throw err;
    }
  }

  public async createDraftPr(
    repo: string,
    title: string,
    body: string,
    head: string,
    base: string
  ): Promise<PullRequest> {
    const res = await this.api<PullRequest>(`repos/${repo}/pulls`, undefined, {
      title,
      body,
      head,
      base,
      draft: true
    });
    return {
      number: res.number,
      html_url: res.html_url,
      head: { sha: res.head.sha },
      draft: res.draft ?? true,
      title: res.title,
      body: res.body
    };
  }

  public async listWorkflowRuns(repo: string, headSha: string): Promise<WorkflowRun[]> {
    return this.listAll<WorkflowRun>(`repos/${repo}/actions/runs?head_sha=${headSha}`, "workflow_runs");
  }

  public async getWorkflowRun(repo: string, runId: number): Promise<WorkflowRun | null> {
    try {
      return await this.api<WorkflowRun>(`repos/${repo}/actions/runs/${runId}`);
    } catch (err: unknown) {
      if (isNotFound(err)) {
        return null;
      }
      throw err;
    }
  }

  public async getRunJobs(repo: string, runId: number): Promise<RunJob[]> {
    return this.listAll<RunJob>(`repos/${repo}/actions/runs/${runId}/jobs`, "jobs");
  }

  /** The log of a job without terminal sequences; empty when GitHub has none. */
  public async getJobLog(repo: string, jobId: number): Promise<string> {
    const url = `https://api.github.com/repos/${repo}/actions/jobs/${jobId}/logs`;
    try {
      let log: string;
      try {
        log = await this.run(url, ["api", url]);
      } catch (err: unknown) {
        const { stderr, message } = err as { stderr?: string; message?: string };
        if (!`${stderr ?? ""}${message ?? ""}`.includes(ESCAPE_REFUSAL)) throw err;
        log = await this.run(url, ["api", url, "--allow-escape-sequences"]);
      }
      return stripTerminalSequences(log);
    } catch (err: unknown) {
      if (isNotFound(err)) {
        return "";
      }
      throw err;
    }
  }

  public async getDefaultBranch(repo: string): Promise<string> {
    const res = await this.api<{ default_branch?: unknown }>(`repos/${repo}`);
    if (typeof res?.default_branch !== "string" || !res.default_branch) {
      throw new Error(`GitHub returned no default branch for ${repo}`);
    }
    return res.default_branch;
  }

  public async getPullRequest(repo: string, prNumber: number): Promise<PullRequest> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const res = await this.api<any>(`repos/${repo}/pulls/${prNumber}`);
    if (typeof res?.head?.sha !== "string" || typeof res?.base?.sha !== "string" || typeof res?.state !== "string") {
      throw new Error(`Unexpected response for pull request ${repo}#${prNumber}`);
    }
    return {
      number: res.number,
      html_url: res.html_url,
      state: res.state,
      draft: res.draft,
      head: { sha: res.head.sha, ref: res.head.ref, repo: res.head.repo?.full_name },
      base: { ref: res.base.ref, sha: res.base.sha },
      title: res.title,
      body: res.body,
      nodeId: typeof res.node_id === "string" ? res.node_id : undefined,
      merged: res.merged === true,
      mergeCommitSha: typeof res.merge_commit_sha === "string" ? res.merge_commit_sha : undefined,
      autoMerge: Boolean(res.auto_merge),
      mergedAt: typeof res.merged_at === "string" ? res.merged_at : undefined,
      closedAt: typeof res.closed_at === "string" ? res.closed_at : undefined
    };
  }

  public async listCheckRuns(repo: string, sha: string): Promise<CheckRun[]> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const runs = await this.listAll<any>(`repos/${repo}/commits/${sha}/check-runs`, "check_runs");
    return runs.map((run) => ({
      name: String(run.name),
      status: String(run.status),
      conclusion: typeof run.conclusion === "string" ? run.conclusion : null,
      appId: typeof run.app?.id === "number" ? run.app.id : null,
      ...(typeof run.output?.title === "string" ? { outputTitle: run.output.title } : {}),
      ...(typeof run.output?.summary === "string" ? { outputSummary: run.output.summary } : {})
    }));
  }

  public async listCommitStatuses(repo: string, sha: string): Promise<CommitStatus[]> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const statuses = await this.listAll<any>(`repos/${repo}/commits/${sha}/status`, "statuses");
    return statuses.map((status) => ({
      context: String(status.context),
      state: String(status.state),
      description: String(status.description ?? ""),
      updatedAt: String(status.updated_at ?? "")
    }));
  }

  public async compareCommits(repo: string, base: string, head: string): Promise<CompareResult> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const res = await this.api<any>(`repos/${repo}/compare/${base}...${head}`);
    if (typeof res?.merge_base_commit?.sha !== "string" || !Array.isArray(res?.files)) {
      throw new Error(`Unexpected response comparing ${base}...${head} in ${repo}`);
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const files: CompareFile[] = res.files.map((file: any) => ({
      filename: String(file.filename),
      status: String(file.status),
      previousFilename: typeof file.previous_filename === "string" ? file.previous_filename : undefined,
      additions: Number(file.additions),
      deletions: Number(file.deletions)
    }));
    return { mergeBaseSha: res.merge_base_commit.sha, files, truncated: files.length >= MAX_COMPARE_FILES };
  }

  public async listFileModes(repo: string, sha: string): Promise<Map<string, string>> {
    const commit = await this.getCommit(repo, sha);
    if (!commit) {
      throw new Error(`Commit ${sha} not found in ${repo}`);
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const res = await this.api<any>(`repos/${repo}/git/trees/${commit.tree.sha}?recursive=1`);
    if (!Array.isArray(res?.tree) || res.truncated) {
      throw new Error(`Could not list the complete tree of ${sha} in ${repo}`);
    }
    const modes = new Map<string, string>();
    for (const entry of res.tree) {
      if (entry.type !== "tree") {
        modes.set(String(entry.path), String(entry.mode));
      }
    }
    return modes;
  }

  public async getViewerLogin(): Promise<string> {
    const res = await this.api<{ login?: unknown }>("user");
    if (typeof res?.login !== "string" || !res.login) {
      throw new Error("GitHub returned no login for the authenticated user");
    }
    return res.login;
  }

  public async listIssueComments(repo: string, issueNumber: number): Promise<IssueComment[]> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const comments = await this.listAll<any>(`repos/${repo}/issues/${issueNumber}/comments`);
    return comments.map((c) => ({ id: c.id, body: c.body ?? "", author: c.user?.login ?? "" }));
  }

  public async createIssueComment(repo: string, issueNumber: number, body: string): Promise<void> {
    await this.api(`repos/${repo}/issues/${issueNumber}/comments`, undefined, { body });
  }

  public async updateIssueComment(repo: string, commentId: number, body: string): Promise<void> {
    await this.api(`repos/${repo}/issues/comments/${commentId}`, undefined, { body }, "PATCH");
  }

  public async getRepoInfo(repo: string): Promise<RepoInfo> {
    const res = await this.api<{ fork?: unknown; default_branch?: unknown; allow_auto_merge?: unknown }>(`repos/${repo}`);
    if (typeof res?.default_branch !== "string" || !res.default_branch) {
      throw new Error(`GitHub returned no default branch for ${repo}`);
    }
    return { fork: res.fork === true, defaultBranch: res.default_branch, allowAutoMerge: res.allow_auto_merge === true };
  }

  public async setAutoMergeAllowed(repo: string, allowed: boolean): Promise<void> {
    await this.api(`repos/${repo}`, undefined, { allow_auto_merge: allowed }, "PATCH");
  }

  public async listRulesets(repo: string): Promise<Ruleset[]> {
    const rulesets = await this.listAll<Ruleset>(`repos/${repo}/rulesets?includes_parents=false`);
    return rulesets.map((r) => ({ id: r.id, name: r.name }));
  }

  public async getRuleset(repo: string, id: number): Promise<Ruleset> {
    return this.api<Ruleset>(`repos/${repo}/rulesets/${id}`);
  }

  public async createRuleset(repo: string, body: RulesetBody): Promise<Ruleset> {
    return this.api<Ruleset>(`repos/${repo}/rulesets`, undefined, body, "POST");
  }

  public async updateRuleset(repo: string, id: number, body: RulesetBody): Promise<Ruleset> {
    return this.api<Ruleset>(`repos/${repo}/rulesets/${id}`, undefined, body, "PUT");
  }

  public async createCommitStatus(repo: string, sha: string, status: CommitStatusInput): Promise<void> {
    await this.api(`repos/${repo}/statuses/${sha}`, undefined, {
      state: status.state,
      context: status.context,
      description: status.description,
      target_url: status.targetUrl
    });
  }

  public async markReadyForReview(repo: string, prNumber: number): Promise<void> {
    const mutation = "mutation($id: ID!) { markPullRequestReadyForReview(input: { pullRequestId: $id }) { pullRequest { id } } }";
    await this.graphql(mutation, { id: await this.nodeId(repo, prNumber) });
  }

  public async enableAutoMerge(repo: string, prNumber: number, expectedHeadOid: string): Promise<void> {
    const mutation =
      "mutation($id: ID!, $oid: GitObjectID!) { enablePullRequestAutoMerge(input: { pullRequestId: $id, mergeMethod: SQUASH, expectedHeadOid: $oid }) { pullRequest { id } } }";
    await this.graphql(mutation, { id: await this.nodeId(repo, prNumber), oid: expectedHeadOid });
  }

  public async disableAutoMerge(repo: string, prNumber: number): Promise<void> {
    const mutation = "mutation($id: ID!) { disablePullRequestAutoMerge(input: { pullRequestId: $id }) { pullRequest { id } } }";
    await this.graphql(mutation, { id: await this.nodeId(repo, prNumber) });
  }

  private async nodeId(repo: string, prNumber: number): Promise<string> {
    const { nodeId } = await this.getPullRequest(repo, prNumber);
    if (!nodeId) throw new Error(`GitHub returned no node id for ${repo}#${prNumber}`);
    return nodeId;
  }

  /** GraphQL answers 200 with an `errors` list when it refuses. */
  private async graphql(query: string, variables: Record<string, unknown>): Promise<void> {
    const res = await this.api<{ errors?: Array<{ message?: string }> }>("graphql", undefined, { query, variables });
    if (res?.errors?.length) {
      throw new Error(`GitHub GraphQL refused: ${res.errors.map((e) => e.message).join("; ")}`);
    }
  }
}
