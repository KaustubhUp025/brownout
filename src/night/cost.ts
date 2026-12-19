// What a night has spent, read from its ledger only.
import type { NightRecord } from "./journal.js";

/** Counted against the budget for a run that recorded no cost. */
export const UNKNOWN_COST_USD = 0.05;

export interface NightCost {
  recordedUsd: number;
  /** Migrations and model calls for which some cost is missing. */
  unknownRuns: number;
  /** `recordedUsd` plus an assumed amount for each unknown run; compared with the budget. */
  countedUsd: number;
}

interface Tally {
  started: number;
  priced: number;
  usd: number;
}

/** A migration is one run, however many agent attempts it took. */
function migrations(records: NightRecord[]): Tally[] {
  const runs = new Map<string, Tally>();
  for (const record of records.filter((r) => r.step === "tirion.started" || r.step === "tirion.finished")) {
    const run = runs.get(record.runId) ?? { started: 0, priced: 0, usd: 0 };
    const usd = Number(record.data.costMicros) / 1e6;
    if (record.step === "tirion.started") {
      run.started++;
    } else if (usd > 0) {
      // Zero is what gets written when no cost was reported, so it does not count as a price.
      run.priced++;
      run.usd += usd;
    }
    runs.set(record.runId, run);
  }
  return Array.from(runs.values());
}

function modelCalls(records: NightRecord[]): Tally[] {
  const calls: Tally[] = [];
  const open = new Map<string, Tally>();
  for (const record of records.filter((r) => r.step === "llm.call")) {
    if (record.event === "started") {
      const call = { started: 1, priced: 0, usd: 0 };
      calls.push(call);
      open.set(record.runId, call);
      continue;
    }
    const call = open.get(record.runId);
    const usd = Number(record.data.costUsd);
    if (call && usd > 0) Object.assign(call, { priced: 1, usd });
  }
  return calls;
}

export function nightCost(records: NightRecord[]): NightCost {
  const runs = [...migrations(records), ...modelCalls(records)];
  const recordedUsd = runs.reduce((sum, run) => sum + run.usd, 0);
  const unknownRuns = runs.filter((run) => run.priced < run.started).length;
  return { recordedUsd, unknownRuns, countedUsd: recordedUsd + unknownRuns * UNKNOWN_COST_USD };
}
