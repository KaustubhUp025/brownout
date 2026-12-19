// The one ledger file of a night, and a reader that keeps track of lines it cannot read.
import fs from "node:fs";
import path from "node:path";
import { Ledger, LedgerRecord, withLedgerFile } from "../store/ledger.js";
import { hideLocalPathsInData } from "../util/localPaths.js";

export const NIGHT_ID_PATTERN = /^[0-9]{8}T[0-9]{6}Z-[0-9a-f]{4}$/;

export interface NightRecord extends LedgerRecord {
  data: Record<string, any>;
}

export interface LedgerContents {
  records: NightRecord[];
  /** 1-based numbers of lines that are not valid ledger entries. */
  invalidLines: number[];
}

function parseLine(line: string): NightRecord | null {
  try {
    const record = JSON.parse(line);
    const valid =
      typeof record?.step === "string" && typeof record.event === "string" && Number.isFinite(Date.parse(record.ts));
    return valid ? { ...record, data: record.data ?? {} } : null;
  } catch {
    return null;
  }
}

export function readLedgerFile(file: string): LedgerContents {
  const contents: LedgerContents = { records: [], invalidLines: [] };
  if (!fs.existsSync(file)) return contents;
  fs.readFileSync(file, "utf8")
    .split("\n")
    .forEach((line, index) => {
      if (!line.trim()) return;
      const record = parseLine(line);
      if (record) contents.records.push(record);
      else contents.invalidLines.push(index + 1);
    });
  return contents;
}

export function nightLedgerPath(runsDir: string, startedAt: string, nightId: string): string {
  return path.join(runsDir, startedAt.slice(0, 10), `night-${nightId}.jsonl`);
}

/** Finds the ledger of a night in the date directories of `runsDir`. */
export function findNightLedger(runsDir: string, nightId: string): string {
  if (!NIGHT_ID_PATTERN.test(nightId)) {
    throw new Error("Invalid night id.");
  }
  const dates = fs.existsSync(runsDir) ? fs.readdirSync(runsDir) : [];
  const file = dates.map((date) => path.join(runsDir, date, `night-${nightId}.jsonl`)).find((f) => fs.existsSync(f));
  if (!file) {
    throw new Error(`No ledger found for night ${nightId}.`);
  }
  return file;
}

export class NightJournal {
  private readonly ledger: Ledger;

  constructor(
    public readonly file: string,
    nightId: string,
    private readonly now: () => number
  ) {
    this.ledger = new Ledger({ runId: `night:${nightId}` });
  }

  /** Runs a stage so that its own ledger entries land in this file too. */
  within<T>(fn: () => T): T {
    return withLedgerFile(this.file, fn);
  }

  append(event: string, data: Record<string, unknown> = {}): void {
    // The night's own entries carry the night's clock.
    const ts = new Date(this.now()).toISOString();
    const record = { ts, runId: this.ledger.runId, step: "night", event, data: hideLocalPathsInData(data) };
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.appendFileSync(this.file, JSON.stringify(record) + "\n", "utf8");
  }

  read(): LedgerContents {
    return readLedgerFile(this.file);
  }

  /** A killed process can leave half a line; end it so that the next entry stays readable. */
  endPartialLine(): void {
    if (!fs.existsSync(this.file)) return;
    const content = fs.readFileSync(this.file, "utf8");
    if (content && !content.endsWith("\n")) fs.appendFileSync(this.file, "\n", "utf8");
  }
}
