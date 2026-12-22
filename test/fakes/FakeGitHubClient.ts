import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  GitHubClient,
  GitRef,
  GitCommit,
  TreeItemInput,
  PullRequest,
  WorkflowRun,
  RunJob,
  JobStep,
  WorkflowFile,
  CompareFile,
  CompareResult,
  IssueComment,
  CommitStatusInput,
  RepoInfo,
  CheckRun,
  CommitStatus,
  Ruleset,
  RulesetBody
} from "../../src/github/gh.js";

const execFileAsync = promisify(execFile);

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
  /** Files of commits that differ from `files`. Any other ref reads `files`. */
  public commitFiles: Map<string, Map<string, string>> = new Map();
  /** Non-default git file modes, by commit then path. */
  public fileModes: Map<string, Map<string, string>> = new Map();
  public comments: Map<number, IssueComment[]> = new Map();
  public viewerLogin = "brownout-bot";
  public repoInfo: RepoInfo = { fork: true, defaultBranch: "main", allowAutoMerge: false };
  public rulesets: Map<number, RulesetBody & { id: number }> = new Map();
  public statuses: Array<{ repo: string; sha: string; status: CommitStatusInput }> = [];
  /** Pull requests taken out of draft, and those with auto-merge armed, by number. */
  public readied: number[] = [];
  public armed: number[] = [];
  /** Pull requests whose auto-merge was turned off, by number. */
  public disarmed: number[] = [];
  /** The expectedHeadOid of each enableAutoMerge call. */
  public armedHeads: string[] = [];
  /** What GitHub reports on a commit, by SHA. */
  public checkRuns: Map<string, CheckRun[]> = new Map();
  public commitStatuses: Map<string, CommitStatus[]> = new Map();
  /** Every write asked of this client by the ready branch, setting, ruleset, status and arming calls, in order. */
  public writes: string[] = [];
  private rulesetCounter = 0;
  private commentCounter = 0;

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

  public setCommit(sha: string, parentSha: string, files: Record<string, string>): void {
    this.commits.set(sha, { sha, tree: { sha: `tree-of-${sha}` }, parents: [{ sha: parentSha }] });
    this.commitFiles.set(sha, new Map(Object.entries(files)));
  }

  private filesAt(ref: string): Map<string, string> {
    return this.commitFiles.get(ref) ?? this.files;
  }

  /** What `api` answers, by endpoint. An `Error` is thrown. An endpoint with no entry answers `{}`. */
  public apiResponses: Map<string, unknown> = new Map();
  /** Every endpoint asked of `api`, in order. */
  public apiCalls: string[] = [];

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  public async api<T = any>(endpoint?: string): Promise<T> {
    if (endpoint !== undefined) this.apiCalls.push(endpoint);
    if (endpoint === undefined || !this.apiResponses.has(endpoint)) return {} as T;
    const response = this.apiResponses.get(endpoint);
    if (response instanceof Error) throw response;
    return structuredClone(response) as T;
  }

  public async readFile(repo: string, ref: string, filePath: string): Promise<string> {
    if (this.filesAt(ref).has(filePath)) {
      return this.filesAt(ref).get(filePath)!;
    }
    throw new Error(`HTTP 404: File not found in FakeGitHubClient: ${filePath}`);
  }

  public async listWorkflowFiles(repo: string, ref: string = "main"): Promise<WorkflowFile[]> {
    const result: WorkflowFile[] = [];
    for (const [path, content] of this.filesAt(ref).entries()) {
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
    if (this.refs.has(cleanRef)) {
      return this.refs.get(cleanRef)!;
    }

    const localRepoPath = repo.startsWith("file://") ? repo.replace(/^file:\/\//, "").replace(/^\/([a-zA-Z]:)/, "$1") : repo;
    if (fs.existsSync(localRepoPath)) {
      try {
        const { stdout } = await execFileAsync("git", ["rev-parse", "--verify", cleanRef], { cwd: localRepoPath.replace(/\\/g, "/"), env: process.env });
        const sha = stdout.trim();
        if (sha && /^[0-9a-f]{40}$/i.test(sha)) {
          return { ref: cleanRef, object: { sha, type: "commit" } };
        }
      } catch {
        // ignore
      }
    }

    return null;
  }

  public async createRef(repo: string, ref: string, sha: string): Promise<GitRef> {
    const cleanRef = ref.startsWith("refs/") ? ref : `refs/heads/${ref}`;
    this.writes.push(`createRef ${repo} ${cleanRef}`);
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
    const entries = this.trees.get(treeSha);
    if (entries) {
      const files = new Map(this.filesAt(parents[0]));
      for (const entry of entries) {
        files.set(entry.path, this.blobs.get(entry.sha)!);
      }
      this.commitFiles.set(sha, files);
    }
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
      head: { sha: this.refs.get(`refs/heads/${head}`)?.object.sha ?? `head-sha-${number}`, ref: head, repo },
      base: { ref: base, sha: this.refs.get(`refs/heads/${base}`)?.object.sha },
      state: "open",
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

  public async getDefaultBranch(): Promise<string> {
    return "main";
  }

  public async getPullRequest(repo: string, prNumber: number): Promise<PullRequest> {
    const pr = this.prs.get(prNumber);
    if (!pr) throw new Error(`HTTP 404: ${repo}#${prNumber}`);
    return structuredClone(pr);
  }

  public async compareCommits(repo: string, base: string, head: string): Promise<CompareResult> {
    let ancestor: string | undefined = head;
    while (ancestor && ancestor !== base) {
      ancestor = this.commits.get(ancestor)?.parents[0]?.sha;
    }

    const before = this.filesAt(base);
    const after = this.filesAt(head);
    const lines = (text: string | undefined) => (text === undefined ? [] : text.split("\n"));
    const files: CompareFile[] = [];

    for (const filename of new Set([...before.keys(), ...after.keys()])) {
      const oldText = before.get(filename);
      const newText = after.get(filename);
      if (oldText === newText) continue;
      files.push({
        filename,
        status: oldText === undefined ? "added" : newText === undefined ? "removed" : "modified",
        additions: lines(newText).filter((l) => !lines(oldText).includes(l)).length,
        deletions: lines(oldText).filter((l) => !lines(newText).includes(l)).length
      });
    }
    return { mergeBaseSha: ancestor ?? "0".repeat(40), files, truncated: false };
  }

  public async listFileModes(repo: string, sha: string): Promise<Map<string, string>> {
    const modes = new Map(Array.from(this.filesAt(sha).keys(), (file) => [file, "100644"]));
    for (const [file, mode] of this.fileModes.get(sha) ?? []) {
      modes.set(file, mode);
    }
    return modes;
  }

  public async getViewerLogin(): Promise<string> {
    return this.viewerLogin;
  }

  public async listIssueComments(repo: string, issueNumber: number): Promise<IssueComment[]> {
    return this.comments.get(issueNumber) ?? [];
  }

  public async createIssueComment(repo: string, issueNumber: number, body: string): Promise<void> {
    const list = this.comments.get(issueNumber) ?? [];
    list.push({ id: ++this.commentCounter, body, author: this.viewerLogin });
    this.comments.set(issueNumber, list);
  }

  public async updateIssueComment(repo: string, commentId: number, body: string): Promise<void> {
    const comment = Array.from(this.comments.values()).flat().find((c) => c.id === commentId);
    if (!comment) throw new Error(`HTTP 404: comment ${commentId}`);
    comment.body = body;
  }

  public async getRepoInfo(): Promise<RepoInfo> {
    return structuredClone(this.repoInfo);
  }

  public async setAutoMergeAllowed(repo: string, allowed: boolean): Promise<void> {
    this.writes.push(`setAutoMergeAllowed ${repo} ${allowed}`);
    this.repoInfo.allowAutoMerge = allowed;
  }

  public async listRulesets(): Promise<Ruleset[]> {
    return Array.from(this.rulesets.values(), ({ id, name }) => ({ id, name }));
  }

  public async getRuleset(repo: string, id: number): Promise<Ruleset> {
    const ruleset = this.rulesets.get(id);
    if (!ruleset) throw new Error(`HTTP 404: ruleset ${id}`);
    return structuredClone(ruleset);
  }

  public async createRuleset(repo: string, body: RulesetBody): Promise<Ruleset> {
    this.writes.push(`createRuleset ${repo} ${body.name}`);
    const stored = { ...structuredClone(body), id: ++this.rulesetCounter };
    this.rulesets.set(stored.id, stored);
    return structuredClone(stored);
  }

  public async updateRuleset(repo: string, id: number, body: RulesetBody): Promise<Ruleset> {
    this.writes.push(`updateRuleset ${repo} ${id}`);
    const stored = { ...structuredClone(body), id };
    this.rulesets.set(id, stored);
    return structuredClone(stored);
  }

  public async createCommitStatus(repo: string, sha: string, status: CommitStatusInput): Promise<void> {
    this.writes.push(`createCommitStatus ${repo} ${sha} ${status.context} ${status.state}`);
    this.statuses.push({ repo, sha, status });
  }

  public async listCheckRuns(repo: string, sha: string): Promise<CheckRun[]> {
    return structuredClone(this.checkRuns.get(sha) ?? []);
  }

  public async listCommitStatuses(repo: string, sha: string): Promise<CommitStatus[]> {
    return structuredClone(this.commitStatuses.get(sha) ?? []);
  }

  public async markReadyForReview(repo: string, prNumber: number): Promise<void> {
    this.writes.push(`markReadyForReview ${repo} ${prNumber}`);
    const pr = this.prs.get(prNumber);
    if (!pr) throw new Error(`HTTP 404: ${repo}#${prNumber}`);
    pr.draft = false;
    this.readied.push(prNumber);
  }

  /** The contexts the rulesets require, without the Guard's own. */
  private otherRequiredChecks(): string[] {
    return Array.from(this.rulesets.values())
      .flatMap((ruleset) => ruleset.rules)
      .filter((rule) => rule.type === "required_status_checks")
      .flatMap((rule) => (rule.parameters?.required_status_checks ?? []) as Array<{ context: string }>)
      .map((check) => check.context)
      .filter((context) => context !== "brownout/guard");
  }

  private isGreen(sha: string, context: string): boolean {
    const byCheckRun = (this.checkRuns.get(sha) ?? []).some((c) => c.name === context && c.conclusion === "success");
    const byStatus = (this.commitStatuses.get(sha) ?? []).some((s) => s.context === context && s.state === "success");
    return byCheckRun || byStatus;
  }

  /** GitHub refuses to arm a pull request that could merge already. With no other required check, the Guard decides. */
  private isCleanStatus(sha: string): boolean {
    const guard = this.statuses.filter((s) => s.sha === sha && s.status.context === "brownout/guard").at(-1);
    return guard?.status.state === "success" && this.otherRequiredChecks().every((context) => this.isGreen(sha, context));
  }

  public async enableAutoMerge(repo: string, prNumber: number, expectedHeadOid: string): Promise<void> {
    this.writes.push(`enableAutoMerge ${repo} ${prNumber}`);
    this.armedHeads.push(expectedHeadOid);
    const pr = this.prs.get(prNumber);
    if (!pr) throw new Error(`HTTP 404: ${repo}#${prNumber}`);
    if (pr.head.sha !== expectedHeadOid) throw new Error(`GitHub refused: ${repo}#${prNumber} head is not ${expectedHeadOid}`);
    if (pr.draft) throw new Error(`GitHub refused: ${repo}#${prNumber} is a draft`);
    if (this.isCleanStatus(expectedHeadOid)) throw new Error("Pull request is in clean status");
    pr.autoMerge = true;
    this.armed.push(prNumber);
  }

  public async disableAutoMerge(repo: string, prNumber: number): Promise<void> {
    this.writes.push(`disableAutoMerge ${repo} ${prNumber}`);
    const pr = this.prs.get(prNumber);
    if (!pr) throw new Error(`HTTP 404: ${repo}#${prNumber}`);
    pr.autoMerge = false;
    this.disarmed.push(prNumber);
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
