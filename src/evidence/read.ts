// Reads every ledger and result file under the runs folder. One bad file never stops the rest.
import fs from "node:fs";
import path from "node:path";
import { readLedgerFile } from "../night/journal.js";
import { safeReadFile } from "../util/safePath.js";
import { LedgerFile, Line, ResultFile, Runs, compare } from "./types.js";

const NIGHT_LEDGER = /^night-(.+)\.jsonl$/;

const RESULT_KINDS = {
  canary: "canaries",
  diagnosis: "diagnoses",
  migration: "migrations",
  verification: "verifications",
  guard: "guards",
  drill: "drills"
} as const;

const RESULT_FILE = /^(canary|diagnosis|migration|verification|guard|drill)-.*\.json$/;

/** Regular files only, in code unit order. */
function walk(dir: string): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .sort((a, b) => compare(a.name, b.name))
    .flatMap((entry) => {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) return walk(full);
      return entry.isFile() ? [full] : [];
    });
}

/** The ledger reader skips blank lines and lists bad ones, which leaves the line number of each record. */
function readLedger(full: string, file: string, runs: Runs): void {
  const nightId = NIGHT_LEDGER.exec(path.basename(full))?.[1] ?? null;
  const ledger: LedgerFile = { file, nightId, lines: [] };
  const { records, invalidLines } = readLedgerFile(full);
  const invalid = new Set(invalidLines);
  const numbers = fs
    .readFileSync(full, "utf8")
    .split("\n")
    .flatMap((text, index) => (text.trim() && !invalid.has(index + 1) ? [index + 1] : []));
  ledger.lines = records.map((record, i): Line => {
    const data = typeof record.data === "object" && record.data !== null ? record.data : {};
    const { ts, runId, step, event } = record;
    return { file, line: numbers[i], ts, runId: String(runId ?? ""), step, event, data };
  });
  runs.unreadableLines += invalidLines.length;
  runs.ledgers.push(ledger);
}

function readResult(full: string, file: string): ResultFile | null {
  try {
    const data = JSON.parse(safeReadFile(full));
    return data && typeof data === "object" ? { file, data } : null;
  } catch {
    return null;
  }
}

function readOne(full: string, file: string, runs: Runs): void {
  const name = path.basename(full);
  if (name === "ledger.jsonl" || NIGHT_LEDGER.test(name)) return readLedger(full, file, runs);
  const kind = RESULT_FILE.exec(name)?.[1] as keyof typeof RESULT_KINDS | undefined;
  const result = kind ? readResult(full, file) : null;
  if (kind && result) runs[RESULT_KINDS[kind]].push(result);
}

/** `root` is the folder that the `source.file` of every record is relative to. */
export function readRuns(root: string, runsDir: string): Runs {
  const runs: Runs = {
    ledgers: [],
    lines: [],
    unreadableLines: 0,
    canaries: [],
    diagnoses: [],
    migrations: [],
    verifications: [],
    guards: [],
    drills: []
  };
  for (const full of walk(runsDir)) {
    try {
      readOne(full, path.relative(root, full).split(path.sep).join("/"), runs);
    } catch {
      // A file that cannot be read gives no evidence.
    }
  }
  runs.lines = runs.ledgers.flatMap((ledger) => ledger.lines);
  return runs;
}
