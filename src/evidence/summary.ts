// `summary.json` and `tables.md`, counted from the records of the other files.
import type { buildGuardMatrix, ProvenanceRecord, GuardMatrixRecord } from "./fixes.js";
import type { MatrixRecord } from "./matrix.js";
import type { buildCosts, buildKillTests } from "./nights.js";
import { DrillIndex } from "./drill.js";
import { Runs, Source, uniqueSources, usdSum } from "./types.js";

interface Records {
  matrix: MatrixRecord[];
  provenance: ProvenanceRecord[];
  "guard-matrix": GuardMatrixRecord[];
  "kill-test": ReturnType<typeof buildKillTests>;
  cost: ReturnType<typeof buildCosts>;
}

function windowOf(runs: Runs, drills: DrillIndex) {
  const nights = runs.ledgers.filter((l) => l.nightId).flatMap((l) => l.lines);
  const times = (nights.length ? nights : runs.lines)
    .filter((l) => drills.kindOf(l) === "real")
    .map((l) => l.ts)
    .sort((a, b) => a.localeCompare(b));
  const [start, end] = [times[0] ?? null, times.at(-1) ?? null];
  const hours = start && end ? Math.round((Date.parse(end) - Date.parse(start)) / 360_000) / 10 : null;
  return { start, end, hours };
}

function repoCounts(matrix: MatrixRecord[], runs: Runs) {
  const classes = new Map<string, Set<string>>();
  for (const r of matrix) classes.set(r.repo, (classes.get(r.repo) ?? new Set()).add(r.regressionClass));
  const order = ["environment", "code", "incomplete", "healthy"];
  const of = [...classes.values()].map((set) => order.find((c) => set.has(c)));
  const count = (name: string) => of.filter((c) => c === name).length;
  const human = runs.lines.filter((l) => l.event === "needs_human" || l.data.needsHuman === true);
  return {
    total: classes.size,
    environmentRegression: count("environment"),
    codeBug: count("code"),
    healthy: count("healthy"),
    // No ledger line records a quarantine.
    quarantined: null,
    needsHuman: new Set(human.map((l) => l.data.repo).filter((repo) => classes.has(repo))).size,
    incomplete: count("incomplete")
  };
}

function fixCounts(runs: Runs, provenance: ProvenanceRecord[], drills: DrillIndex) {
  const opened = new Set(
    runs.migrations
      .filter(({ data }) => data.prNumber && !data.madeBy && !drills.has([`${data.repo}#${data.prNumber}`]))
      .map(({ data }) => `${data.repo}#${data.prNumber}`)
  );
  const verified = runs.verifications.filter(({ data }) => opened.has(`${data.repo}#${data.prNumber}`));
  const prs = (list: typeof verified) => new Set(list.map(({ data }) => `${data.repo}#${data.prNumber}`)).size;
  const green = (jobs: any[] | undefined) => !!jobs?.length && jobs.every((j) => j.conclusion === "success");
  const fixes = provenance.filter((r) => opened.has(`${r.repo}#${r.pr}`));
  const count = (test: (r: ProvenanceRecord) => boolean) => new Set(fixes.filter(test).map((r) => `${r.repo}#${r.pr}`)).size;
  return {
    opened: opened.size,
    greenOnBothImages: prs(verified.filter(({ data }) => green(data.jobs?.old) && green(data.jobs?.new))),
    gatePassed: prs(verified.filter(({ data }) => data.gate?.status === "OK")),
    guardPassed: count((r) => r.verdict === "pass"),
    armed: count((r) => r.armedAt !== null),
    mergedIntoReady: count((r) => r.mergeCommit !== null && !!r.base?.startsWith("ready/"))
  };
}

export function buildSummary(runs: Runs, drills: DrillIndex, records: Records, tirionAudit: string) {
  const blocks = records.provenance.filter((r) => r.verdict === "block");
  const drillBlocked = new Set([
    ...blocks.filter((r) => r.kind === "drill").map((r) => r.prUrl),
    ...records["guard-matrix"].filter((r) => r.guardState === "failure").map((r) => r.prUrl)
  ]);
  const kills = records["kill-test"].filter((k) => k.kind === "real");
  const costs = records.cost.filter((c) => c.kind === "real");
  const reported = costs.flatMap((c) => (c.usd === null ? [] : [c.usd]));
  const calculated = costs.flatMap((c) => (c.usd === null && c.listPriceUsd !== null ? [c.listPriceUsd] : []));
  const caps = new Map(costs.flatMap((c) => (c.capUsd === null ? [] : [[c.source.file, c.capUsd] as const])));
  const sources: Source[] = [
    ...records.matrix.map((r) => r.source),
    ...records.provenance.flatMap((r) => r.sources),
    ...kills.flatMap((k) => k.sources),
    ...costs.map((c) => c.source)
  ];
  return {
    kind: "real",
    window: windowOf(runs, drills),
    repos: repoCounts(records.matrix, runs),
    fixes: fixCounts(runs, records.provenance.filter((r) => r.kind === "real"), drills),
    guardBlocks: { real: blocks.filter((r) => r.kind === "real").length, drill: drillBlocked.size },
    killTest: {
      kills: kills.length,
      duplicatePrs: kills.length ? Math.max(...kills.map((k) => k.duplicatePrs)) : null,
      doubleSpendUsd: kills.length ? Math.max(...kills.map((k) => k.doubleSpendUsd)) : null
    },
    spend: {
      // Runs with no reported cost are not shown as nothing spent.
      totalUsd: costs.length && !reported.length ? null : usdSum(reported),
      capUsd: caps.size ? usdSum([...caps.values()]) : null,
      unknownCostRuns: costs.length - reported.length,
      // Calculated from tokens at list price; never added to `totalUsd`.
      calculatedUsd: calculated.length ? usdSum(calculated) : null
    },
    unreadableLines: runs.unreadableLines,
    tirionAudit,
    sources: uniqueSources(sources)
  };
}

const cell = (value: unknown) => String(value ?? "not yet").replace(/[|\[\]<]/g, "\\$&");
const linked = (value: unknown, target: string) => (typeof value === "number" ? `[${value}](${target})` : cell(value));
const table = (title: string, head: string[], rows: string[][]) =>
  [`## ${title}`, "", `| ${head.join(" | ")} |`, `|${head.map(() => " --- |").join("")}`, ...rows.map((r) => `| ${r.join(" | ")} |`), ""].join("\n");

export function renderTables(data: Records & { summary: ReturnType<typeof buildSummary> }, link: (file: string) => string): string {
  const { repos, fixes, guardBlocks, killTest, spend } = data.summary;
  const groups = Object.entries({ repos, fixes, guardBlocks, killTest, spend });
  const summaryRows = groups.flatMap(([group, values]) =>
    Object.entries(values).map(([name, value]) => [
      name === "calculatedUsd" ? `${group}.${name} (calculated from tokens at list price)` : `${group}.${name}`,
      linked(value, "summary.json")
    ])
  );
  return [
    table("Summary", ["Number", "Value"], summaryRows),
    table("Matrix", ["Repo", "Job", "From", "To", "Class"], data.matrix.map((r) =>
      [cell(r.repo), cell(r.job), r.fromResult, r.toResult, `[${r.regressionClass}](${link(r.source.file)})`])),
    table("Provenance", ["PR", "Verdict", "Merged at"], data.provenance.map((r) =>
      [`[${cell(r.repo)}#${r.pr}](${link(r.sources[0].file)})`, r.kind === "drill" ? `${r.verdict} (drill)` : r.verdict, cell(r.mergedAt)])),
    table("Cost", ["Run", "Reported USD", "Assumed USD", "USD calculated from tokens at list price"], data.cost.map((c) =>
      [cell(c.runId), linked(c.usd, link(c.source.file)), linked(c.assumedUsd, link(c.source.file)), linked(c.listPriceUsd, link(c.source.file))]))
  ].join("\n");
}
