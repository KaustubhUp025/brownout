// The replay's parent process: the local world, the night's child process, the SIGKILL, and the result.
// Its counts of pull requests and paid model calls come from the world's server, never from Brownout's ledger.
import { type ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readLedgerFile } from "../night/journal.js";
import { STAGES } from "../night/types.js";
import { SETTINGS_FILE, createRemote, git, gitEnv } from "./remote.js";
import { type World, startWorld } from "./world.js";

export const KILL_POINTS = ["scout", "canary", "diagnose", "agent", "migrate", "verify", "guard"] as const;
export type KillPoint = (typeof KILL_POINTS)[number];
export const DEFAULT_KILL_POINT: KillPoint = "migrate";
export const REPLAY_BANNER = "REPLAY: recorded data on local servers, not a live run";

const DEFAULT_RECORDING = "keep-a-changelog";
const CHILD_LIMIT_MS = 60_000;
const ENV_KEYS = ["PATH", "SystemRoot", "TEMP", "TMP", "TMPDIR", "HOME", "USERPROFILE"];

export interface ReplayOptions {
  /** Where the child is killed; `none` runs it once. */
  killAt?: KillPoint | "none";
  recording?: string;
}

export interface ReplayResult {
  kind: "replay";
  recording: string;
  killedAt: string;
  folder: string;
  exitSignal: string;
  childExits: Array<{ code: number | null; signal: string | null; killedByParent: boolean }>;
  ledgerLinesBeforeKill: number;
  ledgerLinesAtEnd: number;
  ledgerPrefixIntact: boolean;
  stagesCompletedBeforeKill: string[];
  stagesNotRunAgain: string[];
  stagesRunAgain: string[];
  paidModelCalls: number;
  fixPullRequests: number;
  duplicatePullRequests: number;
  doubleSpendUsd: number;
  guardVerdict: string;
  nightOutcome: string;
  readyGotFix: boolean;
  mainUnchanged: boolean;
  unknownEndpoints: string[];
  failures: string[];
  passed: boolean;
}

export function parseKillPoint(value: string | undefined): KillPoint | "none" {
  if (value === undefined || value === "") return DEFAULT_KILL_POINT;
  if (value === "none" || (KILL_POINTS as readonly string[]).includes(value)) return value as KillPoint | "none";
  throw new Error(`Unknown --kill-at value "${value}". Valid: ${[...KILL_POINTS, "none"].join(", ")}.`);
}

interface Exit {
  code: number | null;
  signal: string | null;
  killedByParent: boolean;
}

interface Child {
  proc: ChildProcess;
  exited: Promise<Exit>;
  kill(): void;
  stop(): void;
}

const dataRoot = () => fileURLToPath(new URL("../../data", import.meta.url));

function childEnv(bare: string, repo: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ENV_KEYS) if (process.env[key] !== undefined) env[key] = process.env[key];
  return { ...env, ...gitEnv(bare, repo) };
}

/** Starts the built `child.js`; its output goes to a file in the replay folder. */
function startChild(dir: string, index: number, fresh: boolean, env: NodeJS.ProcessEnv): Child {
  const childJs = fileURLToPath(new URL("./child.js", import.meta.url));
  const log = fs.openSync(path.join(dir, `child-${index}.log`), "w");
  const proc = spawn(process.execPath, [childJs, ...(fresh ? ["--new"] : [])], {
    cwd: dir,
    env,
    stdio: ["ignore", log, log],
    windowsHide: true
  });
  fs.closeSync(log);
  let killedByParent = false;
  let timedOut = false;
  const exited = new Promise<Exit>((resolve) => {
    proc.once("error", () => resolve({ code: 1, signal: null, killedByParent }));
    proc.once("exit", (code, signal) => resolve({ code: timedOut ? null : code, signal, killedByParent }));
  });
  const kill = () => {
    killedByParent = true;
    proc.kill("SIGKILL");
  };
  const timer = setTimeout(() => {
    timedOut = true;
    kill();
  }, CHILD_LIMIT_MS);
  void exited.then(() => clearTimeout(timer));
  return { proc, exited, kill, stop: () => (proc.exitCode === null && proc.signalCode === null ? proc.kill("SIGKILL") : undefined) };
}

function ledgerFile(dir: string): string | undefined {
  const runs = path.join(dir, "runs");
  if (!fs.existsSync(runs)) return undefined;
  for (const date of fs.readdirSync(runs).sort((a, b) => a.localeCompare(b))) {
    const found = fs
      .readdirSync(path.join(runs, date))
      .filter((f) => f.startsWith("night-") && f.endsWith(".jsonl"))
      .sort((a, b) => a.localeCompare(b))[0];
    if (found) return path.join(runs, date, found);
  }
  return undefined;
}

const lineCount = (text: string) => text.split("\n").filter((l) => l.trim() !== "").length;

function stageStarted(dir: string, stage: string): boolean {
  const file = ledgerFile(dir);
  if (!file) return false;
  return readLedgerFile(file).records.some((r) => r.step === "night" && r.event === "stage.started" && r.data.stage === stage);
}

function stageCompletedDetail(text: string, stage: string): string | undefined {
  const lines = text.split("\n").filter((l) => l.trim() !== "");
  for (const line of lines.reverse()) {
    try {
      const r = JSON.parse(line) as { step?: string; event?: string; data?: { stage?: string; detail?: string } };
      if (r.step === "night" && r.event === "stage.completed" && r.data?.stage === stage) return r.data.detail;
    } catch {
      // A cut-off line.
    }
  }
  return undefined;
}

/** Whether any ledger line is the given event. A cut-off or foreign line is not. */
function hasEvent(text: string, event: string): boolean {
  return text.split("\n").some((line) => {
    try {
      return (JSON.parse(line) as { event?: string } | null)?.event === event;
    } catch {
      return false;
    }
  });
}

interface Stamp {
  stage: string;
  cycle: unknown;
}

function stamps(text: string, event: string): Stamp[] {
  return text
    .split("\n")
    .flatMap((line) => {
      try {
        const r = JSON.parse(line) as { step?: string; event?: string; data?: { stage?: string; cycle?: unknown } };
        return r.step === "night" && r.event === event && r.data?.stage ? [{ stage: r.data.stage, cycle: r.data.cycle }] : [];
      } catch {
        return [];
      }
    });
}

/** What the replay found out; `judge` turns it into the list of failures. */
export interface JudgeFacts {
  killAt: KillPoint | "none";
  /** The child was killed. */
  killed: boolean;
  /** The first child was ended by the parent's SIGKILL. */
  firstChildSigkilled: boolean;
  childExits: Exit[];
  fixPullRequests: number;
  modelCalls: number;
  costUsd: number;
  mainMoved: boolean;
  ledgerWritten: boolean;
  prefixIntact: boolean;
  stagesRunAgain: string[];
  unknownEndpoints: string[];
  /** The detail of the last completed Guard stage. */
  guardDetail: string | undefined;
  stagesCompleted: string[];
  readyGotFix: boolean;
  migrateNotRepeated: boolean;
  recheckRegressed: boolean;
  stageFailed: boolean;
}

const duplicatesOf = (fixPullRequests: number) => Math.max(0, fixPullRequests - 1);
const doubleSpendOf = (modelCalls: number, costUsd: number) => Math.max(0, modelCalls - 1) * costUsd;

function judgeKill(f: JudgeFacts): string[] {
  const out: string[] = [];
  if (f.killAt !== "none") {
    if (!f.killed) out.push(`the kill point "${f.killAt}" was never reached, so nothing was killed`);
    else if (!f.firstChildSigkilled) out.push("the killed child was not ended by SIGKILL");
  }
  f.childExits.forEach((exit, i) => {
    const wasKilled = i === 0 && f.killAt !== "none" && f.killed;
    if (!wasKilled && exit.code !== 0) out.push(`child ${i + 1} exited with code ${exit.code}${exit.signal ? ` (${exit.signal})` : ""}`);
  });
  return out;
}

function judgeCounts(f: JudgeFacts): string[] {
  const out: string[] = [];
  const expectedPulls = f.killAt === "agent" ? 0 : 1;
  const duplicates = duplicatesOf(f.fixPullRequests);
  const doubleSpend = doubleSpendOf(f.modelCalls, f.costUsd);
  if (f.fixPullRequests !== expectedPulls) out.push(`${f.fixPullRequests} fix pull requests were created, expected exactly ${expectedPulls}`);
  if (f.modelCalls !== 1) out.push(`${f.modelCalls} paid model calls were counted, expected exactly 1`);
  if (duplicates > 0) out.push(`${duplicates} duplicate pull requests`);
  if (doubleSpend > 0) out.push(`double spend of $${doubleSpend.toFixed(6)}`);
  return out;
}

function judgeLedger(f: JudgeFacts): string[] {
  const out: string[] = [];
  if (f.mainMoved) out.push("main moved");
  if (!f.prefixIntact) out.push("the ledger from before the kill is not a prefix of the final ledger");
  if (f.stagesRunAgain.length > 0) out.push(`stages completed before the kill ran again: ${f.stagesRunAgain.join(", ")}`);
  if (f.unknownEndpoints.length > 0) out.push(`unknown endpoints: ${f.unknownEndpoints.join(", ")}`);
  if (!f.ledgerWritten) out.push("no night ledger was written");
  return out;
}

/** A replay passes only when the work was finished, or, for `agent`, when the paid run was left alone. */
function judgeWork(f: JudgeFacts): string[] {
  const out: string[] = [];
  if (f.killAt === "agent") {
    if (!f.migrateNotRepeated) out.push("the ledger has no migrate.not_repeated record");
    if (f.readyGotFix) out.push("ready/ got the fix although the paid run was not repeated");
    return out;
  }
  if (!/^Merge Guard: pass\b/.test(f.guardDetail ?? "")) {
    out.push(`the Guard stage did not complete with a pass (${f.guardDetail ?? "it did not complete"})`);
  }
  if (!f.readyGotFix) out.push("ready/ did not get the fix");
  const missing = STAGES.filter((stage) => !f.stagesCompleted.includes(stage));
  if (missing.length > 0) out.push(`stages that never completed: ${missing.join(", ")}`);
  if (f.recheckRegressed) out.push("the ledger has a recheck.regressed record");
  if (f.stageFailed) out.push("the ledger has a stage.failed record");
  return out;
}

/** The failures of a replay; an empty list is a pass. */
export function judge(f: JudgeFacts): string[] {
  return [...judgeKill(f), ...judgeCounts(f), ...judgeLedger(f), ...judgeWork(f)];
}

/** The kill, driven by the world's requests. The returned promise stays open until the child is dead. */
function killTrigger(
  point: KillPoint | "none",
  dir: string,
  repo: string,
  getWorld: () => World | undefined,
  getChild: () => Child | undefined,
  state: { killed: boolean; before?: string }
) {
  return async (req: { method: string; path: string; phase: "before" | "effect-done" }): Promise<void> => {
    const child = getChild();
    if (point === "none" || state.killed || !child) return;
    const world = getWorld();
    let hit = false;
    if (point === "agent") hit = req.phase === "effect-done" && req.method === "POST" && req.path === "/model";
    else if (point === "migrate") {
      hit = req.phase === "effect-done" && req.method === "POST" && req.path === `/repos/${repo}/pulls` && (world?.counts.fixPullRequests ?? 0) >= 1;
    } else hit = req.phase === "before" && stageStarted(dir, point);
    if (!hit) return;
    state.killed = true;
    child.kill();
    await child.exited;
    const file = ledgerFile(dir);
    state.before = file ? fs.readFileSync(file, "utf8") : "";
  };
}

export async function runReplay(options: ReplayOptions = {}): Promise<ReplayResult> {
  const killAt = options.killAt ?? DEFAULT_KILL_POINT;
  const name = options.recording ?? DEFAULT_RECORDING;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "brownout-replay-"));
  fs.cpSync(dataRoot(), path.join(dir, "data"), { recursive: true });
  const dataDir = path.join(dir, "data", "replay", name);
  const remote = createRemote(dir, dataDir);
  fs.writeFileSync(path.join(dir, "brownout.config.json"), JSON.stringify({ targets: [{ repo: remote.repo, baseRef: "main" }] }, null, 2));

  let world: World | undefined;
  let current: Child | undefined;
  const children: Child[] = [];
  const state: { killed: boolean; before?: string } = { killed: false };
  const exits: Exit[] = [];
  try {
    world = await startWorld({
      bare: remote.bare,
      recording: remote.recording,
      onRequest: killTrigger(killAt, dir, remote.repo, () => world, () => current, state)
    });
    fs.writeFileSync(path.join(dir, SETTINGS_FILE), JSON.stringify({ url: world.url, dataDir }, null, 2));
    const env = childEnv(remote.bare, remote.repo);

    current = startChild(dir, 1, true, env);
    children.push(current);
    exits.push(await current.exited);

    if (killAt !== "none" && state.killed) {
      current = startChild(dir, 2, false, env);
      children.push(current);
      exits.push(await current.exited);
    }

    return finish();
  } finally {
    for (const child of children) child.stop();
    await world?.close();
  }

  function finish(): ReplayResult {
    const file = ledgerFile(dir);
    const after = file ? fs.readFileSync(file, "utf8") : "";
    const before = state.before ?? after;
    const counts = world?.counts ?? { fixPullRequests: 0, modelCalls: 0, unknownEndpoints: [] };
    const costUsd = remote.recording.agent.costMicros / 1e6;

    const beforeStages = stamps(before, "stage.completed");
    const sinceKill = stamps(after.slice(before.length), "stage.started");
    const rerun = beforeStages.filter((s) => sinceKill.some((n) => n.stage === s.stage && n.cycle === s.cycle)).map((s) => s.stage);
    const notRerun = beforeStages.map((s) => s.stage).filter((s) => !rerun.includes(s));

    const mainSha = git(remote.bare, ["rev-parse", "refs/heads/main"]);
    const readySha = git(remote.bare, ["rev-parse", `refs/heads/${remote.readyBranch}`]);
    const guardDetail = stageCompletedDetail(after, "guard");
    const migrateDetail = stageCompletedDetail(after, "migrate");
    const duplicates = duplicatesOf(counts.fixPullRequests);
    const doubleSpend = doubleSpendOf(counts.modelCalls, costUsd);
    const prefixIntact = after.startsWith(before);
    const readyGotFix = readySha !== remote.readySha;
    const exit = exits[0];

    const failures = judge({
      killAt,
      killed: state.killed,
      firstChildSigkilled: Boolean(exit?.killedByParent) && (process.platform === "win32" || exit?.signal === "SIGKILL"),
      childExits: exits,
      fixPullRequests: counts.fixPullRequests,
      modelCalls: counts.modelCalls,
      costUsd,
      mainMoved: mainSha !== remote.baseSha,
      ledgerWritten: Boolean(file),
      prefixIntact,
      stagesRunAgain: rerun,
      unknownEndpoints: counts.unknownEndpoints,
      guardDetail,
      stagesCompleted: stamps(after, "stage.completed").map((s) => s.stage),
      readyGotFix,
      migrateNotRepeated: hasEvent(after, "migrate.not_repeated"),
      recheckRegressed: hasEvent(after, "recheck.regressed"),
      stageFailed: hasEvent(after, "stage.failed")
    });

    const result: ReplayResult = {
      kind: "replay",
      recording: name,
      killedAt: killAt,
      folder: dir,
      exitSignal: killAt === "none" ? "none" : exit?.signal ?? (exit?.killedByParent ? "SIGKILL (sent by the parent)" : "none"),
      childExits: exits,
      ledgerLinesBeforeKill: lineCount(before),
      ledgerLinesAtEnd: lineCount(after),
      ledgerPrefixIntact: prefixIntact,
      stagesCompletedBeforeKill: beforeStages.map((s) => s.stage),
      stagesNotRunAgain: notRerun,
      stagesRunAgain: rerun,
      paidModelCalls: counts.modelCalls,
      fixPullRequests: counts.fixPullRequests,
      duplicatePullRequests: duplicates,
      doubleSpendUsd: doubleSpend,
      guardVerdict: guardDetail ?? "none (the Guard did not run)",
      nightOutcome: migrateDetail ?? "none (the migrate stage did not complete)",
      readyGotFix,
      mainUnchanged: mainSha === remote.baseSha,
      unknownEndpoints: counts.unknownEndpoints,
      failures,
      passed: failures.length === 0
    };
    fs.writeFileSync(path.join(dir, "replay-result.json"), `${JSON.stringify(result, null, 2)}\n`);
    return result;
  }
}

export function renderResult(r: ReplayResult): string {
  const rows: Array<[string, string]> = [
    ["killed at", r.killedAt],
    ["exit signal", r.exitSignal],
    ["ledger lines before kill / at end", `${r.ledgerLinesBeforeKill} / ${r.ledgerLinesAtEnd}${r.ledgerPrefixIntact ? " (prefix intact)" : " (PREFIX BROKEN)"}`],
    ["stages done before kill, not run again", `${r.stagesNotRunAgain.join(", ") || "none"}${r.stagesRunAgain.length ? `; RUN AGAIN: ${r.stagesRunAgain.join(", ")}` : ""}`],
    ["paid model calls (server count)", String(r.paidModelCalls)],
    ["fix pull requests (server count)", String(r.fixPullRequests)],
    ["duplicate pull requests", String(r.duplicatePullRequests)],
    ["double spend", `$${r.doubleSpendUsd.toFixed(6)}`],
    ["migrate stage", r.nightOutcome],
    ["Guard verdict", r.guardVerdict],
    ["ready/ got the fix", r.readyGotFix ? "yes" : "no"],
    ["main unchanged", r.mainUnchanged ? "yes" : "NO"]
  ];
  if (r.killedAt === "agent") {
    rows.push(["note", "the paid run is not repeated; Brownout records migrate.not_repeated and leaves the fix to a human"]);
  }
  const width = Math.max(...rows.map(([k]) => k.length));
  const lines = [REPLAY_BANNER, "", ...rows.map(([k, v]) => `${k.padEnd(width)}  ${v}`), ""];
  lines.push(r.passed ? "RESULT: pass" : `RESULT: FAIL\n${r.failures.map((f) => `  - ${f}`).join("\n")}`);
  lines.push(`Folder (kept): ${r.folder}`, `Result file: ${path.join(r.folder, "replay-result.json")}`);
  return lines.join("\n");
}
