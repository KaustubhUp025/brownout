import { AsyncLocalStorage } from "node:async_hooks";
import fs from "node:fs";
import path from "node:path";
import { hideLocalPathsInData } from "../util/localPaths.js";

const ledgerFileOverride = new AsyncLocalStorage<string>();

/** Every ledger entry written while `fn` runs, also by the workflows it calls, goes to `filePath`. */
export function withLedgerFile<T>(filePath: string, fn: () => T): T {
  return ledgerFileOverride.run(filePath, fn);
}

export interface LedgerRecord {
  ts: string;
  runId: string;
  step: string;
  event: string;
  data: Record<string, unknown> | unknown;
}

export interface LedgerOptions {
  runId: string;
  runsDir?: string;
  startDate?: Date;
}

export class Ledger {
  public readonly runId: string;
  public readonly runsDir: string;
  public readonly dateStr: string;

  constructor(options: LedgerOptions) {
    this.runId = options.runId;
    this.runsDir = options.runsDir ?? "runs";
    const start = options.startDate ?? new Date();
    this.dateStr = start.toISOString().slice(0, 10);
  }

  public getFilePath(): string {
    return ledgerFileOverride.getStore() ?? path.join(this.runsDir, this.dateStr, "ledger.jsonl");
  }

  public append(step: string, event: string, data: Record<string, unknown> | unknown = {}): LedgerRecord {
    const record: LedgerRecord = {
      ts: new Date().toISOString(),
      runId: this.runId,
      step,
      event,
      data: hideLocalPathsInData(data)
    };

    const dir = path.dirname(this.getFilePath());
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(this.getFilePath(), JSON.stringify(record) + "\n", "utf8");
    return record;
  }

  public read(): LedgerRecord[] {
    const filePath = this.getFilePath();
    if (!fs.existsSync(filePath)) {
      return [];
    }
    const content = fs.readFileSync(filePath, "utf8").trim();
    if (!content) {
      return [];
    }
    return content.split("\n").map((line) => JSON.parse(line));
  }
}
