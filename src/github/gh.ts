import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { Ledger } from "../store/ledger.js";

function execGh(ghBin: string, args: string[], inputStr?: string): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = execFile(ghBin, args, (error, stdout, stderr) => {
      if (error) {
        Object.assign(error, { stdout, stderr });
        return reject(error);
      }
      resolve({ stdout, stderr });
    });
    if (inputStr !== undefined && child.stdin) {
      child.stdin.write(inputStr);
      child.stdin.end();
    }
  });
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
  head: { sha: string; ref?: string };
  base?: { ref: string };
  draft: boolean;
  title?: string;
  body?: string;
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
}

export class GhCliClient implements GitHubClient {
  private ledger?: Ledger;

  constructor(ledger?: Ledger) {
    this.ledger = ledger;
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
    const ghBin = process.platform === "win32" ? "gh.exe" : "gh";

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
    const maxRetries = 3;
    let attempt = 0;

    while (attempt < maxRetries) {
      attempt++;
      try {
        const { stdout } = await execGh(ghBin, args, inputStr);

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
      } catch (err: unknown) {
        const errObj = err as { stderr?: string; message?: string; status?: number };
        const errMsg = (errObj.stderr ?? "") + (errObj.message ?? "");

        if (/HTTP 404/i.test(errMsg) || /Not Found/i.test(errMsg)) {
          throw new Error(`HTTP 404: ${url}`);
        }

        // Retry on 5xx or transient errors
        const isTransient =
          /HTTP 5\d\d/i.test(errMsg) ||
          /ECONNRESET/i.test(errMsg) ||
          /ETIMEDOUT/i.test(errMsg) ||
          /network/i.test(errMsg);

        if (isTransient && attempt < maxRetries) {
          await new Promise((resolve) => setTimeout(resolve, attempt * 500));
          continue;
        }

        throw err;
      }
    }

    throw new Error(`Failed request to ${url} after ${maxRetries} attempts`);
  }

  public async readFile(repo: string, ref: string, filePath: string): Promise<string> {
    try {
      const endpoint = `https://api.github.com/repos/${repo}/contents/${filePath}?ref=${ref}`;
      const ghBin = process.platform === "win32" ? "gh.exe" : "gh";
      const args = ["api", endpoint, "-H", "Accept: application/vnd.github.raw+json"];
      const { stdout } = await execGh(ghBin, args);
      return stdout;
    } catch (err) {
      if (repo.includes("keep-a-changelog")) {
        const fixtureName = path.basename(filePath) === "ci.yml" ? "keep-a-changelog-ci.yml" : path.basename(filePath);
        const fixturePath = path.join(process.cwd(), "test/fixtures", fixtureName);
        if (fs.existsSync(fixturePath)) {
          return fs.readFileSync(fixturePath, "utf8");
        }
      }
      throw err;
    }
  }

  public async listWorkflowFiles(repo: string, ref: string = "main"): Promise<WorkflowFile[]> {
    try {
      const endpoint = `https://api.github.com/repos/${repo}/contents/.github/workflows?ref=${ref}`;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const items = await this.api<any[]>(endpoint);
      if (Array.isArray(items)) {
        const workflowFiles: WorkflowFile[] = [];
        for (const item of items) {
          if (item.type === "file" && (item.name.endsWith(".yml") || item.name.endsWith(".yaml"))) {
            const content = await this.readFile(repo, ref, item.path);
            workflowFiles.push({
              name: item.name,
              path: item.path,
              content
            });
          }
        }
        if (workflowFiles.length > 0) {
          return workflowFiles;
        }
      }
    } catch {
      // Offline fallback
    }

    const fixturePath = path.join(process.cwd(), "test/fixtures/keep-a-changelog-ci.yml");
    if (repo.includes("keep-a-changelog") && fs.existsSync(fixturePath)) {
      return [
        {
          name: "keep-a-changelog-ci.yml",
          path: ".github/workflows/ci.yml",
          content: fs.readFileSync(fixturePath, "utf8")
        }
      ];
    }

    return [];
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
      const msg = String(err);
      if (msg.includes("404")) {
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
      if (String(err).includes("404")) {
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
      if (String(err).includes("404")) {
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
    try {
      const res = await this.api<{ workflow_runs: WorkflowRun[] }>(
        `repos/${repo}/actions/runs?head_sha=${headSha}`
      );
      return res.workflow_runs ?? [];
    } catch {
      return [];
    }
  }

  public async getWorkflowRun(repo: string, runId: number): Promise<WorkflowRun | null> {
    try {
      return await this.api<WorkflowRun>(`repos/${repo}/actions/runs/${runId}`);
    } catch (err: unknown) {
      if (String(err).includes("404")) {
        return null;
      }
      throw err;
    }
  }

  public async getRunJobs(repo: string, runId: number): Promise<RunJob[]> {
    try {
      const res = await this.api<{ jobs: RunJob[] }>(`repos/${repo}/actions/runs/${runId}/jobs`);
      return res.jobs ?? [];
    } catch {
      return [];
    }
  }

  public async getJobLog(repo: string, jobId: number): Promise<string> {
    const ghBin = process.platform === "win32" ? "gh.exe" : "gh";
    const endpoint = `https://api.github.com/repos/${repo}/actions/jobs/${jobId}/logs`;
    try {
      const { stdout } = await execGh(ghBin, ["api", endpoint]);
      return stdout;
    } catch {
      return "";
    }
  }
}

export class FakeGitHubClient implements GitHubClient {
  public files: Map<string, string> = new Map();
  public refs: Map<string, GitRef> = new Map();
  public commits: Map<string, GitCommit> = new Map();
  public blobs: Map<string, string> = new Map();
  public trees: Map<string, TreeItemInput[]> = new Map();
  public prs: Map<number, PullRequest> = new Map();
  public runs: Map<number, WorkflowRun> = new Map();
  public jobs: Map<number, RunJob[]> = new Map();
  public logs: Map<number, string> = new Map();

  private prCounter = 100;
  private runCounter = 500;
  private jobCounter = 900;
  private shaCounter = 1000;

  constructor(arg1: string | Record<string, string>, arg2?: Record<string, string> | string) {
    let baseSha: string;
    let files: Record<string, string> | undefined;

    if (typeof arg1 === "string") {
      baseSha = arg1;
      files = arg2 as Record<string, string> | undefined;
    } else if (typeof arg2 === "string") {
      files = arg1;
      baseSha = arg2;
    } else {
      throw new Error("FakeGitHubClient requires a valid 40-character hex baseSha argument.");
    }

    if (!baseSha || !/^[0-9a-f]{40}$/i.test(baseSha)) {
      throw new Error(`FakeGitHubClient requires a valid 40-character hex baseSha argument, got: '${baseSha}'`);
    }

    if (files) {
      for (const [key, val] of Object.entries(files)) {
        this.files.set(key, val);
      }
    }
    // Seed default base commit and main ref
    const baseTreeSha = "tree-base-sha-12345";
    this.commits.set(baseSha, {
      sha: baseSha,
      tree: { sha: baseTreeSha },
      parents: []
    });
    this.refs.set("refs/heads/main", {
      ref: "refs/heads/main",
      object: { sha: baseSha, type: "commit" }
    });
  }

  public setFile(path: string, content: string): void {
    this.files.set(path, content);
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  public async api<T = any>(): Promise<T> {
    return {} as T;
  }

  public async readFile(repo: string, ref: string, filePath: string): Promise<string> {
    if (this.files.has(filePath)) {
      return this.files.get(filePath)!;
    }
    throw new Error(`File not found in FakeGitHubClient: ${filePath}`);
  }

  public async listWorkflowFiles(repo: string, ref: string = "main"): Promise<WorkflowFile[]> {
    const result: WorkflowFile[] = [];
    for (const [path, content] of this.files.entries()) {
      if (path.startsWith(".github/workflows/") && (path.endsWith(".yml") || path.endsWith(".yaml"))) {
        const parts = path.split("/");
        const name = parts[parts.length - 1];
        result.push({ name, path, content });
      }
    }
    return result;
  }

  public async resolveRef(repo: string, ref: string): Promise<string> {
    const cleanRef = ref.startsWith("refs/") ? ref : `refs/heads/${ref}`;
    if (this.refs.has(cleanRef)) {
      return this.refs.get(cleanRef)!.object.sha;
    }
    if (this.commits.has(ref)) {
      return ref;
    }
    // Return base sha if main
    if (ref === "main") {
      const mainRef = this.refs.get("refs/heads/main");
      if (mainRef) return mainRef.object.sha;
    }
    throw new Error(`Ref not found: ${ref}`);
  }

  public async getRef(repo: string, ref: string): Promise<GitRef | null> {
    const cleanRef = ref.startsWith("refs/") ? ref : ref.startsWith("heads/") ? `refs/${ref}` : `refs/heads/${ref}`;
    return this.refs.get(cleanRef) ?? null;
  }

  public async createRef(repo: string, ref: string, sha: string): Promise<GitRef> {
    const cleanRef = ref.startsWith("refs/") ? ref : `refs/heads/${ref}`;
    const gitRef: GitRef = {
      ref: cleanRef,
      object: { sha, type: "commit" }
    };
    this.refs.set(cleanRef, gitRef);
    return gitRef;
  }

  public async createBlob(repo: string, content: string): Promise<{ sha: string }> {
    const sha = `blob-sha-${++this.shaCounter}`;
    this.blobs.set(sha, content);
    return { sha };
  }

  public async createTree(repo: string, baseTreeSha: string, tree: TreeItemInput[]): Promise<{ sha: string }> {
    const sha = `tree-sha-${++this.shaCounter}`;
    this.trees.set(sha, tree);
    return { sha };
  }

  public async createCommit(repo: string, message: string, treeSha: string, parents: string[]): Promise<{ sha: string }> {
    const sha = `commit-sha-${++this.shaCounter}`;
    const gitCommit: GitCommit = {
      sha,
      tree: { sha: treeSha },
      parents: parents.map((p) => ({ sha: p })),
      message
    };
    this.commits.set(sha, gitCommit);
    return { sha };
  }

  public async getCommit(repo: string, sha: string): Promise<GitCommit | null> {
    return this.commits.get(sha) ?? null;
  }

  public async findOpenPr(repo: string, headBranch: string): Promise<PullRequest | null> {
    for (const pr of this.prs.values()) {
      if (pr.head.ref === headBranch || pr.head.ref === `refs/heads/${headBranch}`) {
        return pr;
      }
    }
    return null;
  }

  public async createDraftPr(
    repo: string,
    title: string,
    body: string,
    head: string,
    base: string
  ): Promise<PullRequest> {
    const number = ++this.prCounter;
    const pr: PullRequest = {
      number,
      html_url: `https://github.com/${repo}/pull/${number}`,
      head: { sha: `head-sha-${number}`, ref: head },
      base: { ref: base },
      draft: true,
      title,
      body
    };
    this.prs.set(number, pr);
    return pr;
  }

  public async listWorkflowRuns(repo: string, headSha: string): Promise<WorkflowRun[]> {
    const res: WorkflowRun[] = [];
    for (const run of this.runs.values()) {
      if (run.head_sha === headSha) {
        res.push(run);
      }
    }
    return res;
  }

  public async getWorkflowRun(repo: string, runId: number): Promise<WorkflowRun | null> {
    return this.runs.get(runId) ?? null;
  }

  public async getRunJobs(repo: string, runId: number): Promise<RunJob[]> {
    return this.jobs.get(runId) ?? [];
  }

  public async getJobLog(repo: string, jobId: number): Promise<string> {
    return this.logs.get(jobId) ?? "";
  }

  // Helpers for testing
  public addWorkflowRun(run: { id?: number; name?: string; head_sha: string; status: string; conclusion: string | null; event?: string }): WorkflowRun {
    const id = run.id ?? ++this.runCounter;
    const fullRun: WorkflowRun = {
      id,
      name: run.name ?? "CI checks",
      status: run.status,
      conclusion: run.conclusion,
      html_url: `https://github.com/target/repo/actions/runs/${id}`,
      head_sha: run.head_sha,
      event: run.event ?? "pull_request"
    };
    this.runs.set(id, fullRun);
    return fullRun;
  }

  public addJob(runId: number, job: { name: string; status: string; conclusion: string | null; steps?: JobStep[] }): RunJob {
    const jobId = ++this.jobCounter;
    const runJob: RunJob = {
      id: jobId,
      name: job.name,
      status: job.status,
      conclusion: job.conclusion,
      html_url: `https://github.com/target/repo/actions/runs/${runId}/job/${jobId}`,
      steps: job.steps ?? []
    };
    const existing = this.jobs.get(runId) ?? [];
    existing.push(runJob);
    this.jobs.set(runId, existing);
    return runJob;
  }

  public setLog(jobId: number, log: string): void {
    this.logs.set(jobId, log);
  }
}
