import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeEvidence } from "../src/evidence/command.js";
import type { Git } from "../src/evidence/audit.js";
import type { CheckRun, GitHubClient } from "../src/github/gh.js";
import { SONAR_CONTEXT, SONAR_INTEGRATION_ID } from "../src/github/ready.js";
import { FakeGitHubClient } from "./fakes/FakeGitHubClient.js";

const REPO = "acme/brownout";
const OTHER_APP_ID = SONAR_INTEGRATION_ID + 1;
const sha = (digit: string) => digit.repeat(40);
const [A, B, C, P1, P2, P3, MAIN] = ["a", "b", "c", "1", "2", "3", "d"].map(sha);

let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "brownout-audit-"));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

interface LogEntry {
  sha: string;
  subject: string;
  body?: string;
  files?: string;
}

/** `git log --format=%x1e%H%x1f%s%x1f%b%x1f --name-status` as git prints it. */
const logText = (...entries: LogEntry[]) =>
  entries.map((e) => `\x1e${e.sha}\x1f${e.subject}\x1f${e.body ?? ""}\x1f\n${e.files ?? ""}`).join("");

const builtByTirion = (commit: string, subject = "Add a thing"): LogEntry => ({
  sha: commit,
  subject: `${subject} (built by Tirion)`,
  body: `Spec: prompts/${commit.slice(0, 2)}-thing.md\n`
});

interface FakeGitOptions {
  origin?: string;
  /** What a `git log` of the local branch named `main` would print: the stale one. */
  staleMainLog?: string;
  /** Whether GitHub's head SHA is in the local repository. */
  hasMain?: boolean;
}

function fakeGit(log: string | ((args: string[]) => string), { origin = `git@github.com:${REPO}.git`, staleMainLog = "", hasMain = true }: FakeGitOptions = {}) {
  const calls: string[][] = [];
  const git: Git = async (args) => {
    calls.push(args);
    if (args[0] === "remote") return `${origin}\n`;
    if (args[0] === "cat-file") {
      if (!hasMain) throw new Error("fatal: Not a valid object name");
      return "";
    }
    if (args[0] === "log") {
      const last = args[args.length - 1];
      if (last === MAIN) return typeof log === "function" ? log(args) : log;
      if (last === "main") return staleMainLog;
      throw new Error(`unexpected log revision: ${last}`);
    }
    if (args[0] === "rev-parse") return `${sha("f")}\n`;
    throw new Error(`unexpected git call: ${args.join(" ")}`);
  };
  return { git, calls };
}

const sonar = (conclusion: string | null, extra: Partial<CheckRun> = {}, appId: number | null = SONAR_INTEGRATION_ID): CheckRun => ({
  name: SONAR_CONTEXT,
  status: "completed",
  conclusion,
  appId,
  ...extra
});

/** A fake GitHub whose default branch is `main` with head `MAIN`. */
function newFake() {
  const gh = new FakeGitHubClient(sha("9"));
  gh.apiResponses.set(`repos/${REPO}`, { default_branch: "main" });
  gh.apiResponses.set(`repos/${REPO}/branches/main`, { commit: { sha: MAIN } });
  return gh;
}

/** One merged pull request for `commit`, whose own commits and their checks are given in order. */
function seedPull(
  gh: FakeGitHubClient,
  commit: string,
  number: number,
  prCommits: Array<{ sha: string; checks: CheckRun[] }>,
  headSha = prCommits[prCommits.length - 1].sha
) {
  gh.apiResponses.set(`repos/${REPO}/commits/${commit}/pulls`, [
    { number: number + 1000, merged_at: null, head: { sha: sha("e") } },
    { number, merged_at: "2026-12-21T10:00:00Z", head: { sha: headSha } }
  ]);
  gh.apiResponses.set(
    `repos/${REPO}/pulls/${number}/commits?per_page=100&page=1`,
    prCommits.map((c) => ({ sha: c.sha }))
  );
  for (const c of prCommits) gh.checkRuns.set(c.sha, c.checks);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

async function runAudit(gh: GitHubClient, git: Git, offline = false) {
  await writeEvidence({ root, runs: "runs", out: "evidence", offline, gh, git });
  const read = (name: string): Json => JSON.parse(fs.readFileSync(path.join(root, "evidence", name), "utf8"));
  const brownoutCases = (read("sonar.json").records as Json[]).filter((c) => c.where === "brownout");
  return { records: read("tirion-audit.json").records as Json[], brownoutCases, summary: read("summary.json").summary as Json };
}

const byCommit = (records: Json[], commit: string): Json => records.find((r) => r.tirionCommit === commit);

describe("brownout evidence: Tirion build audit", () => {
  it("lists a commit built by Tirion and one written from a spec, each with its spec, and no other", async () => {
    const { git } = fakeGit(
      logText(
        { sha: A, subject: "Add the audit (built by Tirion)", files: "A\tprompts/19-evidence.md\nM\tsrc/evidence/audit.ts\n" },
        { sha: B, subject: "Add the tests", body: "written by Tirion from prompts/19d-evidence-audit-tests.md\n" },
        { sha: C, subject: "Fix a typo", body: "Mentions prompts/01-x.md, but no one built this.\n" }
      )
    );
    const { records, summary } = await runAudit(newFake(), git);
    expect(records.map((r) => [r.tirionCommit, r.spec, r.kind])).toEqual([
      [A, "prompts/19-evidence.md", "real"],
      [B, "prompts/19d-evidence-audit-tests.md", "real"]
    ]);
    expect(records.map((r) => r.source)).toEqual([
      { file: "git log", commit: A },
      { file: "git log", commit: B }
    ]);
    expect(byCommit(records, C)).toBeUndefined();
    expect(summary.tirionAudit).toBe("online");
  });

  it("counts every wording of the label and not a mere mention of Tirion", async () => {
    const [D, E] = ["4", "5"].map(sha);
    const { git } = fakeGit(
      logText(
        { sha: A, subject: "Add the spec", body: "Spec: prompts/32-thing.md\n\nBuilt by Tirion.\n" },
        { sha: B, subject: "Fix the docs (built by Tirion); docs updated", body: "Spec: prompts/33-docs.md\n" },
        { sha: C, subject: "Add the audit (built by Tirion)" },
        { sha: D, subject: "Add the tests", body: "written by Tirion from prompts/19d-evidence-audit-tests.md\n" },
        { sha: E, subject: "Fix a race", body: "take the Tirion lock before writing prompts/01-x.md\n" }
      )
    );
    const { records } = await runAudit(newFake(), git);
    expect(records.map((r) => [r.tirionCommit, r.spec])).toEqual([
      [A, "prompts/32-thing.md"],
      [B, "prompts/33-docs.md"],
      [C, null],
      [D, "prompts/19d-evidence-audit-tests.md"]
    ]);
    expect(byCommit(records, E)).toBeUndefined();
  });

  it("finds the red check on a pull request's first commit, the green one after it, and records the case", async () => {
    const gh = newFake();
    const planted = `ghp_${"a".repeat(36)}`;
    seedPull(gh, A, 7, [
      {
        sha: P1,
        checks: [
          sonar("failure", {
            outputTitle: "Quality Gate failed: typescript:S2871",
            outputSummary: `typescript:S1234 and typescript:S2871 again. Ask dev@example.com, see C:\\Users\\someone\\x, ${planted}`
          })
        ]
      },
      { sha: P2, checks: [sonar("success")] }
    ]);
    const { git } = fakeGit(logText(builtByTirion(A)));
    const { records, brownoutCases, summary } = await runAudit(gh, git);
    expect(records).toEqual([
      {
        kind: "real",
        spec: "prompts/aa-thing.md",
        tirionCommit: A,
        pr: 7,
        gate: "OK",
        failingRules: ["typescript:S2871", "typescript:S1234"],
        fixCommit: P2,
        reason: null,
        source: { file: "git log", commit: A }
      }
    ]);
    expect(brownoutCases).toEqual([
      {
        kind: "real",
        where: "brownout",
        repo: REPO,
        pr: 7,
        rules: ["typescript:S2871", "typescript:S1234"],
        before: { gate: "ERROR", issues: null, analysisId: null, sha: P1 },
        after: { gate: "OK", issues: null, analysisId: null, sha: P2 },
        fixedBy: "tirion",
        source: { file: "git log", commit: A }
      }
    ]);
    expect(summary.tirionAudit).toBe("online");
    for (const name of fs.readdirSync(path.join(root, "evidence"))) {
      const text = fs.readFileSync(path.join(root, "evidence", name), "utf8");
      for (const secret of [planted, "dev@example.com", "someone"]) expect(text).not.toContain(secret);
    }
  });

  it("takes the gate from the merged head, and the fix from the first green commit after the red one", async () => {
    const gh = newFake();
    seedPull(gh, A, 7, [
      { sha: P1, checks: [sonar("failure", { outputTitle: "typescript:S2871" })] },
      { sha: P2, checks: [sonar("success")] },
      { sha: P3, checks: [sonar("failure", { outputTitle: "typescript:S1234" })] }
    ]);
    const { git } = fakeGit(logText(builtByTirion(A)));
    const { records, brownoutCases } = await runAudit(gh, git);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ pr: 7, gate: "ERROR", failingRules: ["typescript:S2871"], fixCommit: P2 });
    expect(brownoutCases.map((c) => [c.before.sha, c.after.sha])).toEqual([[P1, P2]]);
  });

  it("keeps a pull request that was green throughout out of sonar.json", async () => {
    const gh = newFake();
    seedPull(gh, A, 7, [{ sha: P1, checks: [sonar("success")] }]);
    const { git } = fakeGit(logText(builtByTirion(A)));
    const { records, brownoutCases } = await runAudit(gh, git);
    expect(records[0]).toMatchObject({ pr: 7, gate: "OK", failingRules: [], fixCommit: null, reason: null });
    expect(brownoutCases).toEqual([]);
  });

  it("ignores a check run of the same name from another app", async () => {
    const gh = newFake();
    seedPull(gh, A, 9, [{ sha: P1, checks: [sonar("failure", { outputTitle: "typescript:S2871" }, OTHER_APP_ID)] }]);
    seedPull(gh, B, 10, [
      { sha: P2, checks: [sonar("failure", { outputTitle: "typescript:S2871" })] },
      { sha: P3, checks: [sonar("success", {}, OTHER_APP_ID)] }
    ]);
    const { git } = fakeGit(logText(builtByTirion(A), builtByTirion(B)));
    const { records, brownoutCases } = await runAudit(gh, git);
    expect(byCommit(records, A)).toMatchObject({ pr: 9, gate: null, failingRules: [], fixCommit: null, reason: null });
    expect(byCommit(records, B)).toMatchObject({ pr: 10, gate: null, failingRules: ["typescript:S2871"], fixCommit: null });
    expect(brownoutCases).toEqual([]);
  });

  it("gives null fields and a reason for a failed GitHub read, and still audits the other commits", async () => {
    const gh = newFake();
    gh.apiResponses.set(`repos/${REPO}/commits/${A}/pulls`, new Error("HTTP 500: boom"));
    seedPull(gh, B, 8, [
      { sha: P1, checks: [sonar("failure", { outputTitle: "typescript:S2871" })] },
      { sha: P2, checks: [sonar("success")] }
    ]);
    gh.apiResponses.set(`repos/${REPO}/commits/${C}/pulls`, [{ number: 9, merged_at: "2026-12-21T10:00:00Z", head: { sha: P3 } }]);
    gh.apiResponses.set(`repos/${REPO}/pulls/9/commits?per_page=100&page=1`, new Error("HTTP 502: bad gateway"));
    const { git } = fakeGit(logText(builtByTirion(A), builtByTirion(B), builtByTirion(C)));
    const { records, brownoutCases } = await runAudit(gh, git);
    expect(records.map((r) => r.tirionCommit)).toEqual([A, B, C]);
    expect(byCommit(records, A)).toMatchObject({
      pr: null,
      gate: null,
      failingRules: [],
      fixCommit: null,
      reason: "HTTP 500: boom"
    });
    expect(byCommit(records, C)).toMatchObject({ gate: null, failingRules: [], fixCommit: null, reason: "HTTP 502: bad gateway" });
    expect(byCommit(records, B)).toMatchObject({ pr: 8, gate: "OK", fixCommit: P2, reason: null });
    expect(brownoutCases.map((c) => c.pr)).toEqual([8]);
  });

  it("gives a reason when no merged pull request holds the commit", async () => {
    const gh = newFake();
    gh.apiResponses.set(`repos/${REPO}/commits/${A}/pulls`, [{ number: 5, merged_at: null, head: { sha: P1 } }]);
    const { git } = fakeGit(logText(builtByTirion(A)));
    const { records } = await runAudit(gh, git);
    expect(records[0]).toMatchObject({ pr: null, gate: null, fixCommit: null, reason: "no merged pull request" });
  });

  it("with --offline calls neither git nor GitHub, and writes no audit records", async () => {
    const fake = newFake();
    seedPull(fake, A, 7, [{ sha: P1, checks: [sonar("success")] }]);
    const touched: string[] = [];
    const gh = new Proxy(fake, {
      get(target, prop, receiver) {
        touched.push(String(prop));
        return Reflect.get(target, prop, receiver);
      }
    }) as GitHubClient;
    const { git, calls } = fakeGit(logText(builtByTirion(A)));
    const { records, brownoutCases, summary } = await runAudit(gh, git, true);
    expect(calls).toHaveLength(0);
    expect(touched).toEqual([]);
    expect(fake.apiCalls).toHaveLength(0);
    expect(records).toEqual([]);
    expect(brownoutCases).toEqual([]);
    expect(summary.tirionAudit).toBe("offline");
    const file = JSON.parse(fs.readFileSync(path.join(root, "evidence", "tirion-audit.json"), "utf8"));
    expect(file.records).toEqual([]);
  });

  it("gives git its arguments as an array, never one shell string", async () => {
    const gh = newFake();
    seedPull(gh, A, 7, [{ sha: P1, checks: [sonar("success")] }]);
    const { git, calls } = fakeGit(logText(builtByTirion(A)));
    await runAudit(gh, git);
    expect(calls.length).toBeGreaterThanOrEqual(3);
    for (const args of calls) {
      expect(Array.isArray(args)).toBe(true);
      expect(args.length).toBeGreaterThan(1);
      expect(args.every((arg) => typeof arg === "string")).toBe(true);
      expect(args[0]).not.toMatch(/\s/);
    }
    expect(calls).toContainEqual(["remote", "get-url", "origin"]);
    const logCall = calls.find((args) => args[0] === "log");
    expect(logCall).toContain("--no-merges");
    expect(logCall).not.toContain("--first-parent");
    expect(logCall?.[logCall.length - 1]).toBe(MAIN);
    expect(calls).toContainEqual(["cat-file", "-e", `${MAIN}^{commit}`]);
    expect(calls).toContainEqual(["rev-parse", "HEAD"]);
  });

  it("reports a failed audit, with no records, when origin is not a GitHub repository", async () => {
    const { git } = fakeGit(logText(builtByTirion(A)), { origin: "https://example.com/acme/brownout.git" });
    const { records, brownoutCases, summary } = await runAudit(newFake(), git);
    expect(records).toEqual([]);
    expect(brownoutCases).toEqual([]);
    expect(summary.tirionAudit).toBe("failed: origin is not a GitHub repository");
  });

  it("walks the head SHA of GitHub's default branch, never the word main, and records it as auditedMain", async () => {
    const gh = newFake();
    gh.apiResponses.set(`repos/${REPO}`, { default_branch: "trunk" });
    gh.apiResponses.set(`repos/${REPO}/branches/trunk`, { commit: { sha: MAIN } });
    seedPull(gh, A, 7, [{ sha: P1, checks: [sonar("success")] }]);
    const { git, calls } = fakeGit(logText(builtByTirion(A)));
    const { records } = await runAudit(gh, git);
    expect(records.map((r) => r.tirionCommit)).toEqual([A]);
    const logCalls = calls.filter((args) => args[0] === "log");
    expect(logCalls).toHaveLength(1);
    expect(logCalls[0].slice(0, 2)).toEqual(["log", "--no-merges"]);
    expect(logCalls[0]).not.toContain("--first-parent");
    expect(logCalls[0][logCalls[0].length - 1]).toBe(MAIN);
    expect(logCalls.flat()).not.toContain("main");
    expect(gh.apiCalls.slice(0, 2)).toEqual([`repos/${REPO}`, `repos/${REPO}/branches/trunk`]);
    const file = JSON.parse(fs.readFileSync(path.join(root, "evidence", "tirion-audit.json"), "utf8"));
    expect(file.generatedFrom.auditedMain).toBe(MAIN);
    expect(file.generatedFrom.commit).toBe(sha("f"));
  });

  it("does not care that local main is stale: the commits under GitHub's SHA are listed", async () => {
    const gh = newFake();
    seedPull(gh, A, 7, [{ sha: P1, checks: [sonar("success")] }]);
    seedPull(gh, B, 8, [{ sha: P2, checks: [sonar("success")] }]);
    const { git } = fakeGit(logText(builtByTirion(A), builtByTirion(B)), {
      staleMainLog: logText(builtByTirion(C))
    });
    const { records, summary } = await runAudit(gh, git);
    expect(records.map((r) => r.tirionCommit)).toEqual([A, B]);
    expect(byCommit(records, C)).toBeUndefined();
    expect(summary.tirionAudit).toBe("online");
  });

  it("audits a commit reachable only through a merge's second parent, and lists no commit twice", async () => {
    interface Node {
      entry: LogEntry;
      parents: string[];
      date: number;
    }
    // MAIN merges the PR branch (B, then A) into main (C): A and B are off the first-parent line.
    const graph = new Map<string, Node>([
      [MAIN, { entry: { sha: MAIN, subject: "Merge branch main into the PR" }, parents: [C, B], date: 5 }],
      [C, { entry: builtByTirion(C, "Brand"), parents: [], date: 1 }],
      [B, { entry: builtByTirion(B, "Second"), parents: [A], date: 4 }],
      [A, { entry: builtByTirion(A, "First"), parents: [], date: 3 }]
    ]);
    const walk = (args: string[]) => {
      const firstParent = args.includes("--first-parent");
      const noMerges = args.includes("--no-merges");
      const seen = new Set<string>();
      const visit = (id: string) => {
        if (seen.has(id)) return;
        seen.add(id);
        const node = graph.get(id)!;
        for (const parent of firstParent ? node.parents.slice(0, 1) : node.parents) visit(parent);
      };
      visit(MAIN);
      const nodes = [...seen].map((id) => graph.get(id)!).filter((n) => !noMerges || n.parents.length < 2);
      nodes.sort((x, y) => y.date - x.date);
      // A repeated entry must still be listed once.
      return logText(...nodes.map((n) => n.entry), ...nodes.slice(0, 1).map((n) => n.entry));
    };
    const gh = newFake();
    seedPull(gh, A, 7, [{ sha: P1, checks: [sonar("success")] }]);
    seedPull(gh, B, 8, [{ sha: P2, checks: [sonar("success")] }]);
    seedPull(gh, C, 9, [{ sha: P3, checks: [sonar("success")] }]);
    const { git, calls } = fakeGit(walk);
    const { records } = await runAudit(gh, git);
    expect(records.map((r) => [r.tirionCommit, r.pr])).toEqual([
      [B, 8],
      [A, 7],
      [C, 9]
    ]);
    expect(new Set(records.map((r) => r.tirionCommit)).size).toBe(records.length);
    const logCall = calls.find((args) => args[0] === "log");
    expect(logCall).toEqual(expect.arrayContaining(["--no-merges", "--date-order", "--name-status"]));
    expect(logCall).not.toContain("--first-parent");
    // On the first-parent line alone, A and B would be missing.
    const firstParentOnly = walk(["log", "--first-parent", MAIN]);
    expect(firstParentOnly).toContain(C);
    expect(firstParentOnly).not.toContain(A);
    expect(firstParentOnly).not.toContain(B);
  });

  it("fails with a git fetch hint, no records and no log call when GitHub's SHA is not local", async () => {
    const gh = newFake();
    seedPull(gh, A, 7, [{ sha: P1, checks: [sonar("success")] }]);
    const { git, calls } = fakeGit(logText(builtByTirion(A)), { hasMain: false });
    const { records, brownoutCases, summary } = await runAudit(gh, git);
    expect(summary.tirionAudit).toBe(`failed: main ${MAIN.slice(0, 7)} is not in the local repository; run git fetch`);
    expect(records).toEqual([]);
    expect(brownoutCases).toEqual([]);
    expect(calls.map((args) => args[0])).toEqual(["remote", "cat-file", "rev-parse"]);
    expect(calls.some((args) => args[0] === "fetch")).toBe(false);
    const file = JSON.parse(fs.readFileSync(path.join(root, "evidence", "tirion-audit.json"), "utf8"));
    expect(file.records).toEqual([]);
    expect(file.generatedFrom.auditedMain).toBeNull();
  });
});
