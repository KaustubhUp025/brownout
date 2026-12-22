// What a night has spent, read from its ledger only.
import type { NightRecord } from "./journal.js";

/** Counted against the budget for a run that recorded neither a cost nor an assumed one. */
export const UNKNOWN_COST_USD = 0.05;

export interface NightCost {
  /** Reported money only. */
  recordedUsd: number;
  /** Agent runs and model calls without a reported cost. */
  unknownRuns: number;
  /** `recordedUsd` plus an assumed amount for each unknown run; compared with the budget. */
  countedUsd: number;
  /**
   * Calculated from tokens at list price, for runs without a reported cost. Not billed, never part of
   * `recordedUsd` or `countedUsd`; absent when no run has one.
   */
  calculatedUsd?: number;
}

/** One agent run or model call: its reported cost, 0 when there is none, and what counts then. */
export interface Paid {
  usd: number;
  assumedUsd: number;
  /** Calculated from tokens, not billed; it never replaces `usd` or `assumedUsd`. */
  listPriceUsd?: number;
  priceSource?: string;
  start: NightRecord;
  end?: NightRecord;
}

/** A start and its end share this; an agent run is told from the others of its migration by `attempt`. */
function keyOf({ step, runId, data }: NightRecord): string {
  return step === "llm.call" ? `call ${runId}` : `run ${runId} ${data.attempt}`;
}

const isStart = ({ step, event }: NightRecord) => step === "tirion.started" || (step === "llm.call" && event === "started");
const isEnd = ({ step }: NightRecord) => step === "tirion.finished" || step === "llm.call";

/** Zero is what gets written when no cost was reported, so it does not count as a price. */
function price(paid: Paid, { data }: NightRecord): void {
  const usd = data.costUsd === undefined ? Number(data.costMicros) / 1e6 : Number(data.costUsd);
  if (usd > 0) paid.usd = usd;
  const assumedUsd = Number(data.assumedCostMicros) / 1e6;
  if (assumedUsd > 0) paid.assumedUsd = assumedUsd;
  const { listPriceUsd, priceSource } = data;
  if (typeof listPriceUsd === "number" && Number.isFinite(listPriceUsd) && listPriceUsd >= 0) {
    paid.listPriceUsd = listPriceUsd;
    if (typeof priceSource === "string") paid.priceSource = priceSource;
  }
}

/** Every paid run of `records`, each with the line that started it and the line that ended it. */
export function paidRuns(records: NightRecord[]): Paid[] {
  const runs: Paid[] = [];
  const open = new Map<string, Paid>();
  for (const record of records) {
    if (isStart(record)) {
      const paid: Paid = { usd: 0, assumedUsd: UNKNOWN_COST_USD, start: record };
      runs.push(paid);
      open.set(keyOf(record), paid);
    } else if (isEnd(record)) {
      const paid = open.get(keyOf(record));
      if (paid) {
        price(paid, record);
        paid.end = record;
      }
    }
  }
  return runs;
}

export function nightCost(records: NightRecord[]): NightCost {
  const runs = paidRuns(records);
  const recordedUsd = runs.reduce((sum, run) => sum + run.usd, 0);
  const unknown = runs.filter((run) => run.usd === 0);
  const assumedUsd = unknown.reduce((sum, run) => sum + run.assumedUsd, 0);
  const calculated = unknown.flatMap((run) => (run.listPriceUsd === undefined ? [] : [run.listPriceUsd]));
  const cost: NightCost = { recordedUsd, unknownRuns: unknown.length, countedUsd: recordedUsd + assumedUsd };
  if (calculated.length > 0) cost.calculatedUsd = Math.round(calculated.reduce((a, b) => a + b, 0) * 1e10) / 1e10;
  return cost;
}
