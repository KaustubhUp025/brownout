// A night through the real stages and workflows. Only the outside world is faked: GitHub (its API by a fake client,
// its git side by a bare repository on this disk), the agent, the lockfile install, SonarQube and the night's clock.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MODEL_KEY_ENV } from "../src/config/model.js";
import type { GitRef } from "../src/github/gh.js";
import { readLedgerFile } from "../src/night/journal.js";
import { runNight, type NightOptions } from "../src/night/run.js";
import { workflowStages } from "../src/night/stages.js";
import { createReport } from "../src/report/report.js";
import { leadLine } from "./fakes/leadLine.js";
import { CheckpointStore } from "../src/store/checkpointStore.js";
import { slug } from "../src/util/slug.js";
import type { SonarClient } from "../src/verifier/sonar.js";
import { FakeGitHubClient } from "./fakes/FakeGitHubClient.js";
import { FakeLockfileRegenerator } from "./fakes/FakeLockfileRegenerator.js";
import { LocalProcessSandboxRunner } from "./fakes/LocalProcessSandboxRunner.js";
import { FakeClock, MINUTE } from "./fakes/nightScenario.js";
import { BASE_FILES, FAST_VERIFY, FIX_FILES, REPO, fakeSonar, scriptRuns } from "./fakes/verifierScenario.js";

const STAGE_NAMES = ["scout", "canary", "diagnose", "migrate", "verify", "guard"];
const UNSUPPORTED = "ERROR: Playwright does not support chromium on ubuntu26.04-x64";

/** `trim` is off for file contents. */
const git = (cwd: string, args: string[], trim = true) => {
  const out = execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" });
  return trim ? out.trim() : out;
};

/** The fix branch exists only where the migrator pushed it, so it is read from the bare repository. */
class PushedGitHubClient extends FakeGitHubClient {
  constructor(
    private readonly bare: string,
    baseSha: string
  ) {
    super(BASE_FILES, baseSha);
  }

  override async getRef(repo: string, ref: string): Promise<GitRef | null> {
    const name = ref.replace(/^(refs\/)?(heads\/)?/, "");
    if (!name.startsWith("tm/fix/")) return super.getRef(repo, ref);
    const sha = git(this.bare, ["for-each-ref", "--format=%(objectname)", `refs/heads/${name}`]);
    if (!sha) return null;
    const names = git(this.bare, ["ls-tree", "-r", "--name-only", sha]).split("\n");
    const files = names.map((file) => [file, git(this.bare, ["cat-file", "blob", `${sha}:${file}`], false)]);
    this.setCommit(sha, git(this.bare, ["rev-parse", `${sha}^`]), Object.fromEntries(files));
    return this.createRef(repo, name, sha);
  }
}

let dir: string;
let bare: string;
let baseSha: string;
let gh: PushedGitHubClient;

/** A bare repository with the base commit, which git is told to use instead of the one on github.com. */
function createRemote(): void {
  bare = path.join(dir, "remote.git").replace(/\\/g, "/");
  const seed = path.join(dir, "seed");

  // These reach the migrator's own git calls. Only local repositories can be reached at all.
  vi.stubEnv("GIT_ALLOW_PROTOCOL", "file");
  const config = [
    [`url.${bare}.insteadOf`, `https://github.com/${REPO}.git`],
    ["core.autocrlf", "false"],
    ["commit.gpgsign", "false"],
    ["user.name", "Test"],
    ["user.email", "test@example.com"]
  ];
  vi.stubEnv("GIT_CONFIG_COUNT", String(config.length));
  config.forEach(([key, value], i) => {
    vi.stubEnv(`GIT_CONFIG_KEY_${i}`, key);
    vi.stubEnv(`GIT_CONFIG_VALUE_${i}`, value);
  });

  git(dir, ["init", "--bare", "-b", "main", bare]);
  git(dir, ["init", "-b", "main", seed]);
  for (const [file, content] of Object.entries(BASE_FILES)) {
    fs.mkdirSync(path.dirname(path.join(seed, file)), { recursive: true });
    fs.writeFileSync(path.join(seed, file), content, "utf8");
  }
  git(seed, ["add", "-A"]);
  // The folder name makes the commit, and with it every saved run key, unique to this test.
  git(seed, ["commit", "-m", `Base of ${path.basename(dir)}`]);
  git(seed, ["push", bare, "main"]);
  baseSha = git(seed, ["rev-parse", "HEAD"]);
}

/** The canary's run on the new image fails; every run of the control and of the fix passes. */
function scriptRegression(): void {
  scriptRuns(gh, { new: { axe: "failure" } });
  const regressed = gh.listWorkflowRuns;
  scriptRuns(gh);
  const passing = gh.listWorkflowRuns;
  gh.listWorkflowRuns = (repo, sha) => {
    const onCanary = [...gh.refs.values()].some((r) => r.object.sha === sha && r.ref.startsWith("refs/heads/tm/canary/"));
    return (onCanary ? regressed : passing)(repo, sha);
  };
  gh.getJobLog = async () => UNSUPPORTED;
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "brownout-chain-"));
  createRemote();
  gh = new PushedGitHubClient(bare, baseSha);
  scriptRegression();
  vi.stubEnv("FAKE_TIRION_MODE", "normal");
  // Neither is needed: the diagnosis comes from a signature, and SonarQube is faked.
  vi.stubEnv(MODEL_KEY_ENV, "");
  vi.stubEnv("SONAR_TOKEN", "");
  // The diagnoser asks the npm registry for the newest version.
  vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ version: "1.61.0" })));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  const sha7 = baseSha.slice(0, 7);
  const canaryLogs = `canary-v2-${REPO.replace("/", "-")}-${sha7}-ubuntu-24.04--ubuntu-26.04`;
  for (const left of [canaryLogs, path.join("work", slug(`migrator:${REPO}:${sha7}`))]) {
    fs.rmSync(path.join(".brownout-state", left), { recursive: true, force: true });
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

const sonar: SonarClient = {
  getPullRequestAnalysis: async (key, pr) =>
    fakeSonar((await gh.getPullRequest(REPO, pr)).head.sha).getPullRequestAnalysis(key, pr),
  getGateStatus: (key, pr) => fakeSonar().getGateStatus(key, pr)
};

/** A new process each time: only what is on disk and on GitHub carries over. */
function night(overrides: Partial<NightOptions> = {}) {
  const store = new CheckpointStore({ stateDir: path.join(dir, "state") });
  const stages = workflowStages({
    gh,
    store,
    sandboxRunner: new LocalProcessSandboxRunner({ tirionBin: path.resolve("test/fixtures/fakeTirion.js") }),
    lockfileRegenerator: new FakeLockfileRegenerator(FIX_FILES["package-lock.json"]),
    sonar,
    verifierSettings: { ...FAST_VERIFY, timeoutMs: 5000 }
  });
  return runNight({
    targets: [{ repo: REPO, baseRef: "main" }],
    stages,
    store,
    runsDir: path.join(dir, "runs"),
    from: "ubuntu-24.04",
    to: "ubuntu-26.04",
    manifestPath: "data/image-shifts/ubuntu-24.04_to_ubuntu-26.04.json",
    hours: 1,
    intervalMinutes: 30,
    maxUsd: 1,
    // Results carry the real time, and one made before the night started counts as reused.
    clock: new FakeClock(Date.now()),
    ...overrides
  });
}

const records = (ledgerFile: string) => readLedgerFile(ledgerFile).records;
const events = (ledgerFile: string, event: string) =>
  records(ledgerFile).filter((r) => r.step === "night" && r.event === event);
const completed = (ledgerFile: string) => events(ledgerFile, "stage.completed").map((r) => r.data.stage);
const agentRuns = (ledgerFile: string) => records(ledgerFile).filter((r) => r.step === "tirion.started").length;
const fixPrs = () => [...gh.prs.values()].filter((pr) => pr.head.ref.startsWith("tm/fix/"));

async function reportText(nightId: string): Promise<string> {
  const report = await createReport({ nightId, runsDir: path.join(dir, "runs") });
  expect(report.facts.problems).toEqual([]);
  // Without the zero-width spaces that keep names from turning into links.
  return fs.readFileSync(report.markdownFile, "utf8").replace(/\u200b/g, "");
}

describe("night with the real stages", () => {
  it("takes one regressed job to a verified, guarded fix pull request and merges nothing", async () => {
    const result = await night();

    expect(result.status).toBe("finished");
    expect(events(result.ledgerFile, "stage.failed")).toEqual([]);
    expect(completed(result.ledgerFile)).toEqual(STAGE_NAMES);
    expect(events(result.ledgerFile, "cycle.unchanged")).toHaveLength(1);
    expect(agentRuns(result.ledgerFile)).toBe(1);
    expect(fixPrs()).toHaveLength(1);

    // Every stage before the Guard is an Omega workflow, and hands over from a saved checkpoint of it.
    const handoffs = events(result.ledgerFile, "omega.handoff").map((r) => r.data);
    expect(handoffs.map((h) => h.from)).toEqual(STAGE_NAMES.slice(0, -1));
    for (const handoff of handoffs) {
      expect(handoff.runKey).toEqual(expect.any(String));
      expect(handoff.checkpointId).toMatch(/^workflow_checkpoint_/);
    }

    const fix = fixPrs()[0];
    const guard = events(result.ledgerFile, "stage.completed").find((r) => r.data.stage === "guard")!;
    const verdict = JSON.parse(fs.readFileSync(path.resolve(path.dirname(result.ledgerFile), guard.data.resultFile), "utf8"));
    expect(verdict.checks.filter((c: { status: string }) => c.status !== "pass")).toEqual([]);
    expect(verdict).toMatchObject({ verdict: "pass", prNumber: fix.number, baseSha, fixSha: fix.head.sha });

    const report = await reportText(result.nightId);
    expect(report).toContain(`/pull/${fix.number})`);
    for (const image of ["ubuntu-24.04", "ubuntu-26.04"]) {
      for (const job of ["test", "axe"]) expect(report).toContain(`${image}: CI checks / ${job}: success`);
    }
    expect(report).toContain("SonarQube gate: OK");
    expect(report).toContain("Merge Guard: PASS");
    expect(report).toContain("Recorded cost: $0.0042");
    expect(report).not.toContain("Reused:");

    expect([...gh.prs.values()].filter((pr) => pr.state !== "open" || !pr.draft)).toEqual([]);
    expect(await gh.resolveRef(REPO, "main")).toBe(baseSha);
    expect(git(bare, ["rev-parse", "main"])).toBe(baseSha);
  }, 60000);

  it("finishes a migration stopped before its pull request with one agent run and one pull request", async () => {
    const controller = new AbortController();
    const createDraftPr = gh.createDraftPr.bind(gh);
    gh.createDraftPr = (repo, title, body, head, base) => {
      if (!head.startsWith("tm/fix/") || controller.signal.aborted) return createDraftPr(repo, title, body, head, base);
      controller.abort("SIGINT");
      return new Promise(() => {});
    };

    const stopped = await night({ signal: controller.signal });

    expect(stopped.status).toBe("interrupted");
    expect(completed(stopped.ledgerFile)).toEqual(["scout", "canary", "diagnose"]);
    expect(agentRuns(stopped.ledgerFile)).toBe(1);
    expect(fixPrs()).toEqual([]);

    const result = await night({ clock: new FakeClock(Date.now() + MINUTE) });

    expect(result.nightId).toBe(stopped.nightId);
    expect(events(result.ledgerFile, "stage.failed")).toEqual([]);
    expect(completed(result.ledgerFile)).toEqual(STAGE_NAMES);
    expect(agentRuns(result.ledgerFile)).toBe(1);
    expect(fixPrs()).toHaveLength(1);
    expect(await reportText(result.nightId)).toContain("Merge Guard: PASS");
  }, 60000);

  it("finishes a migration whose push was rejected twice with one agent run", async () => {
    // The remote turns the first two pushes down.
    const hook = "#!/bin/sh\necho x >> rejected\n[ $(wc -l < rejected) -gt 2 ]\n";
    fs.writeFileSync(path.join(bare, "hooks", "pre-receive"), hook, { mode: 0o755 });

    const result = await night({ hours: 2 });

    const failures = events(result.ledgerFile, "stage.failed").map((r) => r.data.reason);
    expect(failures).toHaveLength(2);
    for (const reason of failures) expect(reason).toContain("push_branch failed");
    expect(completed(result.ledgerFile)).toEqual(STAGE_NAMES);
    expect(agentRuns(result.ledgerFile)).toBe(1);
    expect(fixPrs()).toHaveLength(1);
  }, 60000);

  it("clones again in the next cycle after a clone that failed, with one agent run", async () => {
    // The remote is gone until the night waits for its next cycle, as when the connection is lost.
    const away = `${bare}.away`;
    fs.renameSync(bare, away);
    const clock = new FakeClock(Date.now());
    const sleep = clock.sleep.bind(clock);
    clock.sleep = async (ms) => {
      if (fs.existsSync(away)) fs.renameSync(away, bare);
      await sleep(ms);
    };

    const result = await night({ clock, hours: 2 });

    expect(events(result.ledgerFile, "stage.failed")).toHaveLength(1);
    expect(events(result.ledgerFile, "migrate.not_started")).toHaveLength(1);
    expect(events(result.ledgerFile, "stages.skipped")).toEqual([]);
    expect(completed(result.ledgerFile)).toEqual(STAGE_NAMES);
    expect(agentRuns(result.ledgerFile)).toBe(1);
    expect(fixPrs()).toHaveLength(1);
  }, 60000);

  it("opens the fix pull request against the target's base branch, not always main", async () => {
    await gh.createRef(REPO, "release", baseSha);
    await gh.createRef(REPO, "main", "c".repeat(40));

    const result = await night({ targets: [{ repo: REPO, baseRef: "release" }] });

    expect(events(result.ledgerFile, "stage.failed")).toEqual([]);
    expect(completed(result.ledgerFile)).toEqual(STAGE_NAMES);
    expect(fixPrs()[0].base).toEqual({ ref: "release", sha: baseSha });
  }, 60000);

  it("migrates and names the diagnosis that has something to change, also when another comes first", async () => {
    scriptRuns(gh, { new: { axe: "failure" } });
    const list = gh.listWorkflowRuns;
    // On the canary branch the `test` job fails too, over a tool that no file of the repository mentions.
    gh.listWorkflowRuns = async (repo, sha) => {
      const runs = await list(repo, sha);
      const onCanary = [...gh.refs.values()].some((r) => r.object.sha === sha && r.ref.startsWith("refs/heads/tm/canary/"));
      for (const job of onCanary ? runs.flatMap((run) => gh.jobs.get(run.id) ?? []) : []) job.conclusion = "failure";
      return runs;
    };
    gh.getJobLog = async (_repo, jobId) => {
      const job = [...gh.jobs.values()].flat().find((j) => j.id === jobId);
      return job?.name === "test" ? "conda: command not found\n##[error]Process completed with exit code 127." : UNSUPPORTED;
    };

    const result = await night();

    const diagnose = events(result.ledgerFile, "stage.completed").find((r) => r.data.stage === "diagnose")!;
    expect(diagnose.data.detail).toContain("playwright");
    expect(completed(result.ledgerFile)).toEqual(STAGE_NAMES);
    expect(await reportText(result.nightId)).toContain("the diagnosis for CI checks / test was not migrated");
  }, 60000);

  it("skips verify and guard when there is no forward fix, and says why", async () => {
    vi.stubEnv("FAKE_TIRION_MODE", "no-forward-fix");

    const result = await night();

    expect(events(result.ledgerFile, "stage.failed")).toEqual([]);
    expect(completed(result.ledgerFile)).toEqual(["scout", "canary", "diagnose", "migrate"]);
    expect(events(result.ledgerFile, "stages.skipped")[0].data.stages).toEqual(["verify", "guard"]);
    expect(events(result.ledgerFile, "cycle.unchanged")).toHaveLength(1);
    expect(agentRuns(result.ledgerFile)).toBe(1);
    expect(fixPrs()).toEqual([]);

    const report = await reportText(result.nightId);
    const why = "No released version supports ubuntu-26.04";
    expect(leadLine(report)).toBe(`Needs your attention: 1 job(s) regressed in ${REPO} and there is no fix.`);
    expect(report).toContain(`Fix pull request: none. Outcome no-change: ${why}`);
    expect(report).toContain(`not run: verify, guard. migrate gave no usable result: no-change: ${why}`);
  }, 60000);
});
