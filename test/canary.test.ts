import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { classifyVerdict, extractLogExcerpt } from "../src/canary/canary.js";
import { rewriteRunsOn } from "../src/canary/rewriteRunsOn.js";
import { assertRepoAllowed, isRepoAllowed } from "../src/config.js";
import { createCanaryTools } from "../src/crew/canaryWorkflow.js";
import { WorkflowRun } from "../src/github/gh.js";
import { FakeGitHubClient } from "./fakes/FakeGitHubClient.js";
import { CheckpointStore } from "../src/store/checkpointStore.js";
import { Ledger } from "../src/store/ledger.js";

describe("rewriteRunsOn", () => {
  it("rewrites runs-on in keep-a-changelog-ci.yml with exact diff", () => {
    const fixturePath = path.join(__dirname, "fixtures/keep-a-changelog-ci.yml");
    const originalYaml = fs.readFileSync(fixturePath, "utf8");

    const result = rewriteRunsOn(originalYaml, "ubuntu-24.04", "ubuntu-26.04");

    expect(result.rewrittenJobs).toEqual(["test", "axe"]);
    expect(result.skippedJobs).toEqual([]);

    // Compare line by line diff
    const origLines = originalYaml.split(/\r?\n/);
    const newLines = result.content.split(/\r?\n/);

    expect(origLines.length).toBe(newLines.length);

    const changedLines: Array<{ lineNum: number; orig: string; new: string }> = [];
    for (let i = 0; i < Math.max(origLines.length, newLines.length); i++) {
      if (origLines[i] !== newLines[i]) {
        changedLines.push({ lineNum: i + 1, orig: origLines[i] ?? "<EOF>", new: newLines[i] ?? "<EOF>" });
      }
    }
    if (changedLines.length !== 2) {
      console.log("Changed lines:", JSON.stringify(changedLines, null, 2));
    }

    // Must be EXACTLY two lines changed:
    // test job's runs-on line and axe job's runs-on line
    expect(changedLines).toHaveLength(2);
    expect(changedLines[0].orig.trim()).toBe("runs-on: ubuntu-latest");
    expect(changedLines[0].new.trim()).toBe("runs-on: ubuntu-26.04");

    expect(changedLines[1].orig.trim()).toBe("runs-on: ubuntu-latest");
    expect(changedLines[1].new.trim()).toBe("runs-on: ubuntu-26.04");
  });

  it("skips jobs with unresolved expression in runs-on", () => {
    const yaml = `
name: Matrix Workflow
jobs:
  matrix-job:
    runs-on: \${{ matrix.os }}
  static-job:
    runs-on: ubuntu-latest
`;
    const result = rewriteRunsOn(yaml, "ubuntu-24.04", "ubuntu-26.04");
    expect(result.rewrittenJobs).toEqual(["static-job"]);
    expect(result.skippedJobs).toHaveLength(1);
    expect(result.skippedJobs[0].job).toBe("matrix-job");
    expect(result.skippedJobs[0].reason).toBe("unresolved expression");
  });
});

describe("Allowlist Refusal", () => {
  it("allows configured targets in brownout.config.json", () => {
    expect(isRepoAllowed("KaustubhUp025/keep-a-changelog")).toBe(true);
    expect(() => assertRepoAllowed("KaustubhUp025/keep-a-changelog")).not.toThrow();
  });

  it("allows environment variable targets", () => {
    process.env.BROWNOUT_TARGETS = "my-org/my-repo, another-org/another-repo";
    expect(isRepoAllowed("my-org/my-repo")).toBe(true);
    expect(isRepoAllowed("another-org/another-repo")).toBe(true);
    delete process.env.BROWNOUT_TARGETS;
  });

  it("refuses unlisted repos and writes to ledger", () => {
    const tmpDir = path.join(os.tmpdir(), `brownout-allow-test-${Date.now()}`);
    const ledger = new Ledger({ runId: "allow-test-1", runsDir: tmpDir });

    const unallowedRepo = "unauthorized-org/malicious-repo";
    expect(isRepoAllowed(unallowedRepo)).toBe(false);

    expect(() => assertRepoAllowed(unallowedRepo, ledger)).toThrow(
      "Repository 'unauthorized-org/malicious-repo' is not in the target allowlist."
    );

    const records = ledger.read();
    const refused = records.find((r) => r.step === "allowlist" && r.event === "refused");
    expect(refused).toBeDefined();
    expect(refused?.data.repo).toBe(unallowedRepo);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});

describe("Verdict Classification Table", () => {
  it("classifies environment-regression correctly", () => {
    expect(classifyVerdict("success", "failure")).toBe("environment-regression");
  });

  it("classifies both-fail correctly", () => {
    expect(classifyVerdict("failure", "failure")).toBe("both-fail");
  });

  it("classifies pass correctly", () => {
    expect(classifyVerdict("success", "success")).toBe("pass");
  });

  it("classifies canary-only-pass correctly", () => {
    expect(classifyVerdict("failure", "success")).toBe("canary-only-pass");
  });

  it("classifies incomplete for cancelled or timed_out or missing conclusions", () => {
    expect(classifyVerdict("cancelled", "success")).toBe("incomplete");
    expect(classifyVerdict("success", "timed_out")).toBe("incomplete");
    expect(classifyVerdict(null, "success")).toBe("incomplete");
    expect(classifyVerdict("success", null)).toBe("incomplete");
  });

  it("classifies missing-in-canary and missing-in-control correctly", () => {
    expect(classifyVerdict("success", null, true, false)).toBe("missing-in-canary");
    expect(classifyVerdict(null, "success", false, true)).toBe("missing-in-control");
  });
});

describe("Log Excerpt Sanitization", () => {
  it("extracts and sanitizes the last 60 lines of a log", () => {
    const rawLines: string[] = [];
    for (let i = 1; i <= 100; i++) {
      rawLines.push(`Line ${i}: \u001b[31mError detail ${i}\u0000`);
    }
    const rawLog = rawLines.join("\n");
    const excerpt = extractLogExcerpt(rawLog);

    const excerptLines = excerpt.split("\n");
    expect(excerptLines.length).toBe(60);
    expect(excerptLines[0]).toBe("Line 41: ?[31mError detail 41?");
    expect(excerptLines[59]).toBe("Line 100: ?[31mError detail 100?");
  });
});

describe("Log excerpt ending at the error", () => {
  const ERROR = "##[error]Process completed with exit code 127.";

  it("keeps the tsc error of a kiwi-js-like log, with the step named Build", () => {
    const log = [
      "##[group]Runner Image Provisioner",
      "Build Date: 2026-12-07T12:11:09Z",
      "##[endgroup]",
      "##[group]Run tsc -p .",
      "tsc -p .",
      "##[endgroup]",
      "/home/runner/work/_temp/abc.sh: line 1: tsc: command not found",
      ERROR,
      "Post job cleanup.",
      "##[warning]Node.js 20 is deprecated."
    ].join("\n");
    const lines = extractLogExcerpt(log, "Build").split("\n");
    expect(lines[0]).toBe("##[group]Run tsc -p .");
    expect(lines.at(-1)).toBe(ERROR);
    expect(lines).toContain("/home/runner/work/_temp/abc.sh: line 1: tsc: command not found");
  });

  it("ends with the error line when the excerpt is over 8192 bytes", () => {
    const log = ["##[group]Run x", ...Array.from({ length: 55 }, (_, i) => `${i} ${"x".repeat(200)}`), ERROR, "Post job cleanup."].join("\n");
    const excerpt = extractLogExcerpt(log);
    expect(Buffer.byteLength(excerpt, "utf8")).toBeLessThanOrEqual(8192);
    expect(excerpt.endsWith(ERROR)).toBe(true);
  });

  it("ends at the last ##[error] line when none has an exit code", () => {
    const excerpt = extractLogExcerpt(["a", "##[error]first", "b", "##[error]last", "c"].join("\n"));
    expect(excerpt.split("\n").at(-1)).toBe("##[error]last");
  });

  it("behaves as before for a log without ##[error]", () => {
    const log = ["before", "Build step", "one", "two"].join("\n");
    expect(extractLogExcerpt(log, "Build step")).toBe("Build step\none\ntwo");
  });
});

describe("Idempotency: prepare_branches and open_prs", () => {
  it("running prepare_branches and open_prs twice creates one ref and one PR per lane", async () => {
    const tmpDir = path.join(os.tmpdir(), `brownout-idempotency-test-${Date.now()}`);
    const ledger = new Ledger({ runId: "idemp-test-1", runsDir: tmpDir });
    const store = new CheckpointStore({ stateDir: path.join(tmpDir, "state") });

    const repo = "KaustubhUp025/keep-a-changelog";
    const baseSha = "08d0df5c1234567890abcdef1234567890abcdef";
    const sha7 = "08d0df5";

    const gh = new FakeGitHubClient(
      {
        ".github/workflows/ci.yml":
          "name: CI\njobs:\n  test:\n    runs-on: ubuntu-latest\n"
      },
      baseSha
    );

    const tools = createCanaryTools({ gh, ledger, store });
    const prepareBranchesTool = tools.find((t) => t.name === "canary_prepare_branches")!;
    const openPrsTool = tools.find((t) => t.name === "canary_open_prs")!;

    // Call 1
    const res1 = (await prepareBranchesTool.execute({
      repo,
      baseSha,
      sha7,
      from: "ubuntu-24.04",
      to: "ubuntu-26.04"
    })) as any;

    expect(res1.lanes.canary.reused).toBe(false);
    expect(res1.lanes.control.reused).toBe(false);

    // Call 2 (idempotent re-run)
    const res2 = (await prepareBranchesTool.execute({
      repo,
      baseSha,
      sha7,
      from: "ubuntu-24.04",
      to: "ubuntu-26.04"
    })) as any;

    expect(res2.lanes.canary.reused).toBe(true);
    expect(res2.lanes.control.reused).toBe(true);

    // Check refs created in gh client: 2 total (1 canary, 1 control + 1 base main)
    expect(gh.refs.size).toBe(3);

    // Call open_prs 1
    const prRes1 = (await openPrsTool.execute({
      repo,
      baseRef: "main",
      sha7,
      from: "ubuntu-24.04",
      to: "ubuntu-26.04",
      lanes: res1.lanes
    })) as any;

    expect(prRes1.prs.canary.reused).toBe(false);
    expect(prRes1.prs.control.reused).toBe(false);

    // Call open_prs 2
    const prRes2 = (await openPrsTool.execute({
      repo,
      baseRef: "main",
      sha7,
      from: "ubuntu-24.04",
      to: "ubuntu-26.04",
      lanes: res1.lanes
    })) as any;

    expect(prRes2.prs.canary.reused).toBe(true);
    expect(prRes2.prs.control.reused).toBe(true);

    // Check PRs created in gh client: 2 total
    expect(gh.prs.size).toBe(2);

    const records = ledger.read();
    const reusedRecords = records.filter((r) => r.event === "resume.reused");
    expect(reusedRecords.length).toBeGreaterThanOrEqual(4);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});

describe("Multi-run workflow execution and verdict matching", () => {
  it("reproduces multiple runs per SHA (CSS Lint & CI checks) and classifies axe as environment-regression", async () => {
    const tmpDir = path.join(os.tmpdir(), `brownout-multirun-test-${Date.now()}`);
    const store = new CheckpointStore({ stateDir: path.join(tmpDir, "state") });

    const repo = "KaustubhUp025/keep-a-changelog";
    const baseSha = "08d0df5c1234567890abcdef1234567890abcdef";
    const canaryCommit = "canary-commit-sha-1234";
    const controlCommit = "control-commit-sha-5678";

    const gh = new FakeGitHubClient(
      {
        ".github/workflows/ci.yml": "name: CI checks\njobs:\n  test:\n    runs-on: ubuntu-latest\n  axe:\n    runs-on: ubuntu-latest\n",
        ".github/workflows/lint.yml": "name: CSS Lint\njobs:\n  stylelint:\n    runs-on: ubuntu-latest\n"
      },
      baseSha
    );

    gh.commits.set(canaryCommit, { sha: canaryCommit, tree: { sha: "t1" }, parents: [{ sha: baseSha }] });
    gh.commits.set(controlCommit, { sha: controlCommit, tree: { sha: "t2" }, parents: [{ sha: baseSha }] });
    await gh.createRef(repo, "tm/canary/08d0df5/ubuntu-26.04", canaryCommit);
    await gh.createRef(repo, "tm/control/08d0df5/ubuntu-24.04", controlCommit);

    // Multi-runs matching prompt table
    gh.addWorkflowRun({ id: 50267320903, name: "CSS Lint", head_sha: canaryCommit, status: "completed", conclusion: "success" });
    gh.addWorkflowRun({ id: 50267321227, name: "CI checks", head_sha: canaryCommit, status: "completed", conclusion: "failure" });
    gh.addWorkflowRun({ id: 50267330346, name: "CSS Lint", head_sha: controlCommit, status: "completed", conclusion: "success" });
    gh.addWorkflowRun({ id: 50267330276, name: "CI checks", head_sha: controlCommit, status: "completed", conclusion: "success" });

    gh.addJob(50267320903, { name: "stylelint", status: "completed", conclusion: "success" });
    gh.addJob(50267321227, { name: "test (3.3)", status: "completed", conclusion: "success" });
    gh.addJob(50267321227, { name: "axe", status: "completed", conclusion: "failure" });

    gh.addJob(50267330346, { name: "stylelint", status: "completed", conclusion: "success" });
    gh.addJob(50267330276, { name: "test (3.3)", status: "completed", conclusion: "success" });
    gh.addJob(50267330276, { name: "axe", status: "completed", conclusion: "success" });

    const { runCanaryWorkflow } = await import("../src/crew/canaryWorkflow.js");
    const outcome = await runCanaryWorkflow({
      repo,
      to: "ubuntu-26.04",
      from: "ubuntu-24.04",
      baseRef: "main",
      pollIntervalMs: 50,
      settleWindowMs: 100,
      timeoutMs: 10000,
      gh,
      store,
      runsDir: tmpDir
    });

    expect(outcome.status).toBe("succeeded");
    expect(outcome.result.jobs).toHaveLength(3);

    const axeJob = outcome.result.jobs.find((j) => j.name === "axe");
    expect(axeJob?.verdict).toBe("environment-regression");
    expect(axeJob?.workflowName).toBe("CI checks");

    const testJob = outcome.result.jobs.find((j) => j.name === "test (3.3)");
    expect(testJob?.verdict).toBe("pass");
    expect(testJob?.workflowName).toBe("CI checks");

    const stylelintJob = outcome.result.jobs.find((j) => j.name === "stylelint");
    expect(stylelintJob?.verdict).toBe("pass");
    expect(stylelintJob?.workflowName).toBe("CSS Lint");

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
