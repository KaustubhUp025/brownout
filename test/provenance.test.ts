// The Guard's two-key receipt, and what is read from GitHub after it.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runVerifierWorkflow } from "../src/crew/verifierWorkflow.js";
import type { CheckRun } from "../src/github/gh.js";
import { readProvenance, runProvenanceCommand } from "../src/guard/provenance.js";
import { GuardRecord, diffSha256, runGuard } from "../src/guard/run.js";
import type { DiffFile } from "../src/guard/types.js";
import { CheckpointStore } from "../src/store/checkpointStore.js";
import type { FakeGitHubClient } from "./fakes/FakeGitHubClient.js";
import {
  BASE_SHA,
  FAST_VERIFY,
  FIX_PR,
  FIX_SHA,
  REPO,
  fakeSonar,
  fixGitHub,
  scriptRuns,
  writeInputs
} from "./fakes/verifierScenario.js";

const READY = "ready/ubuntu-26.04";
const MERGE_SHA = "c".repeat(40);

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "brownout-provenance-"));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  const runKey = `verify-v1-KaustubhUp025-keep-a-changelog-${FIX_SHA}-ubuntu-24.04--ubuntu-26.04`;
  fs.rmSync(path.join(".brownout-state", runKey), { recursive: true, force: true });
  process.exitCode = 0;
  vi.restoreAllMocks();
});

const file = (name: string, headContent: string, headMode = "100644"): DiffFile => ({
  path: name,
  status: "modified",
  additions: 1,
  deletions: 1,
  baseContent: "old",
  headContent,
  baseMode: "100644",
  headMode
});

const hashOf = (files: DiffFile[]) => diffSha256({ files, truncated: false });

async function guardOf(base: string) {
  const gh = fixGitHub();
  gh.prs.get(FIX_PR)!.base = { ref: base, sha: BASE_SHA };
  scriptRuns(gh);
  const inputs = writeInputs(dir);
  const runsDir = path.join(dir, "runs");
  const store = new CheckpointStore({ stateDir: path.join(dir, "state") });
  const { outFile } = await runVerifierWorkflow({ ...inputs, ...FAST_VERIFY, gh, sonar: fakeSonar(), store, runsDir });
  return runGuard({ gh, verificationPath: outFile, ...inputs, runsDir, sleep: async () => {} });
}

describe("the two-key receipt", () => {
  it("hashes the diff the same in any order, and differently when content, mode or truncation changes", () => {
    const [a, b] = [file("a", "one"), file("b", "two")];

    expect(hashOf([b, a])).toBe(hashOf([a, b]));
    expect(hashOf([a, file("b", "three")])).not.toBe(hashOf([a, b]));
    expect(hashOf([a, file("b", "two", "100755")])).not.toBe(hashOf([a, b]));
    expect(diffSha256({ files: [a, b], truncated: true })).not.toBe(hashOf([a, b]));
  });

  it("carries the armed head, the gate of the verification file and the checks", async () => {
    const { record, outFile } = await guardOf(READY);

    expect(record.receipt).toEqual({
      fixSha: FIX_SHA,
      expectedHeadOid: FIX_SHA,
      baseRef: READY,
      diffSha256: expect.stringMatching(/^[0-9a-f]{64}$/),
      sonar: { projectKey: expect.any(String), gate: "OK", analysedSha: FIX_SHA, analysisDate: "2026-12-20T00:00:00Z" },
      checks: record.checks.map(({ id, status }) => ({ id, status }))
    });
    expect(JSON.parse(fs.readFileSync(outFile, "utf8")).receipt).toEqual(record.receipt);
    const ledger = fs
      .readdirSync(path.join(dir, "runs"), { recursive: true })
      .map(String)
      .filter((f) => f.endsWith("ledger.jsonl"))
      .map((f) => fs.readFileSync(path.join(dir, "runs", f), "utf8"))
      .join("");
    expect(ledger).toContain('"step":"guard.receipt"');
  });

  it("has no expected head when the fix was not armed", async () => {
    const { record } = await guardOf("main");

    expect(record.receipt).toMatchObject({ expectedHeadOid: null, baseRef: "main" });
  });
});

const sonarRun = (overrides: Partial<CheckRun> = {}): CheckRun => ({
  name: "SonarCloud Code Analysis",
  status: "completed",
  conclusion: "success",
  appId: 12526,
  ...overrides
});

const guardRecord = (): GuardRecord => ({
  repo: REPO,
  prNumber: FIX_PR,
  baseSha: BASE_SHA,
  fixSha: FIX_SHA,
  decidedAt: "2026-12-20T00:00:00Z",
  verdict: "pass",
  checks: [],
  armed: true,
  receipt: {
    fixSha: FIX_SHA,
    expectedHeadOid: FIX_SHA,
    baseRef: READY,
    diffSha256: "d".repeat(64),
    sonar: null,
    checks: []
  }
});

function mergedGitHub(): FakeGitHubClient {
  const gh = fixGitHub();
  Object.assign(gh.prs.get(FIX_PR)!, {
    state: "closed",
    merged: true,
    mergeCommitSha: MERGE_SHA,
    mergedAt: "2026-12-20T01:00:00Z",
    base: { ref: READY }
  });
  gh.checkRuns.set(FIX_SHA, [sonarRun()]);
  gh.commitStatuses.set(FIX_SHA, [{ context: "brownout/guard", state: "success", description: "ok", updatedAt: "t" }]);
  return gh;
}

describe("provenance", () => {
  it("reports everything about a merged fix", async () => {
    const gh = mergedGitHub();

    expect(await readProvenance(gh, guardRecord())).toEqual({
      outcome: "merged",
      mergeCommit: MERGE_SHA,
      mergedAt: "2026-12-20T01:00:00Z",
      base: READY,
      headAtMerge: FIX_SHA,
      headMatches: true,
      checksAtMerge: [{ name: "SonarCloud Code Analysis", conclusion: "success", appId: 12526 }],
      statusesAtMerge: [{ context: "brownout/guard", state: "success" }],
      sonarPinned: true,
      guardGreen: true,
      forkMainUnchanged: true,
      mergeIntoReady: true
    });
    expect(gh.writes).toEqual([]);
  });

  it.each([
    ["another app", { appId: 1 }],
    ["a failure", { conclusion: "failure" }]
  ])("does not count a SonarQube check from %s", async (_name, overrides) => {
    const gh = mergedGitHub();
    gh.checkRuns.set(FIX_SHA, [sonarRun(overrides)]);

    expect(await readProvenance(gh, guardRecord())).toMatchObject({ sonarPinned: false });
  });

  it("sees a different merged head and a moved default branch", async () => {
    const gh = mergedGitHub();
    gh.prs.get(FIX_PR)!.head.sha = "e".repeat(40);
    gh.refs.set("refs/heads/main", { ref: "refs/heads/main", object: { sha: MERGE_SHA, type: "commit" } });

    expect(await readProvenance(gh, guardRecord())).toMatchObject({ headMatches: false, forkMainUnchanged: false });
  });

  const unreadable = async (): Promise<never> => {
    throw new Error("HTTP 502");
  };

  it.each<[string, (gh: FakeGitHubClient, record: GuardRecord) => void, Record<string, unknown>]>([
    ["a merge into the default branch", (gh) => (gh.prs.get(FIX_PR)!.base = { ref: "main" }), { mergeIntoReady: false }],
    ["a merge without brownout/guard success", (gh) => gh.commitStatuses.delete(FIX_SHA), { guardGreen: false }],
    ["a receipt that armed no head", (_gh, record) => (record.receipt!.expectedHeadOid = null), { headMatches: false }],
    ["check runs that cannot be read", (gh) => (gh.listCheckRuns = unreadable), { outcome: "unknown" }],
    ["a default branch that cannot be resolved", (gh) => (gh.resolveRef = unreadable), { outcome: "unknown" }]
  ])("flags %s", async (_name, change, expected) => {
    const gh = mergedGitHub();
    const record = guardRecord();
    change(gh, record);

    expect(await readProvenance(gh, record)).toMatchObject(expected);
  });

  it("gives closed, waiting and unknown, and never throws", async () => {
    const gh = fixGitHub();
    gh.prs.get(FIX_PR)!.autoMerge = true;
    expect(await readProvenance(gh, guardRecord())).toEqual({ outcome: "waiting", autoMerge: true });

    Object.assign(gh.prs.get(FIX_PR)!, { state: "closed", closedAt: "2026-12-20T02:00:00Z" });
    expect(await readProvenance(gh, guardRecord())).toEqual({ outcome: "closed", closedAt: "2026-12-20T02:00:00Z" });

    gh.prs.clear();
    const unknown = await readProvenance(gh, guardRecord());
    expect(unknown).toEqual({ outcome: "unknown", reason: expect.stringContaining("HTTP 404") });
  });

  it.each([
    ["merged", 0],
    ["waiting", 4],
    ["closed", 5],
    ["unknown", 6]
  ])("the command prints a %s fix and exits %i", async (outcome, code) => {
    const gh = outcome === "merged" ? mergedGitHub() : fixGitHub();
    if (outcome === "closed") gh.prs.get(FIX_PR)!.state = "closed";
    if (outcome === "unknown") gh.prs.clear();
    const guardFile = path.join(dir, "guard.json");
    fs.writeFileSync(guardFile, JSON.stringify(guardRecord()), "utf8");
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    await runProvenanceCommand(guardFile, gh, path.join(dir, "runs"));

    expect(process.exitCode).toBe(code);
    expect(String(log.mock.calls[0][0])).toContain(outcome);
    const day = new Date().toISOString().slice(0, 10);
    expect(fs.readFileSync(path.join(dir, "runs", day, "ledger.jsonl"), "utf8")).toContain("guard.provenance");
  });
});
