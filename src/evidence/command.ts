// `brownout evidence`: every published number, with its source.
import fs from "node:fs";
import path from "node:path";
import type { GitHubClient } from "../github/gh.js";
import { TIME_LIMIT_MS, runCommand } from "../util/exec.js";
import { resolveInside } from "../util/safePath.js";
import { Git, buildAudit, targetCases } from "./audit.js";
import { DrillIndex } from "./drill.js";
import { buildGuardMatrix, buildProvenance } from "./fixes.js";
import { buildMatrix } from "./matrix.js";
import { buildCosts, buildKillTests } from "./nights.js";
import { readRuns } from "./read.js";
import { scrub } from "./scrub.js";
import { buildSummary, renderTables } from "./summary.js";
import { buildTimeline } from "./timeline.js";
import { SCHEMA_VERSION, sortBy } from "./types.js";

export interface EvidenceOptions {
  root: string;
  runs: string;
  out: string;
  offline: boolean;
  gh: GitHubClient;
  git?: Git;
  write?: (file: string, content: string) => void;
}

const defaultGit = (root: string): Git => async (args) =>
  (await runCommand("git", args, { cwd: root, timeoutMs: TIME_LIMIT_MS.git, maxBuffer: 100 * 1024 * 1024 })).stdout;

async function buildFiles(options: EvidenceOptions): Promise<Map<string, string>> {
  const { root, offline } = options;
  const runsDir = resolveInside(root, options.runs);
  const gh = offline ? undefined : options.gh;
  const git = options.git ?? defaultGit(root);
  const runs = readRuns(root, runsDir);
  const drills = new DrillIndex(runs);
  // First: it may find fixes to be drills, which the other builders must know.
  const provenance = await buildProvenance(runs, drills, root, gh);
  const audit = gh ? await buildAudit(gh, git) : { records: [], cases: [], status: "offline", auditedMain: null };
  const records = {
    matrix: buildMatrix(runs, drills),
    timeline: buildTimeline(runs, drills),
    provenance,
    "guard-matrix": buildGuardMatrix(runs),
    sonar: sortBy([...targetCases(runs, drills), ...audit.cases], (c) => [c.where, c.repo, c.pr]),
    "kill-test": buildKillTests(runs, drills),
    "tirion-audit": audit.records,
    cost: buildCosts(runs, drills)
  };
  // The newest ledger line, not the clock, so that the same runs give the same bytes.
  const generatedAt = runs.lines.reduce<string | null>((max, l) => (max && max > l.ts ? max : l.ts), null);
  const commit = gh ? await git(["rev-parse", "HEAD"]).then((s) => s.trim(), () => null) : null;
  const runsName = path.relative(root, runsDir).split(path.sep).join("/");
  const envelope = { schemaVersion: SCHEMA_VERSION, generatedAt, generatedFrom: { runsDir: runsName, commit } };
  const json = (body: object) => `${JSON.stringify(scrub({ ...envelope, ...body }), null, 2)}\n`;
  const summary = buildSummary(runs, drills, records, audit.status);
  const files = new Map(Object.entries(records).map(([name, list]) => [`${name}.json`, json({ records: list })]));
  files.set("summary.json", json({ summary }));
  const auditEnvelope = { ...envelope, generatedFrom: { ...envelope.generatedFrom, auditedMain: audit.auditedMain } };
  files.set(
    "tirion-audit.json",
    `${JSON.stringify(scrub({ ...auditEnvelope, records: records["tirion-audit"] }), null, 2)}\n`
  );
  const outDir = resolveInside(root, options.out);
  const link = (file: string) => path.relative(outDir, path.resolve(root, file)).split(path.sep).join("/");
  files.set("tables.md", renderTables(scrub({ summary, ...records }), link));
  return files;
}

/** Moves the files into `outDir`; when one move fails, the folder is put back as it was. */
function install(temp: string, outDir: string, names: string[]): void {
  const existed = fs.existsSync(outDir);
  const backup = fs.mkdtempSync(`${outDir}.bak-`);
  const moved: string[] = [];
  const placed: string[] = [];
  try {
    fs.mkdirSync(outDir, { recursive: true });
    for (const name of names) {
      const target = path.join(outDir, name);
      if (fs.existsSync(target)) {
        fs.renameSync(target, path.join(backup, name));
        moved.push(name);
      }
      fs.renameSync(path.join(temp, name), target);
      placed.push(name);
    }
  } catch (err: unknown) {
    for (const name of placed) fs.rmSync(path.join(outDir, name), { force: true });
    for (const name of moved) fs.renameSync(path.join(backup, name), path.join(outDir, name));
    if (!existed) fs.rmSync(outDir, { recursive: true, force: true });
    throw err;
  } finally {
    fs.rmSync(backup, { recursive: true, force: true });
  }
}

/** Every file is written to a temporary folder first, so a failed run leaves `--out` as it was. */
export async function writeEvidence(options: EvidenceOptions): Promise<string[]> {
  const outDir = resolveInside(options.root, options.out);
  const files = await buildFiles(options);
  const write = options.write ?? ((file: string, content: string) => fs.writeFileSync(file, content, "utf8"));
  fs.mkdirSync(path.dirname(outDir), { recursive: true });
  const temp = fs.mkdtempSync(`${outDir}.tmp-`);
  try {
    for (const [name, content] of files) write(path.join(temp, name), content);
    install(temp, outDir, [...files.keys()]);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
  return [...files.keys()];
}

export async function runEvidenceCommand(args: Record<string, string>, gh: GitHubClient): Promise<void> {
  try {
    const names = await writeEvidence({
      root: process.cwd(),
      runs: args.runs ?? "runs",
      out: args.out ?? "evidence",
      offline: "offline" in args,
      gh
    });
    console.log(`Wrote ${names.length} evidence files.`);
  } catch (err: unknown) {
    console.error(`Evidence failed: ${scrub(err instanceof Error ? err.message : String(err))}`);
    process.exitCode = 1;
  }
}
