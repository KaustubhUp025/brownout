import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runCanaryWorkflow } from "../src/crew/canaryWorkflow.js";
import { nightCost } from "../src/night/cost.js";
import { nightSettings, runNightCommand } from "../src/night/commands.js";
import { readLedgerFile } from "../src/night/journal.js";
import { acquireLock } from "../src/night/lock.js";
import { missingPrerequisites } from "../src/night/preflight.js";
import { cycleWaitMs } from "../src/night/run.js";
import { workflowStages } from "../src/night/stages.js";
import { readProvenance } from "../src/guard/provenance.js";
import type { NightStages } from "../src/night/types.js";
import { createReport } from "../src/report/report.js";
import { CheckpointStore } from "../src/store/checkpointStore.js";
import { FakeGitHubClient } from "./fakes/FakeGitHubClient.js";
import { MERGE_SHA, guardedStages, mergeOnDisk } from "./fakes/guardedNight.js";
import {
  FakeClock,
  HEALTHY,
  MINUTE,
  READY,
  RECHECK_TARGETS,
  START,
  World,
  effects,
  newWorld,
  recheckKey,
  recheckWorld,
  scriptedStages,
  startNight
} from "./fakes/nightScenario.js";
import { BASE_SHA, FAST_VERIFY, FIX_PR, FIX_SHA, REPO, fixGitHub, scriptRuns } from "./fakes/verifierScenario.js";

let runId: string;
let dir: string;

beforeEach(() => {
  runId = `${process.pid}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  dir = path.join(os.tmpdir(), `brownout-night-${runId}`);
  fs.mkdirSync(dir, { recursive: true });
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const STAGE_NAMES = ["scout", "canary", "diagnose", "migrate", "verify", "guard"];
const stagesRun = () => effects(dir).filter((e) => STAGE_NAMES.includes(e));
const count = (effect: string) => effects(dir).filter((e) => e === effect).length;

const recordsOf = (ledgerFile: string) => readLedgerFile(ledgerFile).records;
const events = (ledgerFile: string, event: string) => recordsOf(ledgerFile).filter((r) => r.event === event);

async function reportText(nightId: string): Promise<string> {
  const report = await createReport({ nightId, runsDir: path.join(dir, "runs") });
  return fs.readFileSync(report.markdownFile, "utf8");
}

/** Runs a night in a child process until it hangs at `hangAt`, kills it with SIGKILL and returns its ledger. */
async function killNightAt(hangAt: string) {
  const script = fileURLToPath(new URL("./fixtures/runNightChild.ts", import.meta.url));
  const child = spawn(process.execPath, ["--import", "tsx", script, runId, hangAt], { stdio: "pipe" });
  let logs = "";
  child.stderr?.on("data", (d) => (logs += d.toString()));
  const exited = new Promise((resolve) => child.once("exit", resolve));

  const waitStart = Date.now();
  while (!fs.existsSync(path.join(dir, "hanging"))) {
    if (Date.now() - waitStart > 15000 || child.exitCode !== null) {
      child.kill("SIGKILL");
      throw new Error(`The child did not reach ${hangAt}. Logs: ${logs}`);
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  child.kill("SIGKILL");
  await exited;

  const saved = JSON.parse(fs.readFileSync(path.join(dir, "state", "night_current.json"), "utf8"));
  const ledger = path.join(dir, "runs", "2026-12-20", `night-${saved.id}.jsonl`);
  return { saved, ledger };
}

const handoffsOf = (ledgerFile: string) => events(ledgerFile, "omega.handoff").map((r) => r.data);
const boundaries = (ledgerFile: string) => handoffsOf(ledgerFile).map((h) => `${h.from}>${h.to}`);
const ALL_BOUNDARIES = ["scout>canary", "canary>diagnose", "diagnose>migrate", "migrate>verify", "verify>guard"];

describe("night", () => {
  it("runs each stage once for one fix, then only records cycle.unchanged, all in one ledger", async () => {
    const result = await startNight(dir, newWorld());

    expect(result.status).toBe("finished");
    expect(stagesRun()).toEqual(STAGE_NAMES);
    expect(events(result.ledgerFile, "cycle.unchanged")).toHaveLength(3);
    expect(events(result.ledgerFile, "cycle.unchanged")[0].data).toMatchObject({ baseSha: "a".repeat(40), fixHead: "b".repeat(40) });
    expect(events(result.ledgerFile, "night.finished")).toHaveLength(1);
    // The night runs past midnight; its file and the stages' own entries stay under the start date.
    expect(result.ledgerFile).toBe(path.join(dir, "runs", "2026-12-20", `night-${result.nightId}.jsonl`));
    expect(recordsOf(result.ledgerFile).map((r) => r.step)).toContain("tirion.finished");
    expect(fs.existsSync(path.join(dir, "runs", "2026-12-21"))).toBe(false);

    const beats = events(result.ledgerFile, "heartbeat").map((r) => Date.parse(r.ts));
    expect(Math.max(...beats.slice(1).map((t, i) => t - beats[i]))).toBeLessThanOrEqual(5 * MINUTE);

    const report = await reportText(result.nightId);
    expect(report.split("\n")[0]).toContain("waiting for your review");
    expect(report).toContain("Unchanged cycles: 3");
    expect(report).toContain("Time alive (from 32 heartbeats): 2 h 0 min");
    expect(report).toContain("[ubuntu-24.04 run](https://github.com/o/r/actions/runs/1)");
    expect(report).toContain("Recorded cost: $0.1200");
    expect(report).toContain("Nothing was recorded.");
  });

  it("verifies again when the fix pull request head moves, without migrating again", async () => {
    const world = newWorld();
    const clock = new FakeClock();
    const sleep = clock.sleep.bind(clock);
    clock.sleep = async (ms) => {
      world.fixHead = "c".repeat(40);
      await sleep(ms);
    };

    await startNight(dir, world, { clock, hours: 1 });

    expect(stagesRun()).toEqual([...STAGE_NAMES, "verify", "guard"]);
  });

  /** Kills a night at `hangAt`, resumes it in `world` and checks what holds for every such kill. */
  async function resumeAfterKill(hangAt: string, world: World = newWorld()) {
    const { saved, ledger } = await killNightAt(hangAt);
    const lastBeforeKill = recordsOf(ledger).at(-1)?.ts;
    const result = await startNight(dir, world, { clock: new FakeClock(START + 45 * MINUTE) });

    expect(result.nightId).toBe(saved.id);
    expect(events(result.ledgerFile, "night.resumed")[0].data.lastEventAt).toBe(lastBeforeKill);
    expect(count("paid migration")).toBe(1);
    expect(count("scout")).toBe(1);
    expect(count("canary")).toBe(1);

    const report = await reportText(result.nightId);
    expect(report).toContain("Resumes: 1");
    expect(report).toContain(`Gap: no heartbeat from ${new Date(START).toISOString()}`);
    return result;
  }

  it("does not run the agent again after a kill during it", async () => {
    const result = await resumeAfterKill("agent");

    expect(events(result.ledgerFile, "migrate.not_repeated")).toHaveLength(1);
    expect(count("migrate")).toBe(1);
    expect(count("opened pull request")).toBe(0);
    expect(count("verify")).toBe(0);
  }, 30000);

  it("verifies and guards the existing fix PR after a kill that followed the agent", async () => {
    const result = await resumeAfterKill("migrate", { ...newWorld(), agentFinished: true });

    expect(events(result.ledgerFile, "migrate.not_repeated")).toEqual([]);
    // The migrate stage is finished from what the agent left; the agent and the PR are not made again.
    expect(count("migrate")).toBe(2);
    expect(count("opened pull request")).toBe(1);
    expect(count("verify")).toBe(1);
    expect(count("guard")).toBe(1);
  }, 30000);

  it("runs verify again after a kill during it, without migrating again", async () => {
    const result = await resumeAfterKill("verify");

    expect(events(result.ledgerFile, "migrate.not_repeated")).toEqual([]);
    expect(count("migrate")).toBe(1);
    expect(count("opened pull request")).toBe(1);
    expect(count("verify")).toBe(2);
  }, 30000);

  it("posts nothing for a fix GitHub merged after a kill that followed success, and records the merge", async () => {
    await killNightAt("guard-success");
    expect(count("status brownout/guard success")).toBe(1);
    mergeOnDisk(dir);

    const world = newWorld();
    const clock = new FakeClock(START + 45 * MINUTE);
    const result = await startNight(dir, world, { clock, stages: guardedStages(world, dir) });

    const stepData = (step: string) => recordsOf(result.ledgerFile).filter((r) => r.step === step).map((r) => r.data);
    expect(events(result.ledgerFile, "stage.failed")).toEqual([]);
    expect(count("guard")).toBe(2);
    expect(effects(dir).filter((e) => e.startsWith("status "))).toEqual([
      "status brownout/guard pending",
      "status brownout/guard success"
    ]);
    expect(count("enableAutoMerge")).toBe(1);
    expect(stepData("guard.already_merged")).toMatchObject([{ repo: REPO, prNumber: FIX_PR, fixSha: FIX_SHA, mergeCommit: MERGE_SHA }]);
    expect(events(result.ledgerFile, "merged").filter((r) => r.step === "guard.provenance")).toHaveLength(1);
    const runKey = `verify-v1-KaustubhUp025-keep-a-changelog-${FIX_SHA}-ubuntu-24.04--ubuntu-26.04`;
    fs.rmSync(path.join(".brownout-state", runKey), { recursive: true, force: true });
  }, 30000);

  it.each(["pending", "armed"])(
    "finishes a Guard killed once it was %s, arming at most once and repeating nothing else",
    async (step) => {
      const { saved } = await killNightAt(`guard-${step}`);
      expect(count("status brownout/guard pending")).toBe(1);
      expect(count("status brownout/guard success")).toBe(0);

      const world = newWorld();
      const clock = new FakeClock(START + 45 * MINUTE);
      const result = await startNight(dir, world, { clock, stages: guardedStages(world, dir) });

      expect(result.nightId).toBe(saved.id);
      expect(events(result.ledgerFile, "stage.failed")).toEqual([]);
      expect(events(result.ledgerFile, "guard.resumed").map((r) => r.data)).toEqual([
        { repo: REPO, fixSha: FIX_SHA, startedAt: expect.any(String) }
      ]);
      expect(effects(dir).filter((e) => e.startsWith("status brownout/guard")).at(-1)).toBe("status brownout/guard success");
      expect(count("enableAutoMerge")).toBe(1);
      expect(count("paid migration")).toBe(1);
      expect(count("opened pull request")).toBe(1);
      expect(count("migrate")).toBe(1);
      expect(count("verify")).toBe(1);
      expect(count("guard")).toBe(2);
      const armed = recordsOf(result.ledgerFile).filter((r) => r.step === "guard.armed");
      expect(armed).toHaveLength(1);
      expect(armed[0].data.alreadyArmed).toBe(step === "armed" ? true : undefined);
      expect(boundaries(result.ledgerFile)).toEqual(ALL_BOUNDARIES);
      expect(await reportText(result.nightId)).toContain(`Guard resumed for ${REPO} at ${FIX_SHA.slice(0, 7)}`);
      const runKey = `verify-v1-KaustubhUp025-keep-a-changelog-${FIX_SHA}-ubuntu-24.04--ubuntu-26.04`;
      fs.rmSync(path.join(".brownout-state", runKey), { recursive: true, force: true });
    },
    30000
  );

  it("records one handoff per stage boundary, with the keys of the result and none of its values", async () => {
    const result = await startNight(dir, newWorld());

    const handoffs = handoffsOf(result.ledgerFile);
    expect(boundaries(result.ledgerFile)).toEqual(ALL_BOUNDARIES);
    expect(handoffs.map((h) => h.payloadKeys)).toEqual([
      ["jobs"],
      ["from", "jobs", "to"],
      ["diagnoses"],
      ["outcome", "prNumber", "prUrl"],
      ["fixSha", "from", "gate", "jobs", "to"]
    ]);
    const base = "a".repeat(40);
    const fix = "b".repeat(40);
    expect(handoffs.map((h) => h.sha)).toEqual([base, base, base, fix, fix]);
    expect(handoffs[0]).toMatchObject({ nightId: result.nightId, cycle: 1, repo: REPO, runKey: null, checkpointId: null });
    for (const value of ["playwright", "axe", "pull/7", "environment-regression"]) {
      expect(JSON.stringify(handoffs)).not.toContain(value);
    }
    expect(await reportText(result.nightId)).toContain(`${REPO}: scout → (no checkpoint) canary → (no checkpoint) diagnose`);
  });

  it("marks the handoff of a reused result, and records none for an unusable stage", async () => {
    const stages = scriptedStages(newWorld(), dir);
    const omega = { runKey: "key", workflowRunId: "run-1", checkpointId: "workflow_checkpoint_1a2b3c4d-0000" };
    const run: NightStages["run"] = {
      ...stages.run,
      scout: async (context) => ({ ...(await stages.run.scout(context)), omega }),
      canary: async (context) => ({ ...(await stages.run.canary(context)), omega, producedAt: "2026-12-18T00:00:00Z" }),
      diagnose: async (context) => ({ ...(await stages.run.diagnose(context)), usable: false })
    };

    const result = await startNight(dir, newWorld(), { stages: { ...stages, run } });

    const handoffs = handoffsOf(result.ledgerFile);
    expect(boundaries(result.ledgerFile)).toEqual(["scout>canary", "canary>diagnose"]);
    expect(handoffs[0]).toMatchObject(omega);
    expect(handoffs[0]).not.toHaveProperty("reused");
    expect(handoffs[1]).toMatchObject({ ...omega, reused: true });
    expect(await reportText(result.nightId)).toContain("scout → (1a2b3c4d) canary → (reused) diagnose");
  });

  it("stops paid stages once the recorded cost reaches the budget", async () => {
    const world = { ...newWorld(), modelCostUsd: 0.5 };

    const result = await startNight(dir, world, { maxUsd: 0.4 });

    expect(count("paid model call")).toBe(1);
    expect(count("paid migration")).toBe(0);
    expect(events(result.ledgerFile, "budget.reached")[0].data).toMatchObject({ skipped: "migrate", recordedUsd: 0.5 });
    const report = await reportText(result.nightId);
    expect(report.split("\n")[0]).toContain("the budget was reached");
    expect(report).toContain("Budget stop for");
  });

  it("counts a migration of unknown cost as $0.05", async () => {
    const world = { ...newWorld(), costMicros: 0 };
    const clock = new FakeClock();
    const sleep = clock.sleep.bind(clock);
    clock.sleep = async (ms) => {
      world.baseSha = "d".repeat(40);
      await sleep(ms);
    };

    const result = await startNight(dir, world, { clock, maxUsd: 0.05 });

    expect(count("paid migration")).toBe(1);
    expect(count("canary")).toBe(2);
    expect(nightCost(recordsOf(result.ledgerFile))).toEqual({ recordedUsd: 0, unknownRuns: 1, countedUsd: 0.05 });
    expect(events(result.ledgerFile, "budget.reached")).toHaveLength(1);
    expect(await reportText(result.nightId)).toContain("Runs with unknown cost: 1");
  });

  it("records a failed stage and retries only that stage in the next cycle", async () => {
    const world = newWorld();
    world.failing.verify = "SONAR_TOKEN is not set.";
    world.during = async (stage) => {
      if (stage === "verify" && count("verify") > 1) delete world.failing.verify;
    };

    const result = await startNight(dir, world);

    expect(stagesRun()).toEqual(["scout", "canary", "diagnose", "migrate", "verify", "verify", "guard"]);
    expect(events(result.ledgerFile, "stage.failed")[0].data).toMatchObject({ stage: "verify", reason: "SONAR_TOKEN is not set." });
    expect(await reportText(result.nightId)).toContain("SONAR\\_TOKEN is not set.");
    // The retried stage is not handed its input a second time.
    expect(boundaries(result.ledgerFile)).toEqual(ALL_BOUNDARIES);
  });

  it("attempts a failed migration only once per base SHA", async () => {
    const world = newWorld();
    world.failing.migrate = "boundary rejected the diff";

    const result = await startNight(dir, world);

    expect(count("paid migration")).toBe(1);
    expect(events(result.ledgerFile, "stages.skipped")[0].data.reason).toContain("already attempted");
    expect(events(result.ledgerFile, "cycle.unchanged").length).toBeGreaterThan(0);
  });

  it("runs a migration again that failed before its agent started, and records why", async () => {
    const world = newWorld();
    world.failsToStart = 1;

    const result = await startNight(dir, world);

    expect(stagesRun()).toEqual(["scout", "canary", "diagnose", "migrate", "migrate", "verify", "guard"]);
    expect(count("paid migration")).toBe(1);
    expect(events(result.ledgerFile, "migrate.not_started")).toHaveLength(1);
    expect(events(result.ledgerFile, "migrate.not_started")[0].data).toMatchObject({ repo: REPO, reason: expect.stringContaining("error connecting to") });
    expect(events(result.ledgerFile, "stages.skipped")).toEqual([]);
  });

  it("gives back the attempt of a migration that did not start at most 3 times, then the attempt counts", async () => {
    const world = newWorld();
    world.failsToStart = 10;

    const result = await startNight(dir, world, { hours: 12 });

    expect(count("migrate")).toBe(4);
    expect(events(result.ledgerFile, "migrate.not_started")).toHaveLength(3);
    expect(count("paid migration")).toBe(0);
    expect(events(result.ledgerFile, "stages.skipped")[0].data.reason).toContain("already attempted");
  });

  it("never starts a migration again that failed after its agent started", async () => {
    const world = newWorld();
    world.failing.migrate = "push_branch failed";

    const result = await startNight(dir, world, { hours: 12 });

    expect(count("migrate")).toBe(1);
    expect(count("paid migration")).toBe(1);
    expect(events(result.ledgerFile, "migrate.not_started")).toEqual([]);
  });

  it("finishes a migration whose agent finished but whose push failed, also over budget, without the agent", async () => {
    const world = { ...newWorld(), costMicros: 2_000_000 };
    world.failing.migrate = "push_branch failed";
    world.during = async (stage) => {
      if (stage !== "migrate") return;
      if (world.agentFinished) delete world.failing.migrate;
      else world.agentFinished = true;
    };

    const result = await startNight(dir, world, { maxUsd: 1 });

    expect(count("paid migration")).toBe(1);
    expect(stagesRun()).toEqual(["scout", "canary", "diagnose", "migrate", "migrate", "verify", "guard"]);
    expect(events(result.ledgerFile, "stages.skipped")).toEqual([]);
  });

  it("doubles the wait after three failed cycles in a row, up to two hours", async () => {
    expect([1, 2, 3, 4, 5, 9].map((n) => cycleWaitMs(30, n) / MINUTE)).toEqual([30, 30, 60, 120, 120, 120]);
    const world = newWorld();
    world.failing.scout = "no access";

    const result = await startNight(dir, world, { hours: 6 });

    const starts = events(result.ledgerFile, "cycle.started").map((r) => (Date.parse(r.ts) - START) / MINUTE);
    expect(starts).toEqual([0, 30, 60, 120, 240]);
  });

  it("reuses a completed canary run of the same base SHA without opening anything", async () => {
    const gh = fixGitHub();
    scriptRuns(gh, { new: { axe: "failure" } });
    const store = new CheckpointStore({ stateDir: path.join(dir, "state") });
    const runsDir = path.join(dir, "runs");
    const runKey = `canary:v2:${REPO}:${BASE_SHA.slice(0, 7)}:ubuntu-24.04->ubuntu-26.04`;
    await runCanaryWorkflow({ ...FAST_VERIFY, repo: REPO, to: "ubuntu-26.04", gh, store, runKey, runsDir });
    const before = { prs: gh.prs.size, commits: gh.commits.size };

    const output = await workflowStages({ gh, store }).run.canary({
      nightId: "n", cycle: 1, repo: REPO, baseRef: "main", baseSha: BASE_SHA, from: "ubuntu-24.04", to: "ubuntu-26.04",
      manifestPath: "", runsDir, evidenceDir: path.join(dir, "evidence"), files: {}, allowModelCall: () => false
    });

    expect(output).toMatchObject({ usable: true, detail: "1 of 2 jobs regressed" });
    expect({ prs: gh.prs.size, commits: gh.commits.size }).toEqual(before);
    fs.rmSync(path.join(".brownout-state", runKey.replace(/[^a-zA-Z0-9._-]/g, "-")), { recursive: true, force: true });
  });

  it("names every missing prerequisite of the paid stages, never a value", async () => {
    const env = { BROWNOUT_ANTHROPIC_KEY: "model-key-value", SONAR_TOKEN: " " };

    expect(await missingPrerequisites(env, async () => false)).toEqual(["SONAR_TOKEN", "a working Docker"]);
    expect(await missingPrerequisites({}, async () => true)).toEqual(["BROWNOUT_ANTHROPIC_KEY", "SONAR_TOKEN"]);
    expect(await missingPrerequisites({ ...env, SONAR_TOKEN: "t" }, async () => true)).toEqual([]);
  });

  it("exits 1 from `brownout night` before any stage, lock or ledger when something is missing", async () => {
    const preflight = async () => ["BROWNOUT_ANTHROPIC_KEY", "SONAR_TOKEN", "a working Docker"];
    const store = new CheckpointStore({ stateDir: path.join(dir, "state") });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const before = process.exitCode;

    try {
      await runNightCommand({}, { gh: fixGitHub(), store, runsDir: path.join(dir, "runs"), preflight });

      expect(process.exitCode).toBe(1);
      expect(errors.mock.calls.join("\n")).toContain("BROWNOUT_ANTHROPIC_KEY, SONAR_TOKEN, a working Docker");
      expect(fs.readdirSync(dir)).toEqual([]);
    } finally {
      process.exitCode = before;
      errors.mockRestore();
    }
  });

  it("checks nothing with a budget of 0, and a resumed night by the budget it was started with", async () => {
    let checks = 0;
    const preflight = async () => {
      checks++;
      return ["SONAR_TOKEN"];
    };
    expect((await startNight(dir, newWorld(), { maxUsd: 0, preflight, hours: 0.1 })).status).toBe("finished");
    expect(checks).toBe(0);

    const controller = new AbortController();
    const world = newWorld();
    world.during = async () => controller.abort("SIGINT");
    const later = new FakeClock(START + 10 * MINUTE);
    await startNight(dir, world, { signal: controller.signal, clock: later });

    const resume = startNight(dir, newWorld(), { maxUsd: 0, preflight, clock: new FakeClock(START + 11 * MINUTE) });
    await expect(resume).rejects.toThrow("Missing for the paid stages: SONAR_TOKEN");
    expect(checks).toBe(1);
  });

  it("refuses a second process and takes over the lock of a dead one", async () => {
    const lock = path.join(dir, "state", "night.lock");
    acquireLock(lock, { pid: 111 });

    await expect(startNight(dir, newWorld(), { isAlive: () => true })).rejects.toThrow(/Another night is running \(process 111\)/);
    expect(fs.existsSync(path.join(dir, "runs"))).toBe(false);

    const result = await startNight(dir, newWorld(), { isAlive: () => false });
    expect(result.status).toBe("finished");
    expect(fs.existsSync(lock)).toBe(false);
  });

  it("records night.interrupted without finishing, resumes it, and starts another only with --new", async () => {
    const controller = new AbortController();
    const world = newWorld();
    world.during = async (stage) => {
      if (stage === "canary") controller.abort("SIGINT");
    };

    const stopped = await startNight(dir, world, { signal: controller.signal });

    expect(stopped.status).toBe("interrupted");
    expect(events(stopped.ledgerFile, "night.interrupted")[0].data.reason).toBe("SIGINT");
    expect(events(stopped.ledgerFile, "night.finished")).toHaveLength(0);
    expect(events(stopped.ledgerFile, "stage.failed")).toHaveLength(0);

    const other = await startNight(dir, newWorld(), { forceNew: true, hours: 0.1, clock: new FakeClock(START + MINUTE) });
    expect(other.nightId).not.toBe(stopped.nightId);
  });
});

describe("night: re-checks", () => {
  const BASE = "a".repeat(40);
  const starts = () => effects(dir).filter((e) => e.startsWith("recheck start "));
  const dataOf = (ledgerFile: string, event: string) => events(ledgerFile, event).map((r) => r.data);
  const healthyOnly = { targets: [{ repo: HEALTHY, baseRef: "main" }] };

  it("re-checks a merged fix and a healthy control exactly once per slot", async () => {
    const result = await startNight(dir, recheckWorld(), { targets: RECHECK_TARGETS, hours: 5 });

    expect(events(result.ledgerFile, "cycle.finished").length).toBeGreaterThan(6);
    expect(count("recheck")).toBe(4);
    expect(starts()).toEqual(
      [0, 1].flatMap((slot) => [
        `recheck start ${recheckKey(REPO, READY, BASE, slot)}`,
        `recheck start ${recheckKey(HEALTHY, "main", BASE, slot)}`
      ])
    );
    const rechecks = dataOf(result.ledgerFile, "cycle.recheck");
    expect(rechecks.map((d) => [d.repo, d.ref, d.kind, d.slot])).toEqual([
      [REPO, READY, "merged-fix", 0],
      [HEALTHY, "main", "control", 0],
      [REPO, READY, "merged-fix", 1],
      [HEALTHY, "main", "control", 1]
    ]);
    expect(rechecks[0]).toMatchObject({
      sha: BASE,
      jobs: [{ name: "CI checks / axe", fromResult: "success", toResult: "success" }],
      file: expect.stringContaining("recheck.json")
    });
    // The first one comes in the cycle that saw the merge.
    expect(events(result.ledgerFile, "cycle.recheck")[0].ts).toBe(new Date(START).toISOString());
    expect(events(result.ledgerFile, "recheck.regressed")).toEqual([]);
    const report = (await reportText(result.nightId)).replace(/\u200b/g, "");
    expect(report).toContain(
      `${REPO} ${READY}: 2 re-check(s); last result: ubuntu-24.04 1 of 1 jobs success; ubuntu-26.04 1 of 1 jobs success`
    );
    expect(report).toContain(`${HEALTHY} main: 2 re-check(s)`);
  });

  it("never re-checks an unmerged fix, a failed target or a target that fails on both images", async () => {
    const world: World = { ...newWorld(), merged: false, canaries: { "o/failed": "error", "o/both": "both-fail" } };
    const targets = [REPO, "o/failed", "o/both"].map((repo) => ({ repo, baseRef: "main" }));

    const result = await startNight(dir, world, { targets, hours: 5 });

    expect(events(result.ledgerFile, "stage.failed").length).toBeGreaterThan(0);
    expect(count("recheck")).toBe(0);
    expect(events(result.ledgerFile, "cycle.recheck")).toEqual([]);
    expect(await reportText(result.nightId)).toContain("No re-check is recorded.");
  });

  it("records a job that stops passing on the new image and puts it in the attention line", async () => {
    const world = recheckWorld();
    const clock = new FakeClock();
    const sleep = clock.sleep.bind(clock);
    clock.sleep = async (ms) => {
      world.recheckTo = "failure";
      await sleep(ms);
    };

    const result = await startNight(dir, world, { ...healthyOnly, clock, hours: 4 });

    expect(dataOf(result.ledgerFile, "recheck.regressed")).toEqual([
      { repo: HEALTHY, ref: "main", sha: BASE, job: "CI checks / axe", before: "success", after: "failure" }
    ]);
    const lead = (await reportText(result.nightId)).replace(/\u200b/g, "").split("\n")[0];
    expect(lead).toContain(`Re-check of ${HEALTHY} main: job CI checks / axe went from success to failure`);
  });

  it("records a re-check that throws, without failing the cycle, and tries again in the next slot", async () => {
    const world = recheckWorld();
    world.failing.recheck = "no workflow runs appeared";
    world.during = async (stage) => {
      if (stage === "recheck" && count("recheck") > 1) delete world.failing.recheck;
    };

    const result = await startNight(dir, world, { ...healthyOnly, hours: 4 });

    expect(dataOf(result.ledgerFile, "recheck.failed")).toEqual([
      { repo: HEALTHY, ref: "main", slot: 0, reason: "no workflow runs appeared" }
    ]);
    expect(dataOf(result.ledgerFile, "cycle.recheck").map((d) => d.slot)).toEqual([1]);
    expect(count("recheck")).toBe(2);
    expect(dataOf(result.ledgerFile, "cycle.finished").map((d) => d.outcome)).not.toContain("failed");
    expect(await reportText(result.nightId)).toContain("no workflow runs appeared");
  });

  it("starts no re-check with less than 30 minutes left", async () => {
    const result = await startNight(dir, recheckWorld(), { targets: RECHECK_TARGETS, hours: 0.4 });

    expect(count("recheck")).toBe(0);
    expect(dataOf(result.ledgerFile, "recheck.skipped")[0]).toMatchObject({
      repo: REPO,
      ref: READY,
      reason: "Less than 30 minutes are left before the deadline."
    });
    expect((await reportText(result.nightId)).replace(/\u200b/g, "")).toContain(`re-check of ${READY} not run`);
  });

  it("picks up a re-check killed midway under the same run key, starting and opening nothing twice", async () => {
    const { saved } = await killNightAt("recheck");
    const key = `recheck start ${recheckKey(REPO, READY, BASE, 0)}`;
    expect(starts()).toEqual([key]);

    const clock = new FakeClock(START + 45 * MINUTE);
    const result = await startNight(dir, recheckWorld(), { targets: RECHECK_TARGETS, clock });

    expect(result.nightId).toBe(saved.id);
    expect(starts()).toEqual([key, `recheck start ${recheckKey(HEALTHY, "main", BASE, 0)}`]);
    expect(dataOf(result.ledgerFile, "cycle.recheck").map((d) => [d.repo, d.slot])).toEqual([
      [REPO, 0],
      [HEALTHY, 0]
    ]);
    expect(count("opened pull request")).toBe(1);
    expect(count("paid migration")).toBe(1);
  }, 30000);

  it("runs the real canary on new branches in each slot and night, and not again within one", async () => {
    const gh = fixGitHub();
    scriptRuns(gh);
    await gh.createRef(REPO, READY, FIX_SHA);
    const store = new CheckpointStore({ stateDir: path.join(dir, "state") });
    const stages = workflowStages({ gh, store, verifierSettings: FAST_VERIFY });
    const runsDir = path.join(dir, "runs");
    const recheck = (nightId: string, slot: number) =>
      stages.recheck(
        {
          nightId, slot, cycle: 1, repo: REPO, baseRef: "main", baseSha: FIX_SHA, from: "ubuntu-24.04", to: "ubuntu-26.04",
          manifestPath: "", runsDir, evidenceDir: path.join(dir, "evidence"), files: {}, allowModelCall: () => false
        },
        READY
      );
    const made = () => ({ prs: gh.prs.size, commits: gh.commits.size, runs: gh.runs.size });
    const before = made();

    const first = await recheck("night-one", 0);

    expect(first).toMatchObject({ ref: READY, sha: FIX_SHA });
    expect(first.jobs).toContainEqual({ name: "CI checks / axe", fromResult: "success", toResult: "success" });
    expect(fs.existsSync(first.file)).toBe(true);
    const once = made();
    expect(once).toEqual({ prs: before.prs + 2, commits: before.commits + 2, runs: before.runs + 2 });
    expect([...gh.prs.values()].slice(-2).map((pr) => [pr.base?.ref, pr.draft])).toEqual([
      ["main", true],
      ["main", true]
    ]);
    expect(store.load(recheckKey(REPO, READY, FIX_SHA, 0))).not.toBeNull();

    await recheck("night-one", 0);
    expect(made()).toEqual(once);
    await recheck("night-one", 1);
    expect(made().runs).toBe(once.runs + 2);
    await recheck("night-two", 0);
    expect(made().runs).toBe(once.runs + 4);
  });

  it.each(["0", "-1", "soon", ""])("refuses --recheck-hours '%s'", (value) => {
    expect(() => nightSettings({ "recheck-hours": value })).toThrow("--recheck-hours must be a positive number.");
  });

  it("re-checks every 3 hours unless told otherwise", () => {
    expect(nightSettings({}).recheckHours).toBe(3);
    expect(nightSettings({ "recheck-hours": "1.5" }).recheckHours).toBe(1.5);
  });
});

describe("night: merge provenance", () => {
  const PR = 7;

  /** The scripted night with a Guard that armed PR 7, read from `gh`. */
  function armedStages(world: World, gh: FakeGitHubClient): NightStages {
    const stages = scriptedStages(world, dir);
    const record = {
      repo: REPO,
      prNumber: PR,
      baseSha: world.baseSha,
      fixSha: world.fixHead,
      verdict: "pass",
      checks: [],
      armed: true
    };
    return {
      ...stages,
      run: {
        ...stages.run,
        guard: async (context) => {
          const output = await stages.run.guard(context);
          fs.writeFileSync(output.file!, JSON.stringify(record), "utf8");
          return output;
        }
      },
      readProvenance: (guard) => readProvenance(gh, guard)
    };
  }

  function openFix(world: World): FakeGitHubClient {
    const gh = new FakeGitHubClient({}, world.baseSha);
    const head = { sha: world.fixHead };
    gh.prs.set(PR, { number: PR, html_url: "u", draft: false, state: "open", head, base: { ref: "ready/x" }, autoMerge: true });
    return gh;
  }

  const merge = (gh: FakeGitHubClient) => Object.assign(gh.prs.get(PR)!, { state: "closed", merged: true });
  const provenanceOf = (ledgerFile: string) => recordsOf(ledgerFile).filter((r) => r.step === "guard.provenance");

  it("records the merge on an unchanged cycle and then stops reading", async () => {
    const world = newWorld();
    const gh = openFix(world);
    const read = vi.spyOn(gh, "getPullRequest");
    const clock = new FakeClock();
    const sleep = clock.sleep.bind(clock);
    clock.sleep = async (ms) => {
      merge(gh);
      await sleep(ms);
    };

    const result = await startNight(dir, world, { clock, stages: armedStages(world, gh) });

    expect(events(result.ledgerFile, "cycle.unchanged")).toHaveLength(3);
    expect(provenanceOf(result.ledgerFile).map((r) => r.event)).toEqual(["waiting", "merged"]);
    expect(provenanceOf(result.ledgerFile)[1].data).toMatchObject({ repo: REPO, prNumber: PR, fixSha: world.fixHead });
    expect(read).toHaveBeenCalledTimes(2);
    expect(gh.writes).toEqual([]);
  });

  it("does not repeat a merge after a resume from saved state", async () => {
    const world = newWorld();
    const gh = openFix(world);
    merge(gh);
    const controller = new AbortController();
    const clock = new FakeClock();
    clock.sleep = async () => controller.abort("SIGINT");
    const stages = armedStages(world, gh);

    const stopped = await startNight(dir, world, { clock, stages, signal: controller.signal });
    const resumed = await startNight(dir, world, { stages, clock: new FakeClock(START + MINUTE) });

    expect(stopped.status).toBe("interrupted");
    expect(resumed.nightId).toBe(stopped.nightId);
    expect(events(resumed.ledgerFile, "cycle.unchanged").length).toBeGreaterThan(0);
    expect(provenanceOf(resumed.ledgerFile).map((r) => r.event)).toEqual(["merged"]);
  });
});
