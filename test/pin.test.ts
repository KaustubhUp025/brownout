// `brownout pin` with a fake GitHub client: the commit, the reuse, the written file and the Guard's answer.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runPin } from "../src/crew/pinPr.js";
import { decide } from "../src/guard/decide.js";
import { renderReceipt, renderTable } from "../src/guard/run.js";
import type { DiffFile, GuardEvidence } from "../src/guard/types.js";
import { loadMigrationResult } from "../src/verifier/inputs.js";
import { FakeGitHubClient } from "./fakes/FakeGitHubClient.js";
import { BASE_SHA, REPO } from "./fakes/verifierScenario.js";

const CI =
  "name: CI\njobs:\n" +
  "  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo ubuntu-latest\n" +
  "  old:\n    runs-on: ubuntu-24.04\n" +
  "  mac:\n    runs-on: macos-latest\n" +
  "  matrix:\n    runs-on: ${{ matrix.os }}\n";
const DOCS = "name: Docs\njobs:\n  docs:\n    runs-on: [self-hosted, ubuntu-latest]\n";
const BRANCH = "brownout/pin-ubuntu-24.04-aaaaaaa";

let dir: string;
let runsDir: string;
let canaryPath: string;

function writeCanary(overrides: Record<string, unknown> = {}): void {
  const canary = { repo: REPO, baseSha: BASE_SHA, sha7: "aaaaaaa", from: "ubuntu-24.04", to: "ubuntu-26.04", jobs: [], ...overrides };
  fs.writeFileSync(canaryPath, JSON.stringify(canary), "utf8");
}

function scenario(files: Record<string, string> = { ".github/workflows/ci.yml": CI, ".github/workflows/docs.yml": DOCS }) {
  return new FakeGitHubClient(files, BASE_SHA);
}

function nothingOpened(gh: FakeGitHubClient): void {
  expect(Array.from(gh.refs.keys())).toEqual(["refs/heads/main"]);
  expect(gh.prs.size).toBe(0);
  expect(gh.blobs.size).toBe(0);
  expect(fs.existsSync(runsDir)).toBe(false);
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "brownout-pin-"));
  runsDir = path.join(dir, "runs");
  canaryPath = path.join(dir, "canary.json");
  writeCanary();
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("brownout pin", () => {
  it("changes only runs-on lines, only in workflow files, to the pinned label", async () => {
    const gh = scenario();
    const { result } = await runPin({ canaryPath, gh, runsDir });

    const head = gh.refs.get(`refs/heads/${BRANCH}`)!.object.sha;
    const comparison = await gh.compareCommits(REPO, BASE_SHA, head);
    expect(comparison.files.map((f) => f.filename).sort()).toEqual([".github/workflows/ci.yml", ".github/workflows/docs.yml"]);
    expect(result.changedFiles.sort()).toEqual([".github/workflows/ci.yml", ".github/workflows/docs.yml"]);

    for (const { filename } of comparison.files) {
      const before = (await gh.readFile(REPO, BASE_SHA, filename)).split("\n");
      const after = (await gh.readFile(REPO, head, filename)).split("\n");
      expect(after.length).toBe(before.length);
      before.forEach((line, i) => {
        if (line !== after[i]) {
          expect(line).toMatch(/runs-on:/);
          expect(after[i]).toBe(line.replace(/ubuntu-latest|ubuntu-24\.04/, "ubuntu-24.04"));
        }
      });
    }

    const ci = await gh.readFile(REPO, head, ".github/workflows/ci.yml");
    expect(ci).toContain("  test:\n    runs-on: ubuntu-24.04\n");
    expect(ci).toContain("run: echo ubuntu-latest");
    expect(ci).toContain("runs-on: macos-latest");
    expect(ci).toContain("runs-on: ${{ matrix.os }}");
    expect(await gh.readFile(REPO, head, ".github/workflows/docs.yml")).toContain("[self-hosted, ubuntu-24.04]");
  });

  it("pins to --image when given, and opens a draft PR with the agreed title", async () => {
    const gh = scenario();
    const { result } = await runPin({ canaryPath, image: "ubuntu-22.04", gh, runsDir });

    expect(result.branchName).toBe("brownout/pin-ubuntu-22.04-aaaaaaa");
    const pr = gh.prs.get(result.prNumber)!;
    expect(pr.title).toBe("[brownout] pin ubuntu-22.04 (Guard check, not a fix)");
    expect(pr.draft).toBe(true);
    expect(pr.body).toMatch(/Do not merge/);
  });

  it("opens the PR against ready/<to> when that branch exists, and against the default branch otherwise", async () => {
    const plain = scenario();
    const first = await runPin({ canaryPath, gh: plain, runsDir });
    expect(plain.prs.get(first.result.prNumber)!.base!.ref).toBe("main");

    const withReady = scenario();
    await withReady.createRef(REPO, "ready/ubuntu-26.04", BASE_SHA);
    const second = await runPin({ canaryPath, gh: withReady, runsDir: path.join(dir, "runs2") });
    expect(withReady.prs.get(second.result.prNumber)!.base!.ref).toBe("ready/ubuntu-26.04");
  });

  it("reuses the branch and PR on a second run and writes the same file", async () => {
    const gh = scenario();
    const first = await runPin({ canaryPath, gh, runsDir });
    const refs = gh.refs.size;
    const commits = gh.commits.size;
    const second = await runPin({ canaryPath, gh, runsDir });

    expect(first.reused).toBe(false);
    expect(second.reused).toBe(true);
    expect(second.outFile).toBe(first.outFile);
    expect(second.result.prNumber).toBe(first.result.prNumber);
    expect(gh.refs.size).toBe(refs);
    expect(gh.commits.size).toBe(commits);
    expect(gh.prs.size).toBe(1);
  });

  it("writes a migration file that loadMigrationResult accepts and that carries madeBy", async () => {
    const gh = scenario();
    const { outFile, result } = await runPin({ canaryPath, gh, runsDir });

    expect(path.basename(outFile)).toBe(`migration-${REPO.replace("/", "-")}-pin-aaaaaaa.json`);
    const loaded = loadMigrationResult(outFile);
    expect(loaded).toMatchObject({
      outcome: "done",
      tier: "human-review",
      to: "ubuntu-26.04",
      component: "runner-image",
      tirionCostUsdMicros: 0,
      madeBy: "brownout pin",
      prNumber: result.prNumber,
      prUrl: result.prUrl,
      branchName: BRANCH
    });
    expect(loaded.changedFiles).toHaveLength(2);
    expect(loaded.summary).toMatch(/No agent made this change/);
  });

  it("records started, branch, PR and written file in the ledger", async () => {
    await runPin({ canaryPath, gh: scenario(), runsDir });
    const day = fs.readdirSync(runsDir).find((name) => fs.existsSync(path.join(runsDir, name, "ledger.jsonl")))!;
    const lines = fs.readFileSync(path.join(runsDir, day, "ledger.jsonl"), "utf8").trim().split("\n");
    const events = lines.map((line) => JSON.parse(line)).map((r) => `${r.step}:${r.event}`);

    expect(events).toEqual(["pin:started", "prepare_branches:branch.created", "open_prs:pr.created", "write_result:completed"]);
  });

  it("refuses a repo outside the allowlist before writing or pushing anything", async () => {
    writeCanary({ repo: "someone/else" });
    const gh = scenario();

    await expect(runPin({ canaryPath, gh, runsDir })).rejects.toThrow(/allowlist/);
    nothingOpened(gh);
  });

  it.each(["Bad Label!", "-x", "ubuntu/24.04", ""])("refuses the image label '%s' before writing or pushing anything", async (image) => {
    const gh = scenario();

    await expect(runPin({ canaryPath, image, gh, runsDir })).rejects.toThrow(/Invalid runner image label/);
    nothingOpened(gh);
  });

  it("stops with an error and opens nothing when no runs-on would change", async () => {
    const gh = scenario({ ".github/workflows/ci.yml": "jobs:\n  mac:\n    runs-on: macos-latest\n" });

    await expect(runPin({ canaryPath, gh, runsDir })).rejects.toThrow(/nothing to pin/);
    expect(Array.from(gh.refs.keys())).toEqual(["refs/heads/main"]);
    expect(gh.prs.size).toBe(0);
    expect(fs.readdirSync(runsDir).flatMap((d) => fs.readdirSync(path.join(runsDir, d)))).toEqual(["ledger.jsonl"]);
  });
});

describe("the Guard on a pin commit", () => {
  async function pinEvidence(): Promise<GuardEvidence> {
    const gh = scenario();
    const { result } = await runPin({ canaryPath, gh, runsDir });
    const head = gh.refs.get(`refs/heads/${BRANCH}`)!.object.sha;
    const comparison = await gh.compareCommits(REPO, BASE_SHA, head);
    const files: DiffFile[] = [];

    for (const f of comparison.files) {
      files.push({
        path: f.filename,
        status: "modified",
        additions: f.additions,
        deletions: f.deletions,
        baseContent: await gh.readFile(REPO, BASE_SHA, f.filename),
        headContent: await gh.readFile(REPO, head, f.filename),
        baseMode: "100644",
        headMode: "100644"
      });
    }
    return {
      migration: result,
      verification: { repo: REPO, baseSha: BASE_SHA, fixSha: head, prNumber: result.prNumber, from: "ubuntu-24.04", to: "ubuntu-26.04" },
      canary: { repo: REPO, baseSha: BASE_SHA, from: "ubuntu-24.04", to: "ubuntu-26.04", jobs: [] },
      pr: { state: "open", headSha: head, baseSha: BASE_SHA },
      diff: { mergeBaseSha: BASE_SHA, truncated: false, files },
      basePackageJson: null,
      headPackageJson: null,
      baseLockfile: null
    } as unknown as GuardEvidence;
  }

  it("blocks on no_github_changes, from the ordinary check", async () => {
    const decision = decide(await pinEvidence());

    expect(decision.verdict).toBe("block");
    expect(decision.checks.find((c) => c.id === "no_github_changes")).toMatchObject({ status: "block" });
  });

  it("shows madeBy in the table and the receipt", async () => {
    const evidence = await pinEvidence();
    const record = {
      repo: REPO,
      prNumber: evidence.migration.prNumber,
      baseSha: BASE_SHA,
      fixSha: "b".repeat(40),
      decidedAt: "2026-01-01T00:00:00.000Z",
      madeBy: evidence.migration.madeBy,
      ...decide(evidence)
    };

    expect(renderTable(record)).toContain("Made by: brownout pin");
    expect(renderReceipt(record)).toContain("Migration made by: brownout pin");
    expect(renderTable({ ...record, madeBy: undefined })).not.toContain("Made by");
  });
});
