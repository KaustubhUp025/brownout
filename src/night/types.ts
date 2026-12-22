import type { Provenance } from "../guard/provenance.js";
import type { GuardRecord } from "../guard/run.js";

export const STAGES = ["scout", "canary", "diagnose", "migrate", "verify", "guard"] as const;
export type StageName = (typeof STAGES)[number];

export interface StageOutput {
  /** Whether the next stage has something to work with. */
  usable: boolean;
  detail: string;
  /** Result file of the stage. */
  file?: string;
  /** When the result was made; older than the night means it was reused. */
  producedAt?: string;
  needsHuman?: boolean;
  /** Where the stage's Omega workflow is; absent for the Guard, which is not one. */
  omega?: { runKey: string; workflowRunId: string | null; checkpointId: string | null };
  /** Set by the night: the commit this result was last handed to the next stage for. */
  handedOffSha?: string;
}

export interface StageContext {
  nightId: string;
  cycle: number;
  repo: string;
  baseRef: string;
  baseSha: string;
  from: string;
  to: string;
  manifestPath: string;
  runsDir: string;
  /** Directory for this night's copies of results. */
  evidenceDir: string;
  /** Result files of the earlier stages. */
  files: Partial<Record<StageName, string>>;
  /** Asked before every model call; records `budget.reached` when it says no. */
  allowModelCall: () => boolean;
}

export interface NightStages {
  run: Record<StageName, (context: StageContext) => Promise<StageOutput>>;
  baseSha(repo: string, baseRef: string): Promise<string>;
  /** Head commit of the fix pull request named in a migration result file. */
  fixHead(repo: string, migrationFile: string): Promise<string>;
  /** True when the saved migration can be finished without running the agent again. */
  canResumeMigration(context: StageContext): boolean;
  /** What GitHub did with an armed fix PR. Reads only. */
  readProvenance(record: GuardRecord): Promise<Provenance>;
}

export interface NightClock {
  now(): number;
  sleep(ms: number): Promise<void>;
  /** Calls `tick` every `ms` until the returned function is called. */
  every(ms: number, tick: () => void): () => void;
}

export const systemClock: NightClock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  every: (ms, tick) => {
    const timer = setInterval(tick, ms);
    return () => clearInterval(timer);
  }
};

export interface Snapshot {
  baseSha: string;
  manifestHash: string;
  fixHead: string | null;
}

export interface TargetWork {
  baseSha: string;
  manifestHash: string;
  fixHead: string | null;
  done: Partial<Record<StageName, StageOutput>>;
}

export interface TargetState {
  work?: TargetWork;
  /** What the last finished cycle saw. */
  last?: Snapshot;
  /** Base SHAs a migration was started for in this night. */
  attempts: string[];
  /** Armed fix PRs by number, read until GitHub has merged or closed them. */
  watches?: Record<string, ProvenanceWatch>;
}

export interface ProvenanceWatch {
  /** The Guard record file. */
  file: string;
  fixSha: string;
  /** The last cycle that read it. */
  cycle?: number;
  final?: "merged" | "closed";
}

export type CycleOutcome = "work" | "unchanged" | "failed";

export interface NightState {
  id: string;
  startedAt: string;
  deadline: string;
  from: string;
  to: string;
  manifestPath: string;
  intervalMinutes: number;
  maxUsd: number;
  cycle: number;
  stage: string;
  finished: boolean;
  failedInRow: number;
  openCycle?: Record<string, CycleOutcome>;
  inFlight?: { repo: string; stage: StageName; baseSha: string };
  targets: Record<string, TargetState>;
}
