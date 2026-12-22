// `kill-test.json` and `cost.json`, from ledger lines only.
import { paidRuns, nightCost } from "../night/cost.js";
import type { NightRecord } from "../night/journal.js";
import { DrillIndex } from "./drill.js";
import { LedgerFile, Line, Runs, lineSource, numberOrNull, sortBy, textOrNull, usdSum } from "./types.js";

const isNight = (l: Line, event: string) => l.step === "night" && l.event === event;

/** Fix PRs beyond the first for one repo and base SHA. */
function duplicatePrs(lines: Line[]): number {
  const bases = new Map<string, string>();
  const prs = new Map<string, Set<number>>();
  for (const l of lines) {
    const run = /^migrator:(.+):([0-9a-f]{7})$/.exec(l.runId);
    if (run) bases.set(l.runId, `${run[1]}@${run[2]}`);
    const key = bases.get(l.runId);
    if (key && l.step === "open_pr" && l.event === "completed") {
      prs.set(key, (prs.get(key) ?? new Set<number>()).add(Number(l.data.prNumber)));
    }
  }
  return [...prs.values()].reduce((sum, set) => sum + set.size - 1, 0);
}

/** What the second and later starts of one migration attempt cost, unknown costs counted as assumed. */
function doubleSpend(lines: Line[]): number {
  const seen = new Set<string>();
  const extra: number[] = [];
  for (const run of paidRuns(lines as NightRecord[])) {
    if (run.start.step !== "tirion.started") continue;
    const key = `${run.start.runId} ${run.start.data.attempt}`;
    if (seen.has(key)) extra.push(nightCost(run.end ? [run.start, run.end] : [run.start]).countedUsd);
    seen.add(key);
  }
  return usdSum(extra);
}

function skippedStages(before: Line[], after: Line[]): string[] {
  const stage = (l: Line) => `${l.data.repo} ${l.data.stage}`;
  const again = new Set(after.filter((l) => isNight(l, "stage.started")).map(stage));
  const done = before.filter((l) => isNight(l, "stage.completed")).map(stage);
  return [...new Set(done)].filter((s) => !again.has(s));
}

function killRecords({ lines }: LedgerFile, drills: DrillIndex) {
  const resumes = lines.flatMap((l, i) => (isNight(l, "night.resumed") ? [i] : []));
  return resumes.map((at, n) => {
    const resumed = lines[at];
    const before = lines.slice(0, at);
    const interrupted = before.slice(n ? resumes[n - 1] : 0).filter((l) => isNight(l, "night.interrupted")).at(-1);
    const end = resumes[n + 1] ?? lines.length;
    const marked = lines.some((l) => drills.kindOf(l) === "drill" && l.step === "night");
    return {
      kind: marked ? ("drill" as const) : ("real" as const),
      killedAt: interrupted?.ts ?? textOrNull(resumed.data.lastEventAt),
      resumedAt: resumed.ts,
      stage: textOrNull(String(resumed.data.stage ?? "").split(" ")[0]),
      signal: textOrNull(interrupted?.data.reason),
      ledgerLines: { beforeKill: before.at(-1)?.line ?? 0, afterResume: lines[end - 1].line },
      duplicatePrs: duplicatePrs(lines),
      doubleSpendUsd: doubleSpend(lines),
      stagesSkippedOnResume: skippedStages(before, lines.slice(at)),
      sources: [...(interrupted ? [lineSource(interrupted)] : []), lineSource(resumed)]
    };
  });
}

export function buildKillTests(runs: Runs, drills: DrillIndex) {
  const records = runs.ledgers.filter((l) => l.nightId).flatMap((l) => killRecords(l, drills));
  return sortBy(records, (r) => [r.resumedAt, r.sources[0].file]);
}

function commandOf(ledger: LedgerFile, runId: string): string {
  if (ledger.nightId) return "night";
  const first = runId.split(":")[0];
  return first === "migrator" ? "migrate" : first;
}

export function buildCosts(runs: Runs, drills: DrillIndex) {
  const records = runs.ledgers.flatMap((ledger) => {
    const cap = numberOrNull(ledger.lines.find((l) => isNight(l, "night.started"))?.data.maxUsd);
    return paidRuns(ledger.lines as NightRecord[]).map((run) => {
      const start = run.start as unknown as Line;
      return {
        kind: drills.kindOf(start),
        runId: start.runId,
        command: commandOf(ledger, start.runId),
        model: textOrNull(start.data.model),
        usd: run.usd > 0 ? run.usd : null,
        assumedUsd: run.usd > 0 ? null : run.assumedUsd,
        // Calculated from tokens at list price; only for a run without a reported cost, never added to `usd`.
        listPriceUsd: run.usd > 0 ? null : (run.listPriceUsd ?? null),
        priceSource: run.usd > 0 ? null : (run.priceSource ?? null),
        capUsd: cap,
        at: start.ts,
        source: lineSource(start)
      };
    });
  });
  return sortBy(records, (r) => [r.at, r.source.file, r.source.line]);
}
