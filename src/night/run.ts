// `brownout night`: cycles of scout -> canary -> diagnose -> migrate -> verify -> guard until the deadline.
// It decides what may run; the stages themselves are the existing workflows. Nothing is ever merged.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { TargetConfig } from "../config.js";
import { loadGuardRecord, recordProvenance } from "../guard/provenance.js";
import type { GuardRecord } from "../guard/run.js";
import { CheckpointStore } from "../store/checkpointStore.js";
import { safeText } from "../util/redact.js";
import { readJsonFile } from "../verifier/inputs.js";
import { nightCost } from "./cost.js";
import { NightJournal, NightRecord, nightLedgerPath } from "./journal.js";
import { LockOptions, acquireLock } from "./lock.js";
import { DEFAULT_RECHECK_HOURS, RECHECK_MARGIN_MS, previousJobs, recheckRefs, regressedJobs } from "./recheck.js";
import {
  CycleOutcome,
  NightClock,
  NightStages,
  NightState,
  RecheckContext,
  RecheckKind,
  RecheckResult,
  STAGES,
  Snapshot,
  StageContext,
  StageName,
  StageOutput,
  TargetState,
  TargetWork,
  systemClock
} from "./types.js";

export const STATE_KEY = "night:current";
const HEARTBEAT_MS = 4 * 60_000;
const MAX_WAIT_MS = 2 * 60 * 60_000;
/** How often a target gets back an attempt of a migration that failed before its agent started, per night. */
const MAX_NOT_STARTED = 3;

export interface NightSettings {
  from: string;
  to: string;
  manifestPath: string;
  hours: number;
  intervalMinutes: number;
  maxUsd: number;
  recheckHours: number;
}

export interface NightOptions extends NightSettings, LockOptions {
  targets: TargetConfig[];
  stages: NightStages;
  store: CheckpointStore;
  runsDir: string;
  /** Start another night even though the saved one has not reached its deadline. */
  forceNew?: boolean;
  clock?: NightClock;
  signal?: AbortSignal;
  /** Names what the paid stages are missing. Asked before a night with a budget starts or resumes. */
  preflight?: () => Promise<string[]>;
  /** Throws when gh is not signed in. Asked before every start or resume, whatever the budget. */
  checkSignedIn?: () => Promise<void>;
  /** Receives the few lines a night tells the person who started it. */
  say?: (line: string) => void;
}

export interface NightResult {
  status: "finished" | "interrupted";
  nightId: string;
  ledgerFile: string;
}

class Interrupted extends Error {}

/** The record of a Guard stage file, or undefined when it cannot be read as one. */
function guardRecord(file: string): GuardRecord | undefined {
  try {
    return loadGuardRecord(file);
  } catch {
    return undefined;
  }
}

/** Remembers an armed or already merged fix, so that it is still read after the target's work has moved on. */
function watchArmed(target: TargetState): void {
  const file = target.work?.done.guard?.file;
  const record = file ? guardRecord(file) : undefined;
  if (!file || !record) return;
  const watches = (target.watches ??= {});
  const known = watches[record.prNumber];
  const { fixSha } = record;
  if (!record.armed && !record.alreadyMerged) delete watches[record.prNumber];
  else watches[record.prNumber] = known?.fixSha === fixSha ? { ...known, file } : { file, fixSha };
}

const iso = (ms: number) => new Date(ms).toISOString();

/** The sorted top-level keys of a stage's result file, never its values. */
function payloadKeys(file: string | undefined): string[] {
  if (!file) return [];
  try {
    return Object.keys(readJsonFile(file)).sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
}

/** When a Guard of this fix was started and has no recorded end: the start time. */
function unendedGuardStart(records: NightRecord[], repo: string, fixSha: string | null): string | undefined {
  let startedAt: string | undefined;
  for (const { step, event, data, ts } of records) {
    if (step !== "night" || data.repo !== repo || data.stage !== "guard") continue;
    if (event === "stage.started" && data.fixSha === fixSha) startedAt = ts;
    else if (event === "stage.completed" || event === "stage.failed") startedAt = undefined;
  }
  return startedAt;
}

function displayPath(file: string): string {
  const relative = path.relative(process.cwd(), file);
  return relative.startsWith("..") || path.isAbsolute(relative) ? file : relative.split(path.sep).join("/");
}

function newState(options: NightOptions, now: number): NightState {
  const stamp = iso(now).replace(/[-:]/g, "").replace(/\.\d+/, "");
  return {
    id: `${stamp}-${crypto.randomBytes(2).toString("hex")}`,
    startedAt: iso(now),
    deadline: iso(now + options.hours * 3_600_000),
    from: options.from,
    to: options.to,
    manifestPath: options.manifestPath,
    intervalMinutes: options.intervalMinutes,
    maxUsd: options.maxUsd,
    recheckHours: options.recheckHours,
    cycle: 0,
    stage: "starting",
    finished: false,
    failedInRow: 0,
    targets: {}
  };
}

function sameSnapshot(a: Snapshot, b: Snapshot | undefined): boolean {
  return b !== undefined && a.baseSha === b.baseSha && a.manifestHash === b.manifestHash && a.fixHead === b.fixHead;
}

/** Keeps the finished stages that still belong to what the target looks like now. */
function workFor(target: TargetState, snapshot: Snapshot): TargetWork {
  const work = target.work;
  if (!work || work.baseSha !== snapshot.baseSha || work.manifestHash !== snapshot.manifestHash) {
    // A fix head belongs to the old work; it is read again after the new migration.
    return { ...snapshot, fixHead: null, done: {} };
  }
  if (work.fixHead !== snapshot.fixHead) {
    delete work.done.verify;
    delete work.done.guard;
    work.fixHead = snapshot.fixHead;
  }
  return work;
}

export function cycleWaitMs(intervalMinutes: number, failedInRow: number): number {
  const interval = intervalMinutes * 60_000;
  if (failedInRow < 3) return interval;
  return Math.min(interval * 2 ** (failedInRow - 2), Math.max(MAX_WAIT_MS, interval));
}

class Night {
  constructor(
    private readonly options: NightOptions,
    private readonly state: NightState,
    private readonly journal: NightJournal,
    private readonly clock: NightClock
  ) {}

  private checkInterrupted(): void {
    if (this.options.signal?.aborted) throw new Interrupted();
  }

  private save(): void {
    this.checkInterrupted();
    this.options.store.save(STATE_KEY, this.state);
  }

  private heartbeat(session: string): void {
    this.journal.append("heartbeat", { session, cycle: this.state.cycle, stage: this.state.stage });
  }

  private pastDeadline(): boolean {
    return this.clock.now() >= Date.parse(this.state.deadline);
  }

  async run(): Promise<void> {
    const session = crypto.randomBytes(4).toString("hex");
    this.save();
    this.heartbeat(session);
    const stopHeartbeat = this.clock.every(HEARTBEAT_MS, () => this.heartbeat(session));
    try {
      await this.loop();
      this.heartbeat(session);
      this.journal.append("night.finished", { cycles: this.state.cycle });
      this.state.finished = true;
      this.save();
    } finally {
      stopHeartbeat();
    }
  }

  private async loop(): Promise<void> {
    while (!this.pastDeadline()) {
      await this.cycle();
      const left = Date.parse(this.state.deadline) - this.clock.now();
      if (left <= 0) return;
      this.state.stage = "waiting";
      this.save();
      await this.clock.sleep(Math.min(cycleWaitMs(this.state.intervalMinutes, this.state.failedInRow), left));
      this.checkInterrupted();
    }
  }

  private async cycle(): Promise<void> {
    if (!this.state.openCycle) {
      this.state.cycle++;
      this.state.openCycle = {};
      this.save();
      this.journal.append("cycle.started", { cycle: this.state.cycle });
    }
    const outcomes = this.state.openCycle;
    for (const target of this.options.targets) {
      if (outcomes[target.repo]) continue;
      if (this.pastDeadline()) {
        this.skip(target.repo, "scout", "The deadline was reached.");
        continue;
      }
      outcomes[target.repo] = await this.target(target);
      this.save();
    }
    // After the stages, for every target, so that an unchanged or skipped one is read too.
    for (const { repo } of this.options.targets) await this.pollProvenance(this.state.targets[repo]);
    await this.recheckAll();
    this.closeCycle(Object.values(outcomes));
  }

  /** Records what GitHub did with each armed fix, once per cycle, until it is merged or closed. */
  private async pollProvenance(target: TargetState | undefined): Promise<void> {
    if (!target) return;
    watchArmed(target);
    for (const watch of Object.values(target.watches ?? {})) {
      if (watch.final || watch.cycle === this.state.cycle) continue;
      const record = guardRecord(watch.file);
      if (!record) continue;
      const provenance = await this.options.stages.readProvenance(record);
      this.checkInterrupted();
      this.journal.within(() => recordProvenance(record, provenance, this.options.runsDir));
      watch.cycle = this.state.cycle;
      if (provenance.outcome === "merged" || provenance.outcome === "closed") watch.final = provenance.outcome;
      if (provenance.outcome === "merged") watch.base = provenance.base;
      this.save();
    }
  }

  /** Re-checks merged fixes and healthy controls. It never changes the cycle's outcome. */
  private async recheckAll(): Promise<void> {
    for (const target of this.options.targets) {
      const saved = this.state.targets[target.repo];
      if (!saved) continue;
      for (const [ref, kind] of recheckRefs(saved, target.baseRef)) await this.recheck(target, saved, ref, kind);
    }
  }

  private recheckSlot(): number {
    const hours = this.state.recheckHours ?? DEFAULT_RECHECK_HOURS;
    return Math.floor((this.clock.now() - Date.parse(this.state.startedAt)) / (hours * 3_600_000));
  }

  /** Once per ref and slot. The slot is saved at the end, so a killed re-check is picked up under the same run key. */
  private async recheck(target: TargetConfig, saved: TargetState, ref: string, kind: RecheckKind): Promise<void> {
    const { repo } = target;
    const slot = this.recheckSlot();
    const checked = (saved.rechecked ??= {});
    if ((checked[ref] ?? -1) >= slot) return;
    this.checkInterrupted();
    if (Date.parse(this.state.deadline) - this.clock.now() < RECHECK_MARGIN_MS) {
      const reason = "Less than 30 minutes are left before the deadline.";
      this.journal.append("recheck.skipped", { repo, ref, slot, reason });
      return;
    }
    this.state.stage = `recheck ${repo}`;
    this.save();
    try {
      const sha = await this.journal.within(() => this.options.stages.baseSha(repo, ref));
      const context = this.recheckContext(target, sha, slot);
      const result = await this.journal.within(() => this.options.stages.recheck(context, ref));
      this.checkInterrupted();
      this.recordRecheck(repo, kind, slot, result);
    } catch (err: unknown) {
      if (err instanceof Interrupted) throw err;
      this.checkInterrupted();
      const reason = safeText(err instanceof Error ? err.message : err);
      this.journal.append("recheck.failed", { repo, ref, slot, reason });
    }
    checked[ref] = slot;
    this.save();
  }

  private recordRecheck(repo: string, kind: RecheckKind, slot: number, result: RecheckResult): void {
    const { ref, sha, jobs } = result;
    const before = previousJobs(this.journal.read().records, repo, ref);
    const file = displayPath(result.file);
    this.journal.append("cycle.recheck", { repo, ref, sha, slot, kind, jobs, file });
    for (const change of regressedJobs(before, jobs)) {
      this.journal.append("recheck.regressed", { repo, ref, sha, ...change });
    }
  }

  private closeCycle(outcomes: CycleOutcome[]): void {
    let outcome: CycleOutcome = "unchanged";
    if (outcomes.includes("failed")) outcome = "failed";
    else if (outcomes.includes("work")) outcome = "work";
    this.state.failedInRow = outcome === "failed" ? this.state.failedInRow + 1 : 0;
    this.journal.append("cycle.finished", { cycle: this.state.cycle, outcome });
    this.options.say?.(`Cycle ${this.state.cycle}: ${outcome}`);
    this.state.openCycle = undefined;
    this.save();
  }

  private manifestHash(): string {
    return crypto.createHash("sha256").update(fs.readFileSync(this.state.manifestPath)).digest("hex");
  }

  private async probe(target: TargetConfig, saved: TargetState): Promise<Snapshot> {
    const { stages } = this.options;
    const baseSha = await stages.baseSha(target.repo, target.baseRef);
    const migration = saved.work?.done.migrate;
    const fixHead = migration?.usable && migration.file ? await stages.fixHead(target.repo, migration.file) : null;
    return { baseSha, manifestHash: this.manifestHash(), fixHead };
  }

  private fail(repo: string, stage: string, err: unknown): "failed" {
    this.checkInterrupted();
    const reason = safeText(err instanceof Error ? err.message : err);
    this.journal.append("stage.failed", { repo, stage, cycle: this.state.cycle, reason });
    this.options.say?.(`Failed: ${repo} ${stage}: ${reason.replace(/\s+/g, " ").slice(0, 200)}`);
    return "failed";
  }

  private async target(target: TargetConfig): Promise<CycleOutcome> {
    const { repo } = target;
    const saved = (this.state.targets[repo] ??= { attempts: [] });
    let snapshot: Snapshot;
    try {
      snapshot = await this.journal.within(() => this.probe(target, saved));
    } catch (err: unknown) {
      return this.fail(repo, "probe", err);
    }
    this.checkInterrupted();
    if (sameSnapshot(snapshot, saved.last)) {
      this.journal.append("cycle.unchanged", { repo, cycle: this.state.cycle, ...snapshot });
      return "unchanged";
    }
    // Before the old work, and its Guard record, can be dropped.
    watchArmed(saved);
    saved.work = workFor(saved, snapshot);
    this.save();
    return this.chain(target, saved, saved.work);
  }

  private context(target: TargetConfig, work: TargetWork): StageContext {
    const files = Object.fromEntries(STAGES.map((stage) => [stage, work.done[stage]?.file]));
    const allowModelCall = () => this.withinBudget(target.repo, "model call");
    return { ...this.targetContext(target, work.baseSha), files, allowModelCall };
  }

  /** A re-check has no earlier results to read and never calls a model. */
  private recheckContext(target: TargetConfig, sha: string, slot: number): RecheckContext {
    return { ...this.targetContext(target, sha), files: {}, allowModelCall: () => false, slot };
  }

  private targetContext(target: TargetConfig, baseSha: string) {
    const { id, cycle, from, to, manifestPath } = this.state;
    return {
      nightId: id,
      cycle,
      repo: target.repo,
      baseRef: target.baseRef,
      baseSha,
      from,
      to,
      manifestPath,
      runsDir: this.options.runsDir,
      evidenceDir: path.join(path.dirname(this.journal.file), `night-${id}`)
    };
  }

  private withinBudget(repo: string, skipped: string): boolean {
    const { countedUsd, recordedUsd } = nightCost(this.journal.read().records);
    if (countedUsd < this.state.maxUsd) return true;
    this.journal.append("budget.reached", { repo, skipped, recordedUsd, countedUsd, maxUsd: this.state.maxUsd });
    return false;
  }

  private skip(repo: string, from: StageName, reason: string): void {
    const stages = STAGES.slice(STAGES.indexOf(from));
    this.journal.append("stages.skipped", { repo, cycle: this.state.cycle, stages, reason });
  }

  /** Why a migration must not run now, or undefined when it may. */
  private migrationBlocker(context: StageContext, saved: TargetState): string | undefined {
    // The agent has finished: only free steps are left, so neither an earlier attempt nor the budget counts.
    if (this.options.stages.canResumeMigration(context)) return undefined;
    const { repo, baseSha } = context;
    const inFlight = this.state.inFlight;
    if (inFlight?.stage === "migrate" && inFlight.repo === repo && inFlight.baseSha === baseSha) {
      if (this.agentStarted(repo, baseSha)) {
        const reason = "The process stopped while the agent was running. It is not run again, so it is not paid twice.";
        this.journal.append("migrate.not_repeated", { repo, baseSha, reason });
        this.state.inFlight = undefined;
        return reason;
      }
    } else if (saved.attempts.includes(baseSha)) {
      return "A migration was already attempted for this base SHA in this night.";
    }
    return this.withinBudget(repo, "migrate") ? undefined : "The night's budget was reached.";
  }

  /** True when this night's ledger has a `tirion.started` for the migration of this base SHA: its agent was paid for. */
  private agentStarted(repo: string, baseSha: string): boolean {
    const runId = `migrator:${repo}:${baseSha.slice(0, 7)}`;
    return this.journal.read().records.some((r) => r.step === "tirion.started" && r.runId === runId);
  }

  /** How many agents were started in this night, or undefined when the ledger cannot be read to the end. */
  private startedAgents(): number | undefined {
    try {
      const { records, invalidLines } = this.journal.read();
      if (invalidLines.length > 0) return undefined;
      return records.filter((r) => r.step === "tirion.started").length;
    } catch {
      return undefined;
    }
  }

  /**
   * A migration that failed before its agent started cost nothing, so its attempt is given back: a lost connection
   * during the clone must not block the migration for the night. At most 3 times per target; whenever an agent
   * started, or the ledger cannot be read, the attempt counts.
   */
  private giveBackAttempt(saved: TargetState, repo: string, baseSha: string, startedBefore: number | undefined, reason: string): void {
    const given = saved.notStarted ?? 0;
    if (startedBefore === undefined || given >= MAX_NOT_STARTED) return;
    let started: boolean;
    try {
      started = this.agentStarted(repo, baseSha) || this.startedAgents() !== startedBefore;
    } catch {
      return;
    }
    if (started) return;
    saved.attempts = saved.attempts.filter((sha) => sha !== baseSha);
    saved.notStarted = given + 1;
    this.journal.append("migrate.not_started", { repo, baseSha, reason, times: given + 1 });
  }

  private async chain(target: TargetConfig, saved: TargetState, work: TargetWork): Promise<CycleOutcome> {
    const { repo } = target;
    for (const stage of STAGES) {
      let output = work.done[stage];
      if (!output) {
        if (this.pastDeadline()) {
          this.skip(repo, stage, "The deadline was reached.");
          return "work";
        }
        const context = this.context(target, work);
        const blocker = stage === "migrate" ? this.migrationBlocker(context, saved) : undefined;
        if (blocker) {
          this.skip(repo, stage, blocker);
          break;
        }
        this.handOff(repo, work, stage);
        output = await this.stage(stage, context, saved, work.fixHead);
        if (!output) return "failed";
        work.done[stage] = output;
        this.state.inFlight = undefined;
        const migration = work.done.migrate?.file;
        if (stage === "verify" && migration) {
          // A remediation moves the head of the fix branch; the work stays valid for the new head.
          try {
            work.fixHead = await this.options.stages.fixHead(repo, migration);
          } catch (err: unknown) {
            return this.fail(repo, "probe", err);
          }
        }
        this.save();
        const next = STAGES[STAGES.indexOf(stage) + 1];
        if (!output.usable && next) this.skip(repo, next, `${stage} gave no usable result: ${output.detail}`);
      }
      if (!output.usable) break;
      if (stage === "migrate" && output.file && work.fixHead === null) {
        try {
          work.fixHead = await this.options.stages.fixHead(repo, output.file);
        } catch (err: unknown) {
          return this.fail(repo, "probe", err);
        }
      }
    }
    saved.last = { baseSha: work.baseSha, manifestHash: work.manifestHash, fixHead: work.fixHead };
    this.save();
    return "work";
  }

  /** A result made before this night started was reused, not made by it. */
  private isReused({ producedAt }: StageOutput): boolean {
    return Boolean(producedAt && producedAt < this.state.startedAt);
  }

  /** Records what the stage before `to` hands it, once per result and commit. */
  private handOff(repo: string, work: TargetWork, to: StageName): void {
    const from = STAGES[STAGES.indexOf(to) - 1];
    const output = from && work.done[from];
    const sha = work.fixHead ?? work.baseSha;
    if (!output?.usable || output.handedOffSha === sha) return;
    const { runKey = null, workflowRunId = null, checkpointId = null } = output.omega ?? {};
    this.journal.append("omega.handoff", {
      from,
      to,
      nightId: this.state.id,
      cycle: this.state.cycle,
      runKey,
      workflowRunId,
      checkpointId,
      repo,
      sha,
      payloadKeys: payloadKeys(output.file),
      ...(this.isReused(output) ? { reused: true } : {})
    });
    // Saved with the state when the next stage starts, so a retry or a resume does not record it twice.
    output.handedOffSha = sha;
  }

  /** A Guard that was killed left `brownout/guard` pending; this records that it is run again to its end. */
  private noteResumedGuard(repo: string, fixSha: string | null): void {
    const startedAt = unendedGuardStart(this.journal.read().records, repo, fixSha);
    if (startedAt) this.journal.append("guard.resumed", { repo, fixSha, startedAt });
  }

  /** Runs one stage and records it. Returns undefined when it failed. */
  private async stage(
    stage: StageName,
    context: StageContext,
    saved: TargetState,
    fixHead: string | null
  ): Promise<StageOutput | undefined> {
    const { repo, baseSha, cycle } = context;
    this.state.stage = `${stage} ${repo}`;
    this.state.inFlight = { repo, stage, baseSha };
    // Only an attempt that this call adds can be given back.
    const addsAttempt = stage === "migrate" && !saved.attempts.includes(baseSha);
    const startedBefore = addsAttempt ? this.startedAgents() : undefined;
    if (addsAttempt) saved.attempts.push(baseSha);
    this.save();
    const fixSha = stage === "guard" ? fixHead : undefined;
    if (stage === "guard") this.noteResumedGuard(repo, fixHead);
    this.journal.append("stage.started", { repo, stage, cycle, baseSha, fixSha });
    try {
      const result = await this.journal.within(() => this.options.stages.run[stage](context));
      this.checkInterrupted();
      const output: StageOutput = {
        ...result,
        detail: safeText(result.detail),
        file: result.file && displayPath(result.file)
      };
      const reused = this.isReused(output);
      // The ledger hides local folders, so the report opens the result file from the ledger's own folder instead.
      const resultFile = output.file && path.relative(path.dirname(this.journal.file), output.file).split(path.sep).join("/");
      this.journal.append("stage.completed", { repo, stage, cycle, baseSha, reused, ...output, resultFile });
      return output;
    } catch (err: unknown) {
      if (err instanceof Interrupted) throw err;
      this.fail(repo, stage, err);
      if (addsAttempt) this.giveBackAttempt(saved, repo, baseSha, startedBefore, safeText(err instanceof Error ? err.message : err));
      this.state.inFlight = undefined;
      this.save();
      return undefined;
    }
  }
}

/** The saved night, when it is unfinished and its deadline has not passed. */
function openNight(options: NightOptions, now: number): NightState | undefined {
  const saved = options.store.load<NightState>(STATE_KEY);
  const open = saved && !saved.finished && now < Date.parse(saved.deadline);
  return open && !options.forceNew ? saved : undefined;
}

function startJournal(options: NightOptions, clock: NightClock): { state: NightState; journal: NightJournal; resumed: boolean } {
  const saved = openNight(options, clock.now());
  const state = saved ?? newState(options, clock.now());
  const file = nightLedgerPath(options.runsDir, state.startedAt, state.id);
  const journal = new NightJournal(file, state.id, () => clock.now());

  if (saved) {
    journal.endPartialLine();
    const last = journal.read().records.at(-1);
    journal.append("night.resumed", { lastEventAt: last?.ts, cycle: state.cycle, stage: state.stage });
  } else {
    const { deadline, from, to, maxUsd, intervalMinutes } = state;
    const targets = options.targets.map((t) => t.repo);
    journal.append("night.started", { id: state.id, deadline, from, to, maxUsd, intervalMinutes, targets });
  }
  return { state, journal, resumed: Boolean(saved) };
}

/** Resolves when the signal aborts. */
function aborted(signal: AbortSignal | undefined): Promise<"interrupted"> {
  return new Promise((resolve) => {
    if (signal?.aborted) resolve("interrupted");
    signal?.addEventListener("abort", () => resolve("interrupted"), { once: true });
  });
}

/** Throws before anything is created when a night that may spend money cannot finish its paid stages. */
async function checkPrerequisites(options: NightOptions, now: number): Promise<void> {
  // A resumed night keeps the budget it was started with.
  const maxUsd = openNight(options, now)?.maxUsd ?? options.maxUsd;
  // Every stage reads GitHub, so this is asked with a budget of 0 too.
  await options.checkSignedIn?.();
  if (!options.preflight || maxUsd <= 0) return;
  const missing = await options.preflight();
  if (missing.length > 0) {
    throw new Error(`Missing for the paid stages: ${missing.join(", ")}. Nothing was started.`);
  }
}

export async function runNight(options: NightOptions): Promise<NightResult> {
  const clock = options.clock ?? systemClock;
  await checkPrerequisites(options, clock.now());
  const release = acquireLock(path.join(options.store.getDir(), "night.lock"), options);
  try {
    const { state, journal, resumed } = startJournal(options, clock);
    options.say?.(
      `Night ${state.id} ${resumed ? "resumed" : "started"}: ends ${state.deadline}, targets: ${options.targets.length}, ` +
        `budget $${state.maxUsd.toFixed(2)}, ledger ${displayPath(journal.file)}`
    );
    const night = new Night(options, state, journal, clock);
    const work = night.run().then(
      () => "finished" as const,
      (err: unknown) => {
        if (err instanceof Interrupted) return "interrupted" as const;
        throw err;
      }
    );
    const status = await Promise.race([work, aborted(options.signal)]);
    if (status === "interrupted") {
      // Nothing is marked as finished: the next start continues this night.
      journal.append("night.interrupted", { reason: safeText(options.signal?.reason ?? "signal") });
    }
    return { status, nightId: state.id, ledgerFile: journal.file };
  } finally {
    release();
  }
}
