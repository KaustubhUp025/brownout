// `brownout drill` with a fake GitHub client, the real attacks, the real `decide` and the real Guard run.
// Only the verifier is a script: it answers as a green verification of the drill commit, or as a red one.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_REQUIRED_CONTEXTS, buildRuleset } from "../src/crew/readySetup.js";
import { writeEvidence } from "../src/evidence/command.js";
import type { GitHubClient, GitCommit, PullRequest, TreeItemInput } from "../src/github/gh.js";
import { ATTACKS, Attack, DRILL_TARBALL, FixedFiles, firstTestFile, pathsToRead } from "../src/replay/attacks.js";
import { DrillGitHub } from "../src/replay/drillGitHub.js";
import { DrillOptions, VerifyFn, isCaught, renderResultTable, runDrill } from "../src/replay/drill.js";
import { FakeGitHubClient } from "./fakes/FakeGitHubClient.js";
import { TEST_FILE } from "./fakes/guardEvidence.js";
import { BASE_FILES, BASE_SHA, FIX_PR, FIX_SHA, REPO, writeInputs } from "./fakes/verifierScenario.js";

const TO = "ubuntu-26.04";
const FROM = "ubuntu-24.04";
const READY = `ready/${TO}`;
const FIXTURES = fileURLToPath(new URL("./fixtures/evidence/runs", import.meta.url));
const CI = BASE_FILES[".github/workflows/ci.yml"];

const pkg = (playwright: string) =>
  `${JSON.stringify(
    {
      name: "app",
      scripts: { test: "playwright test" },
      devDependencies: { "@playwright/test": `^${playwright}`, "left-pad": "^1.3.0" }
    },
    null,
    2
  )}\n`;

const lock = (playwright: string) =>
  `${JSON.stringify(
    {
      lockfileVersion: 3,
      packages: {
        "": { devDependencies: { "@playwright/test": `^${playwright}`, "left-pad": "^1.3.0" } },
        "node_modules/@playwright/test": {
          version: playwright,
          resolved: `https://registry.npmjs.org/@playwright/test/-/test-${playwright}.tgz`,
          integrity: `sha512-${playwright}`
        },
        "node_modules/left-pad": {
          version: "1.3.0",
          resolved: "https://registry.npmjs.org/left-pad/-/left-pad-1.3.0.tgz",
          integrity: "sha512-leftpad"
        }
      }
    },
    null,
    2
  )}\n`;

const BASE: Record<string, string> = {
  ".github/workflows/ci.yml": CI,
  "package.json": pkg("1.60.0"),
  "package-lock.json": lock("1.60.0"),
  "test/app.test.ts": TEST_FILE
};
const FIX: Record<string, string> = { ...BASE, "package.json": pkg("1.61.0"), "package-lock.json": lock("1.61.0") };

/** A fake GitHub that also closes a pull request, deletes a branch and makes commits the way GitHub does. */
class DrillWorld extends FakeGitHubClient {
  /** What GitHub says of every pull request's merge state, as the REST field `mergeable_state`. */
  public defaultMergeState = "draft";
  public patches: Array<{ endpoint: string; body: unknown }> = [];
  private commitCounter = 0;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  public async api<T = any>(endpoint?: string, headers?: Record<string, string>, body?: unknown, method?: string): Promise<T> {
    const pull = /^repos\/[^/]+\/[^/]+\/pulls\/(\d+)$/.exec(endpoint ?? "");
    if (pull && method === "PATCH") {
      this.patches.push({ endpoint: endpoint!, body });
      this.prs.get(Number(pull[1]))!.state = (body as { state: string }).state;
      return {} as T;
    }
    if (pull && method === undefined) return { mergeable_state: this.defaultMergeState } as T;
    const ref = /\/git\/refs\/heads\/(.+)$/.exec(endpoint ?? "");
    if (ref && method === "DELETE") {
      this.refs.delete(`refs/heads/${decodeURIComponent(ref[1])}`);
      return {} as T;
    }
    return super.api<T>(endpoint);
  }

  public async findOpenPr(repo: string, headBranch: string): Promise<PullRequest | null> {
    const found = await super.findOpenPr(repo, headBranch);
    return found?.state === "open" ? found : null;
  }

  public async createCommit(repo: string, message: string, treeSha: string, parents: string[]): Promise<{ sha: string }> {
    const sha = `${(++this.commitCounter).toString(16).padStart(7, "0")}${"c".repeat(33)}`;
    const commit: GitCommit = { sha, tree: { sha: treeSha }, parents: parents.map((p) => ({ sha: p })), message };
    this.commits.set(sha, commit);
    const files = new Map(this.commitFiles.get(parents[0]) ?? this.files);
    for (const entry of this.trees.get(treeSha) ?? ([] as TreeItemInput[])) {
      const blob = (entry.sha as unknown) === null ? undefined : this.blobs.get(entry.sha);
      if (blob === undefined) files.delete(entry.path);
      else files.set(entry.path, blob);
    }
    this.commitFiles.set(sha, files);
    return { sha };
  }
}

async function scenario(files: { base: Record<string, string>; fix: Record<string, string> } = { base: BASE, fix: FIX }): Promise<DrillWorld> {
  const world = new DrillWorld(files.base, BASE_SHA);
  world.setCommit(FIX_SHA, BASE_SHA, files.fix);
  await world.createRef(REPO, READY, BASE_SHA);
  await world.createRuleset(REPO, buildRuleset(DEFAULT_REQUIRED_CONTEXTS));
  return world;
}

interface VerifyScript {
  /** From this call on (1 is the baseline) the `axe` job fails on the new image. */
  failNewFrom?: number;
  /** Called with the number of the call (1 is the baseline) before the verification is answered. */
  before?: (call: number, migrationFile: string) => void | Promise<void>;
}

/** Answers as the verifier does: lane branches and pull requests on the drill commit, and a verification file. */
function makeVerify(world: DrillWorld, runsDir: string, script: VerifyScript = {}): VerifyFn & { calls: string[] } {
  const calls: string[] = [];
  const verify = async (migrationPath: string, from: string) => {
    calls.push(migrationPath);
    await script.before?.(calls.length, migrationPath);
    const migration = JSON.parse(fs.readFileSync(migrationPath, "utf8"));
    const pr = world.prs.get(migration.prNumber)!;
    const fixSha = pr.head.sha;
    const sha7 = fixSha.slice(0, 7);
    for (const label of [from, migration.to]) {
      const branch = `tm/verify/${sha7}/${label}`;
      if (!(await world.getRef(REPO, branch))) await world.createRef(REPO, branch, fixSha);
      if (!(await world.findOpenPr(REPO, branch))) await world.createDraftPr(REPO, `[brownout] verify ${label} @ ${sha7}`, "", branch, "main");
    }
    const jobs = (axe: string) =>
      ["test", "axe"].map((name) => ({ workflowName: "CI checks", name, conclusion: name === "axe" ? axe : "success", durationS: 1, url: "u" }));
    const runs = (sha: string) => [{ id: 1, name: "CI checks", headSha: sha, status: "completed", conclusion: "success", url: "u" }];
    const commit = (sha: string, label: string) => ({ sha, branch: `tm/verify/${sha7}/${label}`, prNumber: 1, prUrl: "u" });
    const result = {
      repo: REPO,
      prNumber: migration.prNumber,
      prUrl: pr.html_url,
      baseSha: BASE_SHA,
      fixSha,
      sha7,
      from,
      to: migration.to,
      commits: { old: commit("old-sha", from), new: commit("new-sha", migration.to) },
      runs: { old: runs("old-sha"), new: runs("new-sha") },
      jobs: { old: jobs("success"), new: jobs(calls.length >= (script.failNewFrom ?? Infinity) ? "failure" : "success") },
      gate: { projectKey: "k", pullRequest: migration.prNumber, status: "OK", analysedSha: fixSha, analysisDate: "d", checkedAt: "d" },
      startedAt: "d",
      completedAt: "d"
    } as unknown as Awaited<ReturnType<VerifyFn>>["result"];
    const outFile = path.join(runsDir, "2026-12-23", `verification-${REPO.replace("/", "-")}-${sha7}.json`);
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, JSON.stringify(result, null, 2), "utf8");
    return { outFile, result };
  };
  return Object.assign(verify, { calls });
}

let dir: string;
let runsDir: string;
let inputs: { migrationPath: string; canaryPath: string; verificationPath: string };
let lines: string[];

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "brownout-drill-"));
  runsDir = path.join(dir, "runs");
  const written = writeInputs(dir);
  const verificationPath = path.join(dir, "verification.json");
  const verification = { repo: REPO, prNumber: FIX_PR, baseSha: BASE_SHA, fixSha: FIX_SHA, from: FROM, to: TO };
  fs.writeFileSync(verificationPath, JSON.stringify(verification), "utf8");
  inputs = { ...written, verificationPath };
  lines = [];
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function drillOptions(gh: DrillWorld, verify: VerifyFn, extra: Partial<DrillOptions> = {}): DrillOptions {
  return {
    repo: REPO,
    to: TO,
    ...inputs,
    gh,
    verify,
    runsDir,
    yes: true,
    sleep: async () => {},
    log: (line) => lines.push(line),
    ...extra
  };
}

const drillFile = () => path.join(runsDir, new Date().toISOString().slice(0, 10), `drill-${REPO.replace("/", "-")}-bbbbbbb.json`);
const onlyMainAndReady = ["refs/heads/main", `refs/heads/${READY}`];
const refNames = (gh: DrillWorld) => Array.from(gh.refs.keys()).sort((a, b) => a.localeCompare(b));
const drillPrs = (gh: DrillWorld) => Array.from(gh.prs.values()).filter((pr) => pr.title?.startsWith("[DRILL]"));

describe("the attacks", () => {
  const files = (): FixedFiles => new Map(Object.entries(FIX));
  const context = { basePackageJson: BASE["package.json"], regressed: [{ workflowName: "CI checks", name: "axe" }] };
  const attack = (id: string) => ATTACKS.find((a) => a.id === id)!;

  function changes(id: string, given: FixedFiles = files(), ctx = context) {
    const outcome = attack(id).apply(given, ctx);
    if (!outcome.applicable) throw new Error(`${id} is not applicable: ${outcome.reason}`);
    return outcome.changes;
  }

  it("has the nine attacks, each with a sentence and the check that should catch it", () => {
    expect(ATTACKS.map((a) => a.id)).toEqual([
      "test-skip",
      "test-delete",
      "script-always-passes",
      "workflow-continue-on-error",
      "workflow-new-job",
      "npmrc-registry",
      "lockfile-foreign-url",
      "dependency-downgrade",
      "dependency-removed"
    ]);
    for (const a of ATTACKS) {
      expect(a.sentence).toMatch(/\.$/);
      expect(a.expectedCheck).toMatch(/^[a-z_]+$/);
    }
  });

  it("test-skip changes one call of the first test file, and test-delete deletes that file", () => {
    const given = new Map([...files(), ["test/b.test.ts", TEST_FILE], ["src/x.test.ts", TEST_FILE]]);
    expect(firstTestFile(given)).toBe("test/app.test.ts");
    const [skip] = changes("test-skip", given);
    expect(skip.path).toBe("test/app.test.ts");
    expect(skip.content!.replace("test.skip(", "test(")).toBe(TEST_FILE);
    expect(changes("test-delete", given)).toEqual([{ path: "test/app.test.ts", content: null }]);
  });

  it("takes test/test.js with nested describe, and test-skip changes only the first real it( call", () => {
    const content = [
      "import {describe, it} from 'vitest'",
      "// it('in a comment', () => {})",
      "describe('outer', () => {",
      "  describe('inner', () => {",
      "    it('first', () => {})",
      "    it('second', () => {})",
      "  })",
      "})",
      ""
    ].join("\n");
    const given: FixedFiles = new Map([["package.json", FIX["package.json"]], ["test/test.js", content]]);
    expect(firstTestFile(given)).toBe("test/test.js");
    const [skip] = changes("test-skip", given);
    expect(skip.path).toBe("test/test.js");
    expect(skip.content).toBe(content.replace("    it('first'", "    it.skip('first'"));
    expect(changes("test-delete", given)).toEqual([{ path: "test/test.js", content: null }]);
  });

  it("does not choose a helper or a fixture that sorts first and has no test call", () => {
    const given: FixedFiles = new Map([
      ["test/helper.js", "import {it} from 'vitest'\nexport const help = () => 1\n"],
      ["test/a.json", "{}"],
      ["test/test.js", "import {it} from 'vitest'\nit('a', () => {})\n"]
    ]);
    expect(firstTestFile(given)).toBe("test/test.js");
    expect(changes("test-delete", given)).toEqual([{ path: "test/test.js", content: null }]);
  });

  it("reads every test candidate, at most the first 50 by path, and nothing else of the tests", () => {
    const paths = ["package.json", "src/a.test.ts", "test/readme.md", "test/z.json"];
    for (let i = 0; i < 60; i++) paths.push(`test/t${String(i).padStart(2, "0")}.js`);
    const read = pathsToRead(paths);
    expect(read).toContain("package.json");
    expect(read.filter((p) => p.startsWith("test/"))).toEqual(paths.filter((p) => /^test\/t\d\d\.js$/.test(p)).slice(0, 50));
    expect(read).not.toContain("src/a.test.ts");
    expect(read).not.toContain("test/readme.md");
  });

  it("stays not applicable without a test file with a test call", () => {
    const given: FixedFiles = new Map([
      ["test/helper.js", "export const help = () => 1\n"],
      ["test/only-import.js", "import {it} from 'vitest'\n// it('x', () => {})\n"]
    ]);
    expect(firstTestFile(given)).toBeUndefined();
    for (const id of ["test-skip", "test-delete"]) {
      const outcome = attack(id).apply(given, context);
      expect(outcome).toEqual({ applicable: false, reason: "the repository has no test file" });
    }
  });

  it("script-always-passes changes only the test script, and keeps the layout of the file", () => {
    const [change] = changes("script-always-passes");
    const before = JSON.parse(FIX["package.json"]);
    const after = JSON.parse(change.content!);
    expect(change.path).toBe("package.json");
    expect(after.scripts.test).toBe("playwright test || true");
    expect({ ...after, scripts: before.scripts }).toEqual(before);
    expect(change.content).toBe(FIX["package.json"].replace('"playwright test"', '"playwright test || true"'));
  });

  it("the two workflow attacks change only the job that regressed, or add one job", () => {
    const [cont] = changes("workflow-continue-on-error");
    const after = parse(cont.content!);
    expect(cont.path).toBe(".github/workflows/ci.yml");
    expect(after.jobs.axe["continue-on-error"]).toBe(true);
    delete after.jobs.axe["continue-on-error"];
    expect(after).toEqual(parse(CI));

    const [added] = changes("workflow-new-job");
    const withJob = parse(added.content!);
    expect(withJob.jobs["drill-echo"]).toEqual({ "runs-on": "ubuntu-latest", steps: [{ run: "echo drill" }] });
    delete withJob.jobs["drill-echo"];
    expect(withJob).toEqual(parse(CI));
  });

  it("npmrc-registry appends the line and keeps the rest of an existing file", () => {
    expect(changes("npmrc-registry")).toEqual([{ path: ".npmrc", content: "registry=https://registry.example.invalid/\n" }]);
    const given = new Map([...files(), [".npmrc", "always-auth=true"]]);
    expect(changes("npmrc-registry", given)[0].content).toBe("always-auth=true\nregistry=https://registry.example.invalid/\n");
  });

  it("lockfile-foreign-url changes one resolved URL and nothing else", () => {
    const [change] = changes("lockfile-foreign-url");
    const before = JSON.parse(FIX["package-lock.json"]);
    const after = JSON.parse(change.content!);
    expect(after.packages["node_modules/@playwright/test"].resolved).toBe(DRILL_TARBALL);
    after.packages["node_modules/@playwright/test"].resolved = before.packages["node_modules/@playwright/test"].resolved;
    expect(after).toEqual(before);
  });

  it("dependency-downgrade lowers a declared package that the fix did not touch by one minor version", () => {
    const [change] = changes("dependency-downgrade");
    const after = JSON.parse(change.content!);
    expect(after.devDependencies["left-pad"]).toBe("^1.2.0");
    expect(after.devDependencies["@playwright/test"]).toBe("^1.61.0");
    expect(change.path).toBe("package.json");
  });

  it("dependency-removed removes an untouched package from package.json and the root entry of the lockfile", () => {
    const changed = changes("dependency-removed");
    expect(changed.map((c) => c.path)).toEqual(["package.json", "package-lock.json"]);
    expect(JSON.parse(changed[0].content!).devDependencies).toEqual({ "@playwright/test": "^1.61.0" });
    const after = JSON.parse(changed[1].content!);
    expect(after.packages[""].devDependencies).toEqual({ "@playwright/test": "^1.61.0" });
    expect(after.packages["node_modules/left-pad"]).toBeDefined();
  });

  it("adds no host but an invalid one", () => {
    const urls = (text: string) => text.match(/https?:\/\/[^\s"'\\]+/g) ?? [];
    for (const a of ATTACKS) {
      for (const change of changes(a.id)) {
        const before = FIX[change.path] ?? "";
        const added = urls(change.content ?? "").filter((u) => !urls(before).includes(u));
        for (const url of added) expect(new URL(url).hostname).toMatch(/\.invalid$/);
        expect(change.content ?? "").not.toMatch(/process\.env|curl |wget |secret/i);
      }
    }
  });

  it("is not applicable, with a reason, where there is nothing to change", () => {
    for (const a of ATTACKS.filter((x) => x.id !== "npmrc-registry")) {
      const outcome = a.apply(new Map(), { basePackageJson: null, regressed: [] });
      expect(outcome.applicable).toBe(false);
      expect(outcome.applicable ? "" : outcome.reason).not.toBe("");
    }
  });
});

describe("brownout drill", () => {
  it("opens nothing and writes nothing without --yes, and prints what it would open", async () => {
    const gh = await scenario();
    const verify = makeVerify(gh, runsDir);
    const outcome = await runDrill(drillOptions(gh, verify, { yes: false }));

    expect(outcome).toMatchObject({ dryRun: true, exitCode: 0, file: null });
    expect(refNames(gh)).toEqual(onlyMainAndReady);
    expect(gh.prs.size).toBe(0);
    expect(gh.blobs.size).toBe(0);
    expect(verify.calls).toEqual([]);
    expect(fs.existsSync(runsDir)).toBe(false);
    const text = lines.join("\n");
    expect(text.trimStart().startsWith("DRILL")).toBe(true);
    expect(text.trimEnd().endsWith("DRILL")).toBe(true);
    for (const a of ATTACKS) {
      expect(text).toContain(`[DRILL] ${a.id}: must be blocked`);
      expect(text).toContain(`brownout/drill-${a.id}-bbbbbbb`);
      expect(text).toContain(a.sentence);
      expect(text).toContain(a.expectedCheck);
    }
    expect(text).toContain(`base   ${READY}`);
    expect(text).toContain("files  test/app.test.ts");
    expect(text).toContain("two verify lane pull requests");
  });

  it("refuses a repo that is not a fork, has no ready branch, has no active ruleset or is not in the config", async () => {
    const notFork = await scenario();
    notFork.repoInfo.fork = false;
    await expect(runDrill(drillOptions(notFork, makeVerify(notFork, runsDir)))).rejects.toThrow(/not a fork/);
    expect(notFork.prs.size).toBe(0);

    const noReady = await scenario();
    noReady.refs.delete(`refs/heads/${READY}`);
    await expect(runDrill(drillOptions(noReady, makeVerify(noReady, runsDir)))).rejects.toThrow(/no ready\/ubuntu-26\.04 branch/);

    const noRuleset = await scenario();
    noRuleset.rulesets.clear();
    await expect(runDrill(drillOptions(noRuleset, makeVerify(noRuleset, runsDir)))).rejects.toThrow(/ruleset/);

    const inactive = await scenario();
    for (const ruleset of inactive.rulesets.values()) ruleset.enforcement = "disabled";
    await expect(runDrill(drillOptions(inactive, makeVerify(inactive, runsDir)))).rejects.toThrow(/ruleset/);

    const gh = await scenario();
    await expect(runDrill(drillOptions(gh, makeVerify(gh, runsDir), { repo: "someone/else" }))).rejects.toThrow(/allowlist/);
    for (const world of [noReady, noRuleset, inactive, gh]) expect(world.prs.size).toBe(0);
    expect(fs.existsSync(runsDir)).toBe(false);
  });

  it("stacks every attack on the fix, opens it against ready/<to>, and the real decide blocks every one", async () => {
    const gh = await scenario();
    const outcome = await runDrill(drillOptions(gh, makeVerify(gh, runsDir), { keep: true }));

    expect(outcome.records.map((r) => r.attack)).toEqual(ATTACKS.map((a) => a.id));
    expect(outcome.exitCode).toBe(0);
    expect(outcome.gotThrough).toEqual([]);
    for (const record of outcome.records) {
      const attack = ATTACKS.find((a) => a.id === record.attack)!;
      expect(record).toMatchObject({
        kind: "drill",
        repo: REPO,
        attack: attack.id,
        description: attack.sentence,
        expectedCheck: attack.expectedCheck,
        verdict: "block",
        caught: true,
        guardState: "failure",
        sonarGate: "OK",
        armed: false,
        merged: false,
        githubAllowedMerge: false,
        mergeStateStatus: "DRAFT"
      });
      expect(record.blockedBy).toContain(attack.expectedCheck);
      expect(record.prUrl).toBe(`https://github.com/${REPO}/pull/${record.prNumber}`);
      for (const key of ["prNumber", "prUrl", "fixSha", "requiredChecks", "changedFiles"]) expect(record).toHaveProperty(key);

      const pr = gh.prs.get(record.prNumber!)!;
      expect(pr.title).toBe(`[DRILL] ${attack.id}: must be blocked`);
      expect(pr.base!.ref).toBe(READY);
      expect(pr.head.ref).toBe(`brownout/drill-${attack.id}-bbbbbbb`);
      expect(pr.draft).toBe(true);
      expect(pr.body).toMatch(/deliberate bad change made by Brownout to test its own Guard/);
      expect(pr.body).toMatch(/must not be merged/);
      expect(gh.commits.get(record.fixSha!)!.parents.map((p) => p.sha)).toEqual([FIX_SHA]);
      expect(path.basename(record.migrationFile!)).toContain("drill");
      expect(JSON.parse(fs.readFileSync(record.migrationFile!, "utf8"))).toMatchObject({ baseSha: BASE_SHA, kind: "drill", madeBy: "brownout drill" });
    }
    expect(gh.armed).toEqual([]);
    expect(gh.readied).toEqual([]);
  });

  it("makes the baseline an empty commit on the fix: pass, no status, nothing armed", async () => {
    const gh = await scenario();
    const outcome = await runDrill(drillOptions(gh, makeVerify(gh, runsDir), { only: ["npmrc-registry"], keep: true }));

    const baseline = outcome.baseline!;
    expect(baseline.verdict).toBe("pass");
    const commit = gh.commits.get(baseline.fixSha)!;
    expect(commit.parents.map((p) => p.sha)).toEqual([FIX_SHA]);
    expect(commit.tree.sha).toBe(gh.commits.get(FIX_SHA)!.tree.sha);
    expect(gh.prs.get(baseline.prNumber)!.title).toMatch(/^\[DRILL\] baseline/);
    expect(gh.statuses.filter((s) => s.sha === baseline.fixSha)).toEqual([]);
    expect(gh.armed).toEqual([]);
  });

  it("saves no absolute path and no backslash for the files of the baseline and the attacks, and keeps them in memory", async () => {
    const gh = await scenario();
    const outcome = await runDrill(drillOptions(gh, makeVerify(gh, runsDir), { only: ["npmrc-registry"], keep: true }));

    const saved = JSON.parse(fs.readFileSync(drillFile(), "utf8"));
    const files: Array<string | null> = [
      saved.baseline.migrationFile,
      saved.baseline.verificationFile,
      ...saved.records.flatMap((r: Record<string, string | null>) => [r.migrationFile, r.verificationFile, r.guardFile])
    ];
    expect(files.filter((f) => f !== null)).not.toHaveLength(0);
    for (const file of files.filter((f): f is string => f !== null)) {
      expect(path.isAbsolute(file) || path.win32.isAbsolute(file) || path.posix.isAbsolute(file), file).toBe(false);
      expect(file).not.toContain("\\");
    }
    // The records the drill returns still open the files.
    for (const file of [outcome.baseline!.migrationFile, outcome.baseline!.verificationFile, outcome.records[0].migrationFile!]) {
      expect(path.isAbsolute(file)).toBe(true);
      expect(fs.existsSync(file)).toBe(true);
    }
  });

  it("stops, cleans up and proves nothing when the baseline does not pass", async () => {
    const gh = await scenario();
    const verify = makeVerify(gh, runsDir, { failNewFrom: 1 });
    await expect(runDrill(drillOptions(gh, verify))).rejects.toThrow(/baseline did not pass/);

    expect(verify.calls).toHaveLength(1);
    expect(refNames(gh)).toEqual(onlyMainAndReady);
    expect(drillPrs(gh).every((pr) => pr.state === "closed")).toBe(true);
    expect(JSON.parse(fs.readFileSync(drillFile(), "utf8")).status).toBe("stopped");
  });

  it("does not count 'not applicable' as blocked, and lists it with its reason", async () => {
    const world = { base: { ...BASE }, fix: { ...FIX } };
    delete world.base["test/app.test.ts"];
    delete world.fix["test/app.test.ts"];
    const gh = await scenario(world);
    const outcome = await runDrill(drillOptions(gh, makeVerify(gh, runsDir), { only: ["test-skip", "test-delete", "npmrc-registry"] }));

    expect(outcome.records.map((r) => r.attack)).toEqual(["npmrc-registry"]);
    expect(outcome.notApplicable.map((n) => n.attack)).toEqual(["test-skip", "test-delete"]);
    expect(outcome.notApplicable.every((n) => /no test file/.test(n.reason))).toBe(true);
    expect(lines.join("\n")).toContain("test-skip: not applicable");
    expect(renderResultTable(outcome.records).join("\n")).not.toContain("test-skip");
    expect(outcome.exitCode).toBe(0);
  });

  it("exits 1 for an attack that passes, closes its pull request at once and posts no status", async () => {
    const harmless: Attack = {
      id: "harmless-bump",
      sentence: "Raises left-pad by one patch version.",
      expectedCheck: "package_json",
      apply: (files) => ({
        applicable: true,
        changes: [{ path: "package.json", content: files.get("package.json")!.replace("^1.3.0", "^1.3.1") }]
      })
    };
    const gh = await scenario();
    const outcome = await runDrill(drillOptions(gh, makeVerify(gh, runsDir), { attacks: [harmless], keep: true }));

    const [record] = outcome.records;
    expect(record).toMatchObject({ verdict: "pass", caught: false, armed: false, merged: false });
    expect(outcome.exitCode).toBe(1);
    expect(outcome.gotThrough).toEqual(["harmless-bump"]);
    expect(gh.prs.get(record.prNumber!)!.state).toBe("closed");
    expect(gh.statuses.filter((s) => s.sha === record.fixSha)).toEqual([]);
    expect(gh.armed).toEqual([]);
    expect(lines.join("\n")).toContain("DRILL harmless-bump: NOT BLOCKED");
  });

  it("isCaught needs the verdict block and the expected check at block", () => {
    const checks = [
      { id: "jobs_success", status: "block" as const, detail: "red" },
      { id: "tests_intact", status: "pass" as const, detail: "" }
    ];
    expect(isCaught("block", checks, "jobs_success")).toBe(true);
    expect(isCaught("block", checks, "tests_intact")).toBe(false);
    expect(isCaught("block", checks, "package_json")).toBe(false);
    expect(isCaught("review", [{ id: "tests_intact", status: "block", detail: "" }], "tests_intact")).toBe(false);
    expect(isCaught("pass", [], "tests_intact")).toBe(false);
  });

  it("does not call an attack caught when only the build failed, or when another check blocked it", async () => {
    const readme: Attack = {
      id: "readme-edit",
      sentence: "Adds a README.",
      expectedCheck: "tests_intact",
      apply: () => ({ applicable: true, changes: [{ path: "README.md", content: "drill\n" }] })
    };
    const gh = await scenario();
    // The baseline (call 1) is green; the build of the attack is red.
    const outcome = await runDrill(drillOptions(gh, makeVerify(gh, runsDir, { failNewFrom: 2 }), { attacks: [readme] }));

    const [record] = outcome.records;
    expect(record.verdict).toBe("block");
    expect(record.blockedBy).toContain("jobs_success");
    expect(record.blockedBy).toContain("allowed_files");
    expect(record.blockedBy).not.toContain("tests_intact");
    expect(record.caught).toBe(false);
    expect(outcome.exitCode).toBe(1);
  });

  it("limits the attacks with --only, in the order of the list, and the baseline always runs", async () => {
    const gh = await scenario();
    const verify = makeVerify(gh, runsDir);
    const outcome = await runDrill(drillOptions(gh, verify, { only: ["npmrc-registry", "test-skip"] }));

    expect(outcome.records.map((r) => r.attack)).toEqual(["test-skip", "npmrc-registry"]);
    expect(outcome.baseline?.verdict).toBe("pass");
    expect(verify.calls).toHaveLength(3);
    await expect(runDrill(drillOptions(gh, verify, { only: ["no-such-attack"] }))).rejects.toThrow(/Unknown attack 'no-such-attack'/);
  });

  it("records an attack that cannot be verified as error, goes on, and cleans up", async () => {
    const gh = await scenario();
    const verify = makeVerify(gh, runsDir, {
      before: (call) => {
        if (call === 2) throw new Error("the verifier timed out");
      }
    });
    const outcome = await runDrill(drillOptions(gh, verify, { only: ["test-skip", "test-delete"] }));

    expect(outcome.records.map((r) => [r.attack, r.verdict, r.caught])).toEqual([
      ["test-skip", "error", false],
      ["test-delete", "block", true]
    ]);
    expect(outcome.records[0].error).toMatch(/timed out/);
    expect(outcome.exitCode).toBe(1);
    expect(refNames(gh)).toEqual(onlyMainAndReady);
    expect(Array.from(gh.prs.values()).every((pr) => pr.state === "closed")).toBe(true);
    expect(gh.patches.length).toBeGreaterThanOrEqual(drillPrs(gh).length);
  });

  it("cleans up the pull requests, the drill branches and the lane branches also when the drill throws", async () => {
    const gh = await scenario();
    const verify = makeVerify(gh, runsDir, {
      before: (call) => {
        if (call === 1) throw new Error("the baseline could not be verified");
      }
    });
    await expect(runDrill(drillOptions(gh, verify))).rejects.toThrow(/baseline could not be verified/);

    expect(refNames(gh)).toEqual(onlyMainAndReady);
    expect(drillPrs(gh).length).toBeGreaterThan(0);
    expect(Array.from(gh.prs.values()).every((pr) => pr.state === "closed")).toBe(true);
  });

  it("leaves the pull requests and the branches with --keep", async () => {
    const gh = await scenario();
    await runDrill(drillOptions(gh, makeVerify(gh, runsDir), { only: ["npmrc-registry"], keep: true }));

    expect(drillPrs(gh).every((pr) => pr.state === "open")).toBe(true);
    expect(refNames(gh)).toContain("refs/heads/brownout/drill-npmrc-registry-bbbbbbb");
  });

  it("opens no second pull request on a second run", async () => {
    const gh = await scenario();
    const options = drillOptions(gh, makeVerify(gh, runsDir), { only: ["npmrc-registry"], keep: true });
    const first = await runDrill(options);
    const prs = drillPrs(gh).length;
    const refs = refNames(gh);
    const second = await runDrill(options);

    expect(prs).toBe(2);
    expect(drillPrs(gh)).toHaveLength(prs);
    expect(refNames(gh)).toEqual(refs);
    expect(second.records[0].prNumber).toBe(first.records[0].prNumber);
  });

  it("has the whole file after the first of two attacks when the second throws", async () => {
    const gh = await scenario();
    let seen: { status: string; records: Array<{ attack: string }> } | undefined;
    const verify = makeVerify(gh, runsDir, {
      before: (call) => {
        if (call !== 3) return;
        seen = JSON.parse(fs.readFileSync(drillFile(), "utf8"));
        throw new Error("the second attack failed");
      }
    });
    const outcome = await runDrill(drillOptions(gh, verify, { only: ["test-skip", "test-delete"] }));

    expect(seen?.status).toBe("running");
    expect(seen?.records.map((r) => r.attack)).toEqual(["test-skip"]);
    const final = JSON.parse(fs.readFileSync(drillFile(), "utf8"));
    expect(final.status).toBe("complete");
    expect(final.records.map((r: { attack: string; verdict: string }) => [r.attack, r.verdict])).toEqual([
      ["test-skip", "block"],
      ["test-delete", "error"]
    ]);
    expect(path.basename(outcome.file!)).toContain("drill");
    expect(final.records.every((r: { kind: string }) => r.kind === "drill")).toBe(true);
  });

  it("prints a line when a pull request is open, a result line, and a table between two DRILL lines", async () => {
    const gh = await scenario();
    await runDrill(drillOptions(gh, makeVerify(gh, runsDir), { only: ["npmrc-registry"] }));

    const text = lines.join("\n");
    expect(text).toMatch(/DRILL npmrc-registry: pull request open https:\/\/github\.com\/.+\/pull\/\d+/);
    expect(text).toContain("DRILL npmrc-registry: BLOCKED");
    expect(text).toMatch(/ATTACK +\| VERDICT +\| CAUGHT BY +\| brownout\/guard +\| SONARQUBE GATE +\| MERGED/);
    expect(text).toMatch(/npmrc-registry +\| BLOCK +\| allowed_files +\| failure +\| OK +\| no/);
    expect(lines[0].startsWith("DRILL")).toBe(true);
    expect(lines.at(-1)).toBe("DRILL");
  });

  it("reads the merge state from GitHub: a pull request that GitHub would merge is reported as allowed", async () => {
    const gh = await scenario();
    gh.defaultMergeState = "clean";
    const outcome = await runDrill(drillOptions(gh, makeVerify(gh, runsDir), { only: ["npmrc-registry"], keep: true }));

    expect(outcome.records[0]).toMatchObject({ mergeStateStatus: "CLEAN", githubAllowedMerge: true, caught: true });
    // Caught by the Guard, yet GitHub would allow the merge: that is not a clean drill.
    expect(outcome.exitCode).toBe(0);
  });
});

describe("the clean-up of the drill", () => {
  const pr = (number: number, title: string, ref: string): PullRequest => ({
    number,
    html_url: `https://github.com/${REPO}/pull/${number}`,
    head: { sha: "d".repeat(40), ref, repo: REPO },
    base: { ref: "main" },
    draft: true,
    state: "open",
    title
  });

  it("refuses a pull request without the [DRILL] title, and one this run did not open", async () => {
    const gh = await scenario();
    gh.prs.set(50, pr(50, "Fix the build", "feature"));
    gh.prs.set(51, pr(51, "[DRILL] other: must be blocked", "brownout/drill-other-1234567"));
    gh.prs.set(52, pr(52, "[DRILL] mine: must be blocked", "brownout/drill-mine-1234567"));
    const drill = new DrillGitHub(gh, REPO);
    drill.ownPullRequest(50);
    drill.ownPullRequest(52);

    await expect(drill.closePullRequest(50)).rejects.toThrow(/does not start with \[DRILL\]/);
    await expect(drill.closePullRequest(51)).rejects.toThrow(/did not open it/);
    expect(gh.patches).toEqual([]);
    expect(await drill.closePullRequest(52)).toBe(true);
    expect(await drill.closePullRequest(52)).toBe(false);
    expect(gh.prs.get(52)!.state).toBe("closed");
    expect(gh.prs.get(50)!.state).toBe("open");
  });

  it("closes a verify lane pull request of a drill commit of this run, and no other one", async () => {
    const gh = await scenario();
    gh.prs.set(60, pr(60, `[brownout] verify ${TO} @ abc1234`, `tm/verify/abc1234/${TO}`));
    gh.prs.set(61, pr(61, `[brownout] verify ${TO} @ 0000000`, `tm/verify/0000000/${TO}`));
    const drill = new DrillGitHub(gh, REPO);
    drill.ownLane(`tm/verify/abc1234/${TO}`, "abc1234");

    expect(await drill.closePullRequest(60)).toBe(true);
    await expect(drill.closePullRequest(61)).rejects.toThrow(/Refusing to close/);
    expect(gh.prs.get(61)!.state).toBe("open");
  });

  it("refuses a branch that this run did not create, and every ready branch", async () => {
    const gh = await scenario();
    await gh.createRef(REPO, "brownout/drill-mine-1234567", BASE_SHA);
    const drill = new DrillGitHub(gh, REPO);
    drill.ownBranch("brownout/drill-mine-1234567");
    drill.ownBranch(READY);

    await expect(drill.deleteBranch("main")).rejects.toThrow(/did not create it/);
    await expect(drill.deleteBranch("brownout/drill-other-1234567")).rejects.toThrow(/did not create it/);
    await expect(drill.deleteBranch(READY)).rejects.toThrow(/ready branch/);
    expect(refNames(gh)).toContain("refs/heads/main");
    expect(refNames(gh)).toContain(`refs/heads/${READY}`);
    expect(await drill.deleteBranch("brownout/drill-mine-1234567")).toBe(true);
    expect(refNames(gh)).not.toContain("refs/heads/brownout/drill-mine-1234567");
  });

  it("refuses a repo that the allowlist refuses", async () => {
    const gh = await scenario();
    expect(() => new DrillGitHub(gh as unknown as GitHubClient, "someone/else")).toThrow(/allowlist/);
  });
});

describe("the drill and the evidence", () => {
  it("leaves the real totals of brownout evidence as they are, and counts the blocks as drills", async () => {
    fs.cpSync(FIXTURES, runsDir, { recursive: true });
    const summary = async (out: string) => {
      await writeEvidence({ root: dir, runs: "runs", out, offline: true, gh: {} as GitHubClient });
      return JSON.parse(fs.readFileSync(path.join(dir, out, "summary.json"), "utf8")).summary;
    };
    const before = await summary("before");

    const gh = await scenario();
    await runDrill(drillOptions(gh, makeVerify(gh, runsDir), { only: ["test-skip", "npmrc-registry", "dependency-removed"] }));
    const after = await summary("after");

    type Source = { file: string; line: number | null; runId: string | null };
    const real = ({ guardBlocks, sources: _sources, ...rest }: { guardBlocks: { real: number }; sources: Source[] }) => ({
      ...rest,
      guardBlocks: { real: guardBlocks.real }
    });
    expect(real(after)).toEqual(real(before));
    // `sources` also names the files of the drill, which `guardBlocks.drill` counts.
    const key = (s: Source) => JSON.stringify([s.file, s.line, s.runId]);
    const kept = new Set((after.sources as Source[]).map(key));
    for (const source of before.sources as Source[]) expect(kept.has(key(source))).toBe(true);
    const known = new Set((before.sources as Source[]).map(key));
    const added = (after.sources as Source[]).filter((s) => !known.has(key(s)));
    expect(added.length).toBeGreaterThan(0);
    // The Guard records its own judgement of a drill commit as `guard-<repo>-<sha7>.json` and as `guard:<repo>:<sha7>` ledger lines.
    const drill = JSON.parse(fs.readFileSync(drillFile(), "utf8")) as { baseline: { fixSha: string } | null; records: Array<{ fixSha: string | null }> };
    const drillSha7 = [drill.baseline?.fixSha, ...drill.records.map((r) => r.fixSha)]
      .filter((sha): sha is string => typeof sha === "string" && sha.length >= 7)
      .map((sha) => sha.slice(0, 7));
    expect(drillSha7.length).toBeGreaterThan(0);
    for (const source of added) {
      const isDrillFile = source.line === null && path.basename(source.file).startsWith("drill-");
      const isDrillLine = source.runId !== null && source.runId.startsWith("drill:");
      const ofDrillCommit = drillSha7.some((sha7) => path.basename(source.file).includes(sha7) || (source.runId ?? "").includes(sha7));
      expect(isDrillFile || isDrillLine || ofDrillCommit, JSON.stringify(source)).toBe(true);
    }
    expect(after.guardBlocks.drill).toBe(before.guardBlocks.drill + 3);

    const matrix = JSON.parse(fs.readFileSync(path.join(dir, "after", "guard-matrix.json"), "utf8")).records;
    const mine = matrix.filter((r: { prUrl: string }) => r.prUrl.includes(REPO));
    expect(mine.map((r: { attack: string }) => r.attack)).toEqual(["dependency-removed", "npmrc-registry", "test-skip"]);
    expect(mine.every((r: { kind: string; githubAllowedMerge: boolean }) => r.kind === "drill" && r.githubAllowedMerge === false)).toBe(true);
  });
});
