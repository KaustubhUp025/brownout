// The shapes of `docs/evidence-schema.md`, and what the builders read from the runs folder.
export const SCHEMA_VERSION = 1;

export type Kind = "real" | "drill";

export interface Source {
  file: string;
  line: number | null;
  runId: string | null;
}

/** One ledger line, with where it was read. */
export interface Line {
  file: string;
  line: number;
  ts: string;
  runId: string;
  step: string;
  event: string;
  data: Record<string, any>;
}

export interface LedgerFile {
  file: string;
  /** Set for `night-<id>.jsonl`, the one ledger of a night. */
  nightId: string | null;
  lines: Line[];
}

export interface ResultFile {
  file: string;
  data: Record<string, any>;
}

export interface Runs {
  ledgers: LedgerFile[];
  /** Every line of every ledger, in file and line order. */
  lines: Line[];
  unreadableLines: number;
  canaries: ResultFile[];
  diagnoses: ResultFile[];
  migrations: ResultFile[];
  verifications: ResultFile[];
  guards: ResultFile[];
  drills: ResultFile[];
}

export const lineSource = ({ file, line, runId }: Line): Source => ({ file, line, runId });
export const fileSource = (file: string): Source => ({ file, line: null, runId: null });

/** Code unit order, so that the output does not depend on the machine's locale. */
export function compare(a: string | number | null, b: string | number | null): number {
  const [x, y] = [a ?? "", b ?? ""];
  if (x === y) return 0;
  return x < y ? -1 : 1;
}

export function sortBy<T>(items: T[], keys: (item: T) => Array<string | number | null>): T[] {
  return [...items].sort((a, b) => {
    const [left, right] = [keys(a), keys(b)];
    for (let i = 0; i < left.length; i++) {
      const order = compare(left[i], right[i]);
      if (order !== 0) return order;
    }
    return 0;
  });
}

/** One source per file, line and run, in that order. */
export function uniqueSources(sources: Source[]): Source[] {
  const unique = new Map(sources.map((s) => [`${s.file}\n${s.line}\n${s.runId}`, s]));
  return sortBy([...unique.values()], (s) => [s.file, s.line ?? 0, s.runId]);
}

export const textOrNull = (value: unknown): string | null => (typeof value === "string" && value ? value : null);
export const numberOrNull = (value: unknown): number | null => (Number.isFinite(value) ? (value as number) : null);

const SHA = /^[0-9a-f]{40}$/;
export const shaOrNull = (value: unknown): string | null => (typeof value === "string" && SHA.test(value) ? value : null);

/** Money sums without the noise of binary fractions. */
export const usdSum = (values: number[]): number => Math.round(values.reduce((a, b) => a + b, 0) * 1e8) / 1e8;
