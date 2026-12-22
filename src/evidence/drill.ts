// Which fixes were staged on purpose. A drill never counts in a real total.
import path from "node:path";
import { Kind, Line, ResultFile, Runs } from "./types.js";

const DRILL_TITLE = /^\[DRILL\]/;
const PR_URL = /github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/;
const GUARD_RUN = /^guard:([^:]+):([0-9a-f]{7})$/;

/** The repo and PR number, or short SHA, that a ledger line or result record is about. */
export function fixKeys(data: Record<string, any>, runId = ""): string[] {
  const fromUrl = PR_URL.exec(String(data.prUrl ?? ""));
  const fromRun = GUARD_RUN.exec(runId);
  const repo = data.repo ?? fromRun?.[1] ?? fromUrl?.[1];
  const pr = data.prNumber ?? data.pr ?? (fromUrl ? Number(fromUrl[2]) : undefined);
  const sha = data.fixSha ?? fromRun?.[2];
  if (!repo) return [];
  return [...(pr ? [`${repo}#${pr}`] : []), ...(sha ? [`${repo}@${String(sha).slice(0, 7)}`] : [])];
}

export function isMarked(data: Record<string, any>, file: string): boolean {
  const titled = [data.title, data.prTitle].some((title) => DRILL_TITLE.test(String(title ?? "")));
  return data.kind === "drill" || data.drill === true || titled || path.posix.basename(file).includes("drill");
}

/** The records of a drill result file, in whichever list it keeps them. */
export function drillRecords({ data }: ResultFile): Array<Record<string, any>> {
  const list = Array.isArray(data) ? data : (data.records ?? data.attacks ?? []);
  return Array.isArray(list) ? list.filter((entry) => entry && typeof entry === "object") : [];
}

export class DrillIndex {
  private readonly keys = new Set<string>();

  constructor(runs: Runs) {
    for (const line of runs.lines) {
      if (isMarked(line.data, line.file)) this.add(fixKeys(line.data, line.runId));
    }
    for (const { file, data } of [...runs.guards, ...runs.migrations, ...runs.verifications]) {
      if (isMarked(data, file)) this.add(fixKeys(data));
    }
    for (const file of runs.drills) {
      for (const record of drillRecords(file)) this.add(fixKeys({ repo: file.data.repo, ...record }));
    }
  }

  add(keys: string[]): void {
    for (const key of keys) this.keys.add(key);
  }

  has(keys: string[]): boolean {
    return keys.some((key) => this.keys.has(key));
  }

  kindOf(line: Line): Kind {
    return isMarked(line.data, line.file) || this.has(fixKeys(line.data, line.runId)) ? "drill" : "real";
  }
}
