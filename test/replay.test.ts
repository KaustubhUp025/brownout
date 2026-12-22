import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { type JudgeFacts, KILL_POINTS, judge, parseKillPoint } from "../src/replay/run.js";
import { type Recording, findGit, git, gitEnv } from "../src/replay/remote.js";
import { type World, startWorld } from "../src/replay/world.js";

const REPO = "owner/repo";
const READY = "ready/ubuntu-26.04";
const SIGKILLED = { code: null, signal: "SIGKILL", killedByParent: true };
const CLEAN_EXIT = { code: 0, signal: null, killedByParent: false };

function goodFacts(killAt: JudgeFacts["killAt"]): JudgeFacts {
  const killed = killAt !== "none";
  const agent = killAt === "agent";
  return {
    killAt,
    killed,
    firstChildSigkilled: killed,
    childExits: killed ? [SIGKILLED, CLEAN_EXIT] : [CLEAN_EXIT],
    fixPullRequests: agent ? 0 : 1,
    modelCalls: 1,
    costUsd: 0.05,
    mainMoved: false,
    ledgerWritten: true,
    prefixIntact: true,
    stagesRunAgain: [],
    unknownEndpoints: [],
    guardDetail: agent ? undefined : "Merge Guard: pass, armed",
    stagesCompleted: agent ? ["scout", "canary", "diagnose"] : ["scout", "canary", "diagnose", "migrate", "verify", "guard"],
    readyGotFix: !agent,
    migrateNotRepeated: agent,
    recheckRegressed: false,
    stageFailed: false
  };
}

describe("judge", () => {
  it.each(["migrate", "agent", "none"] as const)("gives no failure for the facts of a good run (%s)", (killAt) => {
    expect(judge(goodFacts(killAt))).toEqual([]);
  });

  const oneChange: Array<[string, Partial<JudgeFacts>, RegExp]> = [
    ["no fix pull request", { fixPullRequests: 0 }, /0 fix pull requests/],
    ["two fix pull requests", { fixPullRequests: 2 }, /2 fix pull requests/],
    ["no paid call", { modelCalls: 0 }, /0 paid model calls/],
    ["two paid calls", { modelCalls: 2 }, /2 paid model calls/],
    ["main moved", { mainMoved: true }, /main moved/],
    ["a broken ledger prefix", { prefixIntact: false }, /not a prefix/],
    ["a stage run again", { stagesRunAgain: ["canary"] }, /ran again: canary/],
    ["an unknown endpoint", { unknownEndpoints: ["GET /nowhere"] }, /unknown endpoints: GET \/nowhere/],
    ["no ledger", { ledgerWritten: false }, /no night ledger/],
    ["no kill", { killed: false, firstChildSigkilled: false, childExits: [CLEAN_EXIT] }, /never reached/],
    ["a kill that was not SIGKILL", { firstChildSigkilled: false }, /not ended by SIGKILL/],
    ["a child with exit code 1", { childExits: [SIGKILLED, { code: 1, signal: null, killedByParent: false }] }, /child 2 exited with code 1/],
    ["a Guard that did not pass", { guardDetail: "Merge Guard: review, not armed" }, /Guard stage did not complete with a pass/],
    ["a Guard that did not complete", { guardDetail: undefined }, /Guard stage did not complete with a pass/],
    ["ready/ without the fix", { readyGotFix: false }, /ready\/ did not get the fix/],
    ["a stage that never completed", { stagesCompleted: ["scout", "canary", "diagnose", "migrate", "verify"] }, /never completed: guard/],
    ["a regressed re-check", { recheckRegressed: true }, /recheck\.regressed/],
    ["a failed stage", { stageFailed: true }, /stage\.failed/]
  ];

  it.each(oneChange)("reports a failure for %s", (_name, change, expected) => {
    const failures = judge({ ...goodFacts("migrate"), ...change });
    expect(failures.length).toBeGreaterThan(0);
    expect(failures.join("\n")).toMatch(expected);
  });

  it.each([
    ["a fix pull request", { fixPullRequests: 1 }, /1 fix pull requests were created, expected exactly 0/],
    ["a missing migrate.not_repeated", { migrateNotRepeated: false }, /migrate\.not_repeated/],
    ["a fix on ready/", { readyGotFix: true }, /ready\/ got the fix/]
  ] as Array<[string, Partial<JudgeFacts>, RegExp]>)("reports a failure for agent with %s", (_name, change, expected) => {
    const failures = judge({ ...goodFacts("agent"), ...change });
    expect(failures.join("\n")).toMatch(expected);
  });

  it("does not ask for a Guard pass, six stages or a clean re-check for agent", () => {
    const facts = { ...goodFacts("agent"), guardDetail: undefined, recheckRegressed: true, stageFailed: true };
    expect(judge(facts)).toEqual([]);
  });
});

describe("parseKillPoint", () => {
  it("defaults to migrate", () => {
    expect(parseKillPoint(undefined)).toBe("migrate");
    expect(parseKillPoint("")).toBe("migrate");
  });

  it("accepts every kill point and none", () => {
    for (const point of [...KILL_POINTS, "none"]) expect(parseKillPoint(point)).toBe(point);
  });

  it("throws an error that lists the valid values", () => {
    expect(() => parseKillPoint("lunch")).toThrow(/"lunch".*scout, canary, diagnose, agent, migrate, verify, guard, none/);
  });
});

describe("startWorld", () => {
  let dir = "";
  let world: World | undefined;

  afterEach(async () => {
    await world?.close();
    world = undefined;
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    dir = "";
  });

  function recording(sonarStatus: string): Recording {
    return {
      repo: REPO,
      baseSha: "0".repeat(40),
      from: "ubuntu-24.04",
      to: "ubuntu-26.04",
      canary: { old: [], new: [] },
      fix: { source: "test", sha: "0".repeat(40), changedFiles: [] },
      verify: { old: { jobs: [] }, new: { jobs: [] } },
      sonar: { status: sonarStatus, source: "test" },
      agent: { costMicros: 1000, source: "test" }
    };
  }

  async function start(sonarStatus = "OK") {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "replay-world-test-"));
    const bare = path.join(dir, "remote.git").replace(/\\/g, "/");
    const seed = path.join(dir, "seed");
    const env = { ...process.env, ...gitEnv(bare, REPO) };
    git(dir, ["init", "--bare", "-b", "main", bare], { env });
    git(dir, ["init", "-b", "main", seed], { env });
    fs.mkdirSync(path.join(seed, ".github", "workflows"), { recursive: true });
    fs.writeFileSync(path.join(seed, ".github", "workflows", "ci.yml"), "name: ci\n");
    fs.writeFileSync(path.join(seed, "README.md"), "base\n");
    git(seed, ["add", "-A"], { env });
    git(seed, ["commit", "-m", "base"], { env });
    const baseSha = git(seed, ["rev-parse", "HEAD"], { env });
    git(seed, ["push", bare, `main:refs/heads/main`, `main:refs/heads/${READY}`, "main:refs/heads/tm/canary/abc1234/ubuntu-26.04"], { env });
    git(seed, ["checkout", "-b", "fix"], { env });
    fs.writeFileSync(path.join(seed, "README.md"), "fixed\n");
    git(seed, ["commit", "-am", "fix"], { env });
    const fixSha = git(seed, ["rev-parse", "HEAD"], { env });
    git(seed, ["push", bare, "fix:refs/heads/tm/fix/x"], { env });
    world = await startWorld({ bare, recording: recording(sonarStatus) });
    const request = async (method: string, route: string, body?: unknown) => {
      const res = await fetch(`${world?.url}${route}`, {
        method,
        headers: { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body)
      });
      const text = await res.text();
      return { status: res.status, body: text.startsWith("{") || text.startsWith("[") ? JSON.parse(text) : text };
    };
    const rev = (ref: string) => git(bare, ["rev-parse", ref], { env });
    return { request, rev, baseSha, fixSha, world };
  }

  const repo = `/repos/${REPO}`;

  it("lists the workflows, which needs the revision before the path", async () => {
    const { request } = await start();
    const res = await request("GET", `${repo}/contents/.github/workflows?ref=main`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual([expect.objectContaining({ type: "file", name: "ci.yml", path: ".github/workflows/ci.yml" })]);
  });

  it("answers git/trees for a tree SHA and for a commit SHA", async () => {
    const { request, rev, baseSha } = await start();
    const tree = rev("main^{tree}");
    for (const sha of [tree, baseSha]) {
      const res = await request("GET", `${repo}/git/trees/${sha}`);
      expect(res.status).toBe(200);
      const paths = (res.body.tree as Array<{ path: string }>).map((e) => e.path);
      expect(paths).toContain("README.md");
      expect(paths).toContain(".github/workflows/ci.yml");
    }
  });

  it("counts fix pull requests from tm/fix/ and no other", async () => {
    const { request, world: w } = await start();
    const canary = await request("POST", `${repo}/pulls`, { title: "c", head: "tm/canary/abc1234/ubuntu-26.04", base: READY });
    expect(canary.status).toBe(201);
    expect(w.counts.fixPullRequests).toBe(0);
    const fix = await request("POST", `${repo}/pulls`, { title: "f", head: "tm/fix/x", base: READY });
    expect(fix.status).toBe(201);
    expect(w.counts.fixPullRequests).toBe(1);
  });

  it("answers an unknown endpoint with 501 and records it", async () => {
    const { request, world: w } = await start();
    const res = await request("GET", `${repo}/nowhere`);
    expect(res.status).toBe(501);
    expect(w.counts.unknownEndpoints).toEqual([`GET ${repo}/nowhere`]);
  });

  it("answers compare for two full SHAs with the changed file", async () => {
    const { request, baseSha, fixSha } = await start();
    const res = await request("GET", `${repo}/compare/${baseSha}...${fixSha}`);
    expect(res.status).toBe(200);
    expect(res.body.merge_base_commit.sha).toBe(baseSha);
    expect(res.body.files).toEqual([expect.objectContaining({ filename: "README.md", status: "modified" })]);
  });

  it("answers compare with a branch name instead of a SHA as an unknown endpoint", async () => {
    const { request, world: w, baseSha } = await start();
    const res = await request("GET", `${repo}/compare/main...${baseSha}`);
    expect(res.status).toBe(501);
    expect(w.counts.unknownEndpoints).toEqual([`GET ${repo}/compare/main...${baseSha}`]);
  });

  async function openArmedFixPull(s: Awaited<ReturnType<typeof start>>) {
    const created = await s.request("POST", `${repo}/pulls`, { title: "fix", body: "b", head: "tm/fix/x", base: READY });
    expect(created.body.number).toBe(1);
    const armed = await s.request("POST", "/graphql", {
      query: "mutation { enablePullRequestAutoMerge }",
      variables: { id: "PR_1", oid: s.fixSha }
    });
    expect(armed.body.errors).toBeUndefined();
  }

  it("does not land before the Guard and SonarQube are both successful, and never moves main", async () => {
    const s = await start();
    await openArmedFixPull(s);
    expect(s.rev(READY)).toBe(s.baseSha);

    await s.request("POST", `${repo}/statuses/${s.fixSha}`, { state: "pending", context: "brownout/guard" });
    await s.request("POST", `${repo}/statuses/${s.fixSha}`, { state: "failure", context: "brownout/guard" });
    expect(s.rev(READY)).toBe(s.baseSha);

    await s.request("POST", `${repo}/statuses/${s.fixSha}`, { state: "success", context: "brownout/guard" });
    expect(s.rev(READY)).not.toBe(s.baseSha);
    expect(s.rev(`${READY}^`)).toBe(s.baseSha);
    expect(s.rev("main")).toBe(s.baseSha);
    const pull = await s.request("GET", `${repo}/pulls/1`);
    expect(pull.body.merged).toBe(true);
  });

  it("does not land when the SonarQube gate failed", async () => {
    const s = await start("ERROR");
    await openArmedFixPull(s);
    await s.request("POST", `${repo}/statuses/${s.fixSha}`, { state: "success", context: "brownout/guard" });
    expect(s.rev(READY)).toBe(s.baseSha);
    expect(s.rev("main")).toBe(s.baseSha);
  });

  it("does not land a pull request that is not armed", async () => {
    const s = await start();
    await s.request("POST", `${repo}/pulls`, { title: "fix", head: "tm/fix/x", base: READY });
    await s.request("POST", `${repo}/statuses/${s.fixSha}`, { state: "success", context: "brownout/guard" });
    expect(s.rev(READY)).toBe(s.baseSha);
  });
});

describe("findGit", () => {
  const gitName = process.platform === "win32" ? "git.exe" : "git";
  const made: string[] = [];

  afterAll(() => {
    for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
  });

  function folderWithGit(parent: string): string {
    const dir = fs.mkdtempSync(path.join(parent, "find-git-"));
    made.push(dir);
    const file = path.join(dir, gitName);
    fs.writeFileSync(file, "");
    fs.chmodSync(file, 0o755);
    return dir;
  }

  const envOf = (...entries: string[]): NodeJS.ProcessEnv => ({ PATH: entries.join(path.delimiter) });

  it("skips empty, `.` and relative entries and takes the first absolute one", () => {
    const relative = path.relative(process.cwd(), folderWithGit(process.cwd()));
    expect(path.isAbsolute(relative)).toBe(false);
    const first = folderWithGit(os.tmpdir());
    const second = folderWithGit(os.tmpdir());
    expect(findGit(envOf("", ".", relative, first, second))).toBe(path.join(first, gitName));
  });

  it("throws when only unusable entries are left", () => {
    const relative = path.relative(process.cwd(), folderWithGit(process.cwd()));
    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), "find-git-empty-"));
    made.push(emptyDir);
    fs.mkdirSync(path.join(emptyDir, gitName));
    expect(() => findGit(envOf("", ".", relative, emptyDir))).toThrow("git was not found in PATH");
    expect(() => findGit({})).toThrow("git was not found in PATH");
  });

  it.skipIf(process.platform === "win32")("skips a file that is not executable", () => {
    const plain = folderWithGit(os.tmpdir());
    fs.chmodSync(path.join(plain, gitName), 0o644);
    const good = folderWithGit(os.tmpdir());
    expect(findGit(envOf(plain, good))).toBe(path.join(good, gitName));
  });

  it.skipIf(process.platform !== "win32")("reads the variable when it is called Path", () => {
    const dir = folderWithGit(os.tmpdir());
    expect(findGit({ Path: dir })).toBe(path.join(dir, gitName));
  });
});

describe("noNetwork", () => {
  it("refuses a request to another host and allows 127.0.0.1", () => {
    const module = path.resolve("dist/replay/noNetwork.js");
    if (!fs.existsSync(module)) throw new Error("dist/replay/noNetwork.js is missing: run npm run build first");
    const script = `
      import http from "node:http";
      await import(${JSON.stringify(pathToFileURL(module).href)});
      const server = http.createServer((_req, res) => res.end("local"));
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      const port = server.address().port;
      const out = [];
      try {
        await fetch("http://example.invalid/");
        out.push("REACHED");
      } catch (err) {
        out.push("REFUSED " + err.message);
      }
      out.push("LOCAL " + (await (await fetch("http://127.0.0.1:" + port + "/")).text()));
      server.close();
      console.log(out.join("\\n"));
    `;
    const res = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 30_000 });
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).toContain("REFUSED replay: the host example.invalid is refused");
    expect(res.stdout).toContain("LOCAL local");
    expect(res.stdout).not.toContain("REACHED");
  });
});

describe("the real replay", () => {
  const TOKENS: Record<string, string> = {
    GH_TOKEN: "ghp_replayTestToken0001",
    GITHUB_TOKEN: "ghp_replayTestToken0002",
    SONAR_TOKEN: "sqp_replayTestToken0003",
    BROWNOUT_ANTHROPIC_KEY: "sk-ant-replayTestToken0004",
    ANTHROPIC_API_KEY: "sk-ant-replayTestToken0005"
  };
  const POINTS = ["migrate", "agent", "guard"] as const;

  interface Outcome {
    code: number | null;
    output: string;
    folder: string | undefined;
    result?: Record<string, unknown>;
  }
  const outcomes = new Map<string, Outcome>();

  function runCli(point: string): Promise<Outcome> {
    return new Promise((resolve) => {
      const proc = spawn(process.execPath, ["dist/cli.js", "replay", "--kill-at", point], {
        env: { ...process.env, ...TOKENS },
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true
      });
      let output = "";
      proc.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
      proc.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
      proc.once("error", (err) => resolve({ code: null, output: `${output}\n${err.message}`, folder: undefined }));
      proc.once("close", (code) => {
        const folder = /^Folder \(kept\): (.+)$/m.exec(output)?.[1]?.trim();
        const file = folder && path.join(folder, "replay-result.json");
        const result = file && fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>) : undefined;
        resolve({ code, output, folder, result });
      });
    });
  }

  beforeAll(async () => {
    if (!fs.existsSync(path.resolve("dist/replay/child.js"))) throw new Error("dist/replay/child.js is missing: run npm run build first");
    const done = await Promise.all(POINTS.map(async (point) => [point, await runCli(point)] as const));
    for (const [point, outcome] of done) outcomes.set(point, outcome);
  }, 180_000);

  afterAll(() => {
    for (const { folder } of outcomes.values()) {
      // Only the folders this test's own runs made: a fresh `brownout-replay-` folder in the temp directory.
      if (folder && path.dirname(path.resolve(folder)) === path.resolve(os.tmpdir()) && path.basename(folder).startsWith("brownout-replay-")) {
        fs.rmSync(folder, { recursive: true, force: true });
      }
    }
  });

  const expected: Record<(typeof POINTS)[number], { fixPullRequests: number; readyGotFix: boolean }> = {
    migrate: { fixPullRequests: 1, readyGotFix: true },
    agent: { fixPullRequests: 0, readyGotFix: false },
    guard: { fixPullRequests: 1, readyGotFix: true }
  };

  it.each(POINTS)("--kill-at %s ends with exit code 0 and the expected counts", (point) => {
    const outcome = outcomes.get(point) as Outcome;
    expect(outcome.code, outcome.output).toBe(0);
    expect(outcome.result, outcome.output).toBeDefined();
    expect(outcome.result).toMatchObject({
      kind: "replay",
      killedAt: point,
      passed: true,
      failures: [],
      fixPullRequests: expected[point].fixPullRequests,
      paidModelCalls: 1,
      duplicatePullRequests: 0,
      doubleSpendUsd: 0,
      readyGotFix: expected[point].readyGotFix,
      mainUnchanged: true,
      ledgerPrefixIntact: true,
      stagesRunAgain: [],
      unknownEndpoints: []
    });
    expect(String(outcome.result?.exitSignal)).toMatch(/SIGKILL/);
  });

  it("keeps the tokens out of every file of the replay folders", () => {
    const needles = Object.values(TOKENS).map((value) => Buffer.from(value));
    const leaks: string[] = [];
    const scan = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) scan(full);
        else if (entry.isFile()) {
          const content = fs.readFileSync(full);
          if (needles.some((needle) => content.includes(needle))) leaks.push(full);
        }
      }
    };
    for (const point of POINTS) {
      const folder = outcomes.get(point)?.folder;
      expect(folder, `no replay folder for ${point}`).toBeDefined();
      scan(folder as string);
    }
    expect(leaks).toEqual([]);
  });
});
