// A fake clock and scripted night stages. What the stages "pay for" and "open" is kept in effects.log.
import fs from "node:fs";
import path from "node:path";
import { runNight, type NightOptions } from "../../src/night/run.js";
import type { Provenance } from "../../src/guard/provenance.js";
import type { NightClock, NightStages, RecheckContext, StageContext, StageName, StageOutput } from "../../src/night/types.js";
import { CheckpointStore } from "../../src/store/checkpointStore.js";
import { Ledger } from "../../src/store/ledger.js";
import { REPO } from "./verifierScenario.js";

export const START = Date.parse("2026-12-20T23:30:00Z");
export const MINUTE = 60_000;
export const HEALTHY = "o/healthy";
export const READY = "ready/ubuntu-26.04";

export class FakeClock implements NightClock {
  private timers = new Set<{ next: number; ms: number; tick: () => void }>();

  constructor(private time = START) {}

  now(): number {
    return this.time;
  }

  every(ms: number, tick: () => void): () => void {
    const timer = { next: this.time + ms, ms, tick };
    this.timers.add(timer);
    return () => void this.timers.delete(timer);
  }

  async sleep(ms: number): Promise<void> {
    const end = this.time + ms;
    for (;;) {
      const due = [...this.timers].filter((t) => t.next <= end).sort((a, b) => a.next - b.next)[0];
      if (!due) break;
      this.time = due.next;
      due.next += due.ms;
      due.tick();
    }
    this.time = end;
  }
}

export interface World {
  baseSha: string;
  fixHead: string;
  /** Reported cost of the agent run; 0 is what gets recorded when there is none. */
  costMicros: number;
  regressedJob: string;
  /** The saved migration can be finished without the agent; a resumed one does not run it again. */
  agentFinished?: boolean;
  /** Cost of the model call made by the diagnose stage, when it makes one. */
  modelCostUsd?: number;
  /** The next migrate calls that fail before their agent starts, as a failed clone does. */
  failsToStart?: number;
  /** Stages that throw. */
  failing: Partial<Record<StageName | "recheck", string>>;
  /** Called while a stage runs, after its effects; `agent` while the agent run has started and not finished. */
  during?: (stage: StageName | "agent" | "recheck") => Promise<void>;
  /** Repos whose canary does not find a regression: every job passes, fails on both images, or it throws. */
  canaries?: Record<string, "pass" | "both-fail" | "error">;
  /** When set, the Guard arms its fix and GitHub says whether that was merged into `ready/`. */
  merged?: boolean;
  /** Conclusion of a re-checked job on the new image; `success` when not set. */
  recheckTo?: string;
}

export const newWorld = (): World => ({
  baseSha: "a".repeat(40),
  fixHead: "b".repeat(40),
  costMicros: 120_000,
  regressedJob: "axe",
  failing: {}
});

export function effects(dir: string): string[] {
  const file = path.join(dir, "effects.log");
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
}

const note = (dir: string, effect: string) => fs.appendFileSync(path.join(dir, "effects.log"), `${effect}\n`, "utf8");

function results(world: World, context: StageContext): Record<StageName, unknown> {
  const run = "https://github.com/o/r/actions/runs/1";
  const job = { workflowName: "CI checks", name: world.regressedJob };
  return {
    scout: { jobs: [{ job: world.regressedJob, label: "ubuntu-latest" }] },
    canary: { from: context.from, to: context.to, jobs: [{ ...job, verdict: "environment-regression", control: { url: run }, canary: { url: run } }] },
    diagnose: {
      diagnoses: [
        { workflow: "CI checks", job: world.regressedJob, component: "playwright", kind: "os-support", method: "signature", confidence: 1, evidence: ["ERROR: unsupported"] }
      ]
    },
    migrate: { prUrl: "https://github.com/o/r/pull/7", prNumber: 7, outcome: "done" },
    verify: {
      fixSha: world.fixHead,
      from: context.from,
      to: context.to,
      jobs: { old: [{ ...job, conclusion: "success", url: run }], new: [{ ...job, conclusion: "success", url: run }] },
      gate: { status: "OK", analysedSha: world.fixHead }
    },
    guard: { verdict: "pass", checks: [{ id: "jobs", status: "pass", detail: "all passed" }] }
  };
}

async function runAgent(world: World, context: StageContext, dir: string): Promise<void> {
  const ledger = new Ledger({ runId: `migrator:${context.repo}:${context.baseSha.slice(0, 7)}`, runsDir: context.runsDir });
  ledger.append("tirion.started", "started", { attempt: 1 });
  note(dir, "paid migration");
  await world.during?.("agent");
  ledger.append("tirion.finished", "completed", { attempt: 1, exitCode: 0, costMicros: world.costMicros });
  note(dir, "opened pull request");
}

function callModel(world: World, context: StageContext, dir: string): void {
  if (world.modelCostUsd === undefined || !context.allowModelCall()) return;
  const ledger = new Ledger({ runId: `diagnoser:${context.baseSha}`, runsDir: context.runsDir });
  ledger.append("llm.call", "started", { attempt: 1 });
  note(dir, "paid model call");
  ledger.append("llm.call", "finished", { attempt: 1, costUsd: world.modelCostUsd });
}

/** The result file of a stage, with what differs for the repos and fixes a world sets apart. */
function resultOf(world: World, context: StageContext, name: StageName): unknown {
  const data = results(world, context)[name] as Record<string, any>;
  const verdict = world.canaries?.[context.repo];
  if (name === "canary" && verdict) return { ...data, jobs: data.jobs.map((job: object) => ({ ...job, verdict })) };
  if (name !== "guard" || world.merged === undefined) return data;
  const { repo, baseSha } = context;
  return { ...data, repo, prNumber: 7, baseSha, fixSha: world.fixHead, armed: true };
}

function provenanceOf(world: World): Provenance {
  if (world.merged === undefined) return { outcome: "unknown", reason: "no GitHub in this scenario" };
  if (!world.merged) return { outcome: "waiting", autoMerge: true };
  return {
    outcome: "merged",
    base: READY,
    headAtMerge: world.fixHead,
    headMatches: true,
    checksAtMerge: [],
    statusesAtMerge: [],
    sonarPinned: true,
    guardGreen: true,
    forkMainUnchanged: true,
    mergeIntoReady: true
  };
}

export const recheckKey = (repo: string, ref: string, sha: string, slot: number) =>
  `recheck:v1:${repo}:${ref}:${sha.slice(0, 7)}:${slot}`;

/** Like the real stage, runs are started once per run key: a second call for it only picks them up. */
function scriptedRecheck(world: World, dir: string) {
  return async (context: RecheckContext, ref: string) => {
    const runKey = recheckKey(context.repo, ref, context.baseSha, context.slot);
    if (!effects(dir).includes(`recheck start ${runKey}`)) note(dir, `recheck start ${runKey}`);
    note(dir, "recheck");
    await world.during?.("recheck");
    if (world.failing.recheck) throw new Error(world.failing.recheck);
    const jobs = [{ name: `CI checks / ${world.regressedJob}`, fromResult: "success", toResult: world.recheckTo ?? "success" }];
    return { ref, sha: context.baseSha, jobs, file: path.join(context.evidenceDir, "recheck.json") };
  };
}

export function scriptedStages(world: World, dir: string): NightStages {
  const stage = (name: StageName) => async (context: StageContext): Promise<StageOutput> => {
    note(dir, name);
    if (name === "migrate" && world.failsToStart) {
      world.failsToStart--;
      throw new Error("git clone failed: error connecting to github.com");
    }
    if (name === "migrate" && !world.agentFinished) await runAgent(world, context, dir);
    if (name === "diagnose") callModel(world, context, dir);
    await world.during?.(name);
    const verdict = name === "canary" ? world.canaries?.[context.repo] : undefined;
    const failure = verdict === "error" ? "the canary could not run" : world.failing[name];
    if (failure) throw new Error(failure);
    fs.mkdirSync(context.evidenceDir, { recursive: true });
    const prefix = world.canaries?.[context.repo] ? `${context.repo.replace("/", "-")}-` : "";
    const file = path.join(context.evidenceDir, `${prefix}${name}-${context.baseSha.slice(0, 7)}.json`);
    fs.writeFileSync(file, JSON.stringify(resultOf(world, context, name)), "utf8");
    // A canary without a regression gives the diagnoser nothing to work with.
    return { usable: !verdict, detail: `${name} done`, file };
  };
  return {
    run: {
      scout: stage("scout"),
      canary: stage("canary"),
      diagnose: stage("diagnose"),
      migrate: stage("migrate"),
      verify: stage("verify"),
      guard: stage("guard")
    },
    baseSha: async () => world.baseSha,
    fixHead: async () => world.fixHead,
    canResumeMigration: () => world.agentFinished === true,
    // The scripted Guard result arms nothing unless `merged` is set; a test that needs more brings its own read.
    readProvenance: async () => provenanceOf(world),
    recheck: scriptedRecheck(world, dir)
  };
}

export function nightOptions(dir: string, world: World, overrides: Partial<NightOptions> = {}): NightOptions {
  return {
    targets: [{ repo: REPO, baseRef: "main" }],
    stages: scriptedStages(world, dir),
    store: new CheckpointStore({ stateDir: path.join(dir, "state") }),
    runsDir: path.join(dir, "runs"),
    from: "ubuntu-24.04",
    to: "ubuntu-26.04",
    manifestPath: "data/image-shifts/ubuntu-24.04_to_ubuntu-26.04.json",
    hours: 2,
    intervalMinutes: 30,
    maxUsd: 1,
    recheckHours: 3,
    clock: new FakeClock(),
    ...overrides
  };
}

/** A target whose fix gets merged, and a healthy one. */
export const recheckWorld = (): World => ({ ...newWorld(), merged: true, canaries: { [HEALTHY]: "pass" } });
export const RECHECK_TARGETS = [
  { repo: REPO, baseRef: "main" },
  { repo: HEALTHY, baseRef: "main" }
];

export const startNight = (dir: string, world: World, overrides: Partial<NightOptions> = {}) =>
  runNight(nightOptions(dir, world, overrides));
