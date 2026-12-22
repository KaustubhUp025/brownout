import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writeEvidence } from "../src/evidence/command.js";
import type { GitHubClient } from "../src/github/gh.js";

let root: string;
const gh = {} as GitHubClient;
const options = () => ({ root, runs: "runs", out: "evidence", offline: true, gh });
const listing = (dir: string) => fs.readdirSync(dir).sort((a, b) => a.localeCompare(b));

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "brownout-evidence-"));
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

describe("brownout evidence writes", () => {
  it("writes every schema file with the envelope, and the same bytes twice", async () => {
    const names = await writeEvidence(options());
    expect(names).toContain("summary.json");
    expect(names).toContain("tables.md");
    const matrix = JSON.parse(fs.readFileSync(path.join(root, "evidence", "matrix.json"), "utf8"));
    expect(Object.keys(matrix)).toEqual(["schemaVersion", "generatedAt", "generatedFrom", "records"]);
    expect(matrix.records).toEqual([]);
    const first = names.map((n) => fs.readFileSync(path.join(root, "evidence", n), "utf8"));
    await writeEvidence({ ...options(), out: "evidence2" });
    expect(names.map((n) => fs.readFileSync(path.join(root, "evidence2", n), "utf8"))).toEqual(first);
  });

  it("leaves --out as it was when a file write fails halfway", async () => {
    const out = path.join(root, "evidence");
    fs.mkdirSync(out);
    fs.writeFileSync(path.join(out, "summary.json"), "old summary");
    fs.writeFileSync(path.join(out, "notes.txt"), "mine");
    let writes = 0;
    const write = (file: string, content: string) => {
      if (++writes === 3) throw new Error("disk full");
      fs.writeFileSync(file, content, "utf8");
    };
    await expect(writeEvidence({ ...options(), write })).rejects.toThrow("disk full");
    expect(listing(out)).toEqual(["notes.txt", "summary.json"]);
    expect(fs.readFileSync(path.join(out, "summary.json"), "utf8")).toBe("old summary");
    expect(listing(root)).toEqual(["evidence"]);
  });

  it("leaves --out as it was when a rename fails halfway", async () => {
    const out = path.join(root, "evidence");
    fs.mkdirSync(out);
    fs.writeFileSync(path.join(out, "matrix.json"), "old matrix");
    fs.writeFileSync(path.join(out, "summary.json"), "old summary");
    const rename = fs.renameSync.bind(fs);
    let moves = 0;
    vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (String(from).includes(".tmp-") && ++moves === 3) throw new Error("rename refused");
      rename(from, to);
    });
    await expect(writeEvidence(options())).rejects.toThrow("rename refused");
    vi.restoreAllMocks();
    expect(listing(out)).toEqual(["matrix.json", "summary.json"]);
    expect(fs.readFileSync(path.join(out, "matrix.json"), "utf8")).toBe("old matrix");
    expect(fs.readFileSync(path.join(out, "summary.json"), "utf8")).toBe("old summary");
    expect(listing(root)).toEqual(["evidence"]);
  });

  it("does not create --out when the first run fails", async () => {
    const write = () => {
      throw new Error("no space");
    };
    await expect(writeEvidence({ ...options(), write })).rejects.toThrow("no space");
    expect(listing(root)).toEqual([]);
  });
});

const FIXTURES = fileURLToPath(new URL("./fixtures/evidence/runs", import.meta.url));
const NIGHT = "runs/2026-12-22/night-n1.jsonl";
const FIX_SHA = "3f2a9c1d7e4b5a60918273645f0e1d2c3b4a5968";
const STEPS: Record<string, RegExp> = {
  "timeline.json": /^(omega|night|guard(\..+)?)$/,
  "provenance.json": /^guard(\..+)?$/,
  "guard-matrix.json": /^guard$/,
  "kill-test.json": /^night$/,
  "cost.json": /^(tirion\.started|llm\.call)$/
};

const fileLines = (base: string, rel: string): string[] => fs.readFileSync(path.join(base, rel), "utf8").split(/\r?\n/);

function collectSources(value: any, found: any[] = []): any[] {
  if (Array.isArray(value)) value.forEach((v) => collectSources(v, found));
  else if (value && typeof value === "object") {
    if (typeof value.file === "string" && "line" in value) found.push(value);
    else Object.values(value).forEach((v) => collectSources(v, found));
  }
  return found;
}

describe("brownout evidence over the fixture runs", () => {
  let names: string[];
  const read = (name: string, base = root): any => JSON.parse(fs.readFileSync(path.join(base, "evidence", name), "utf8"));

  beforeEach(async () => {
    fs.cpSync(FIXTURES, path.join(root, "runs"), { recursive: true });
    names = await writeEvidence(options());
  });

  it("points every source at an existing file and a line of the same step", () => {
    let checked = 0;
    for (const name of names.filter((n) => n.endsWith(".json"))) {
      const body = read(name);
      for (const src of collectSources(name === "summary.json" ? body.summary : body.records)) {
        expect(fs.existsSync(path.join(root, src.file))).toBe(true);
        if (src.line === null) continue;
        const line = JSON.parse(fileLines(root, src.file)[src.line - 1]);
        expect(line.runId).toBe(src.runId);
        if (STEPS[name]) expect(line.step).toMatch(STEPS[name]);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(20);
    for (const r of read("timeline.json").records) {
      const line = JSON.parse(fileLines(root, r.source.file)[r.source.line - 1]);
      const event = line.step === "night" ? line.event.replace(/^(omega|night)\./, "") : `${line.step}.${line.event}`;
      expect(r.event).toBe(event);
    }
  });

  it("keeps drills apart from the real counts", () => {
    const matrix = read("guard-matrix.json").records;
    expect(matrix.map((r: any) => [r.kind, r.attack, r.pr, r.githubAllowedMerge])).toEqual([
      ["drill", "test-removal", 22, false],
      ["drill", "workflow-edit", 21, false]
    ]);
    const provenance = read("provenance.json").records;
    const drills = provenance.filter((r: any) => r.repo === "acme/drill-lab");
    expect(drills.map((r: any) => [r.kind, r.verdict])).toEqual([["drill", "block"], ["drill", "block"]]);
    expect(provenance.filter((r: any) => r.kind === "real").map((r: any) => r.repo)).toEqual(["acme/widgets"]);
    for (const r of read("timeline.json").records) {
      expect(r.kind).toBe(r.source.file.startsWith("runs/drill/") ? "drill" : "real");
    }
    expect(read("summary.json").summary.guardBlocks).toEqual({ real: 0, drill: 2 });
  });

  it("counts the kill and the resume from the ledger lines", () => {
    const [kill, ...rest] = read("kill-test.json").records;
    expect(rest).toEqual([]);
    const lines = fileLines(root, NIGHT).filter(Boolean);
    const resumedAt = lines.findIndex((l) => l.includes("night.resumed")) + 1;
    expect(kill).toMatchObject({
      kind: "real",
      killedAt: "2026-12-22T00:37:00.000Z",
      resumedAt: "2026-12-22T00:40:00.000Z",
      stage: "verify",
      signal: "SIGKILL",
      ledgerLines: { beforeKill: 16, afterResume: 21 },
      duplicatePrs: 0,
      doubleSpendUsd: 0,
      stagesSkippedOnResume: ["acme/widgets canary", "acme/widgets diagnose", "acme/widgets migrate"]
    });
    expect(kill.ledgerLines).toEqual({ beforeKill: resumedAt - 1, afterResume: lines.length });
    expect(read("summary.json").summary.killTest).toEqual({ kills: 1, duplicatePrs: 0, doubleSpendUsd: 0 });
  });

  const variant = async (extra: (tirion: string) => string[]) => {
    const other = fs.mkdtempSync(path.join(os.tmpdir(), "brownout-evidence-variant-"));
    try {
      fs.cpSync(FIXTURES, path.join(other, "runs"), { recursive: true });
      const file = path.join(other, NIGHT);
      const tirion = fs.readFileSync(file, "utf8").split("\n").find((l) => l.includes('"tirion.started"')) ?? "";
      fs.appendFileSync(file, `${extra(tirion).join("\n")}\n`);
      await writeEvidence({ ...options(), root: other });
      return read("kill-test.json", other).records[0];
    } finally {
      fs.rmSync(other, { recursive: true, force: true });
    }
  };

  it("finds double spend when a tirion.started is repeated for the same attempt", async () => {
    const kill = await variant((tirion) => [tirion]);
    expect(kill.doubleSpendUsd).toBe(0.05);
    expect(kill.duplicatePrs).toBe(0);
  });

  it("finds a duplicate PR for the same repo and base", async () => {
    const second = '{"ts":"2026-12-22T00:48:00.000Z","runId":"migrator:acme/widgets:0a1b2c3","step":"open_pr","event":"completed","data":{"prNumber":13}}';
    const kill = await variant(() => [second]);
    expect(kill.duplicatePrs).toBe(1);
    expect(kill.doubleSpendUsd).toBe(0);
  });

  it("keeps reported and assumed cost apart", () => {
    const costs = read("cost.json").records;
    const byRun = (id: string) => costs.find((c: any) => c.runId === id);
    expect(byRun("migrator:acme/widgets:0a1b2c3")).toMatchObject({ kind: "real", usd: 0.0079, assumedUsd: null, capUsd: 5 });
    expect(byRun("diagnoser:acme/widgets:0a1b2c3")).toMatchObject({ usd: null, assumedUsd: 0.05 });
    const { spend } = read("summary.json").summary;
    expect(spend).toMatchObject({ totalUsd: 0.0079, unknownCostRuns: 1 });
    // An old ledger has no list price.
    expect(byRun("diagnoser:acme/widgets:0a1b2c3")).toMatchObject({ listPriceUsd: null, priceSource: null });
    expect(spend.calculatedUsd).toBeNull();
  });

  it("keeps a price calculated from tokens apart from the reported sum", async () => {
    const other = fs.mkdtempSync(path.join(os.tmpdir(), "brownout-evidence-priced-"));
    try {
      fs.cpSync(FIXTURES, path.join(other, "runs"), { recursive: true });
      const file = path.join(other, NIGHT);
      const priced = fs
        .readFileSync(file, "utf8")
        .replace('"inputTokens":1200,"outputTokens":300', '"inputTokens":1200,"outputTokens":300,"listPriceUsd":0.00027,"priceSource":"https://example.test/price (read 2026-12-22)"');
      fs.writeFileSync(file, priced, "utf8");
      await writeEvidence({ ...options(), root: other });
      const run = read("cost.json", other).records.find((c: any) => c.runId === "diagnoser:acme/widgets:0a1b2c3");
      expect(run).toMatchObject({ usd: null, assumedUsd: 0.05, listPriceUsd: 0.00027, priceSource: "https://example.test/price (read 2026-12-22)" });
      const { spend } = read("summary.json", other).summary;
      expect(spend).toMatchObject({ totalUsd: 0.0079, unknownCostRuns: 1, calculatedUsd: 0.00027 });
      expect(fs.readFileSync(path.join(other, "evidence", "tables.md"), "utf8")).toContain("calculated from tokens at list price");
    } finally {
      fs.rmSync(other, { recursive: true, force: true });
    }
  });

  it("reads the Guard states and the merge from the ledger", () => {
    const real = read("provenance.json").records.find((r: any) => r.repo === "acme/widgets");
    expect(real.guardStates.map((s: any) => s.state)).toEqual(["pending", "success"]);
    expect(real).toMatchObject({
      kind: "real",
      pr: 12,
      verdict: "pass",
      fixSha: FIX_SHA,
      expectedHeadOid: FIX_SHA,
      base: "ready/ubuntu-26.04",
      mergeCommit: "9e8d7c6b5a49382716f5e4d3c2b1a09876543210",
      mergedAt: "2026-12-22T01:20:00.000Z",
      forkMainUnchanged: true,
      notArmedReason: null
    });
    expect(real.checksAtMerge).toEqual([
      { name: "SonarCloud Code Analysis", conclusion: "success", appId: 12526 },
      { name: "brownout/guard", conclusion: "success", appId: null }
    ]);
  });

  it("puts both handoffs in the timeline with their checkpoint", () => {
    const handoffs = read("timeline.json").records.filter((r: any) => r.handoff);
    expect(handoffs.map((r: any) => [r.handoff.from, r.handoff.to, r.checkpointId])).toEqual([
      ["canary", "diagnose", "cp-canary-1"],
      ["diagnose", "migrate", "cp-diagnose-1"]
    ]);
  });

  it("writes no planted path, token or email, and counts the bad line", () => {
    const planted = read("timeline.json").records.find((r: any) => r.source.file === NIGHT && r.source.line === 21);
    expect(typeof planted.stage).toBe("string");
    for (const name of names) {
      const text = fs.readFileSync(path.join(root, "evidence", name), "utf8");
      expect(text).not.toContain("someone");
      expect(text).not.toContain("ghp_abcdef");
      expect(text).not.toContain("jane.doe");
    }
    expect(read("summary.json").summary.unreadableLines).toBe(1);
  });
});
