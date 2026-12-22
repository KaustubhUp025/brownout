// `tirion-audit.json` and the two kinds of `sonar.json` case. GitHub and git are only read.
import type { CheckRun, GitHubClient } from "../github/gh.js";
import { pinnedSonarCheck } from "../guard/provenance.js";
import { DrillIndex } from "./drill.js";
import { Runs, Source, lineSource, shaOrNull, sortBy } from "./types.js";

export type Git = (args: string[]) => Promise<string>;

export interface SonarCase {
  kind: "real";
  where: "brownout" | "target";
  repo: string;
  pr: number | null;
  rules: string[];
  before: { gate: string | null; issues: number | null; analysisId: string | null; sha: string | null };
  after: { gate: string | null; issues: number | null; analysisId: string | null; sha: string | null };
  fixedBy: "tirion" | "remediate" | null;
  source: Source | { file: string; commit: string };
}

export function targetCases(runs: Runs, drills: DrillIndex): SonarCase[] {
  const remediations = runs.lines.filter((l) => l.step === "sonar.remediation");
  return remediations
    .filter((l) => l.event === "completed" && l.data.gate === "OK" && drills.kindOf(l) === "real")
    .map((l) => {
      const { repo, oldHeadSha, newHeadSha, issueCount } = l.data;
      const pushed = remediations.find((p) => p.data.oldHeadSha === oldHeadSha && p.data.prNumber);
      const red = runs.verifications.find((v) => v.data.repo === repo && v.data.fixSha === oldHeadSha);
      const rules: string[] = (red?.data.sonarIssues ?? []).map((i: any) => String(i.rule));
      return {
        kind: "real" as const,
        where: "target" as const,
        repo: String(repo),
        pr: pushed?.data.prNumber ?? red?.data.prNumber ?? null,
        rules: sortBy([...new Set(rules)], (r) => [r]),
        before: { gate: "ERROR", issues: issueCount ?? null, analysisId: null, sha: shaOrNull(oldHeadSha) },
        after: { gate: "OK", issues: null, analysisId: null, sha: shaOrNull(newHeadSha) },
        fixedBy: "remediate" as const,
        source: lineSource(l)
      };
    });
}

interface Commit {
  sha: string;
  spec: string | null;
}

const isTirion = (subject: string, body: string) =>
  subject.trimEnd().endsWith("(built by Tirion)") || body.includes("written by Tirion from prompts/");

/** Every non-merge commit reachable from `head`, newest first by commit date, each once. */
async function tirionCommits(git: Git, head: string): Promise<Commit[]> {
  const log = await git([
    "log",
    "--no-merges",
    "--date-order",
    "--name-status",
    "--format=%x1e%H%x1f%s%x1f%b%x1f",
    head
  ]);
  const seen = new Set<string>();
  return log.split("\x1e").flatMap((entry) => {
    const [rawSha, subject = "", body = "", files = ""] = entry.split("\x1f");
    const sha = rawSha.trim();
    if (!sha || seen.has(sha) || !isTirion(subject, body)) return [];
    seen.add(sha);
    const named = `${subject}\n${body}`.match(/prompts\/[\w.-]+\.md/g) ?? [];
    const added = [...files.matchAll(/^A\t(prompts\/\S+\.md)/gm)].map((m) => m[1]);
    const specs = sortBy([...new Set([...named, ...added])], (s) => [s]);
    return [{ sha, spec: specs.join(", ") || null }];
  });
}

function failingRules(check: CheckRun): string[] {
  const text = `${check.outputTitle ?? ""}\n${check.outputSummary ?? ""}`;
  return [...new Set(text.match(/\b[a-z]+:S\d+\b/g) ?? [])];
}

const gateOf = (check: CheckRun | undefined): "OK" | "ERROR" | null => {
  if (check?.conclusion === "success") return "OK";
  return check?.conclusion === "failure" ? "ERROR" : null;
};

async function prChecks(gh: GitHubClient, repo: string, pr: number) {
  const commits: Array<{ sha: string; check?: CheckRun }> = [];
  for (let page = 1; ; page++) {
    const batch = await gh.api(`repos/${repo}/pulls/${pr}/commits?per_page=100&page=${page}`);
    if (!Array.isArray(batch)) throw new Error(`no commit list for pull request ${pr}`);
    for (const { sha } of batch) commits.push({ sha, check: pinnedSonarCheck(await gh.listCheckRuns(repo, sha)) });
    if (batch.length < 100) return commits;
  }
}

async function auditOne(gh: GitHubClient, repo: string, { sha, spec }: Commit, cases: Map<number, SonarCase>) {
  const record = {
    kind: "real" as const,
    spec,
    tirionCommit: sha,
    pr: null as number | null,
    gate: null as "OK" | "ERROR" | null,
    failingRules: [] as string[],
    fixCommit: null as string | null,
    reason: null as string | null,
    source: { file: "git log", commit: sha }
  };
  try {
    const pulls = await gh.api(`repos/${repo}/commits/${sha}/pulls`);
    if (!Array.isArray(pulls)) throw new Error("no pull request list");
    const pull = pulls.find((p: any) => p.merged_at);
    if (!pull) return { ...record, reason: "no merged pull request" };
    record.pr = pull.number;
    const commits = await prChecks(gh, repo, pull.number);
    record.gate = gateOf(pinnedSonarCheck(await gh.listCheckRuns(repo, pull.head.sha)));
    const red = commits.findIndex((c) => c.check?.conclusion === "failure");
    if (red < 0) return record;
    record.failingRules = failingRules(commits[red].check!);
    record.fixCommit = commits.slice(red + 1).find((c) => c.check?.conclusion === "success")?.sha ?? null;
    if (record.fixCommit) {
      cases.set(pull.number, {
        kind: "real",
        where: "brownout",
        repo,
        pr: pull.number,
        rules: record.failingRules,
        before: { gate: "ERROR", issues: null, analysisId: null, sha: commits[red].sha },
        after: { gate: "OK", issues: null, analysisId: null, sha: record.fixCommit },
        fixedBy: "tirion",
        source: record.source
      });
    }
    return record;
  } catch (err: unknown) {
    return { ...record, gate: null, reason: err instanceof Error ? err.message : String(err) };
  }
}

/** The head SHA of the repo's default branch on GitHub; local `main` is never updated on the machine that merges. */
async function defaultBranchHead(gh: GitHubClient, repo: string): Promise<string> {
  const info = await gh.api(`repos/${repo}`);
  const branch = typeof info?.default_branch === "string" ? info.default_branch : "";
  if (!branch) throw new Error(`GitHub gave no default branch for ${repo}`);
  const ref = branch.split("/").map(encodeURIComponent).join("/");
  const head = await gh.api(`repos/${repo}/branches/${ref}`);
  const sha = head?.commit?.sha;
  if (typeof sha !== "string" || !/^[0-9a-f]{40}$/i.test(sha)) throw new Error(`GitHub gave no head commit for ${repo} ${branch}`);
  return sha;
}

export async function buildAudit(gh: GitHubClient, git: Git) {
  const cases = new Map<number, SonarCase>();
  const records = [];
  try {
    const origin = await git(["remote", "get-url", "origin"]);
    const repo = /github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\s*$/.exec(origin)?.[1];
    if (!repo) throw new Error("origin is not a GitHub repository");
    const auditedMain = await defaultBranchHead(gh, repo);
    const local = await git(["cat-file", "-e", `${auditedMain}^{commit}`]).then(
      () => true,
      () => false
    );
    if (!local) throw new Error(`main ${auditedMain.slice(0, 7)} is not in the local repository; run git fetch`);
    for (const commit of await tirionCommits(git, auditedMain)) records.push(await auditOne(gh, repo, commit, cases));
    return { records, cases: [...cases.values()], status: "online", auditedMain: auditedMain as string | null };
  } catch (err: unknown) {
    return {
      records: [],
      cases: [],
      status: `failed: ${err instanceof Error ? err.message : String(err)}`,
      auditedMain: null
    };
  }
}
