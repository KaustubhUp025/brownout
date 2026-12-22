import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { SavedRunsData, resumeCanaryWorkflow } from "../src/crew/canaryWorkflow.js";
import { FakeGitHubClient } from "./fakes/FakeGitHubClient.js";
import { CheckpointStore } from "../src/store/checkpointStore.js";
import { Ledger } from "../src/store/ledger.js";

function readEffects(dir: string): Array<{ op: string; ts: number; details?: unknown }> {
  const effectsFile = path.join(dir, "effects.jsonl");
  if (!fs.existsSync(effectsFile)) return [];
  const lines = fs.readFileSync(effectsFile, "utf8").trim().split("\n");
  return lines.filter(Boolean).map((line) => JSON.parse(line));
}

describe("Pull-the-plug Canary Workflow Crash & Resume", () => {
  it("resumes canary polling after SIGKILL without creating duplicate branches, PRs or run IDs", async () => {
    const runId = `canary-crash-${Date.now()}`;
    const testDir = path.join(os.tmpdir(), `brownout-test-${runId}`);
    const stateDir = path.join(testDir, "state");
    const runsDir = path.join(testDir, "runs");
    fs.mkdirSync(testDir, { recursive: true });

    const childScript = fileURLToPath(new URL("./fixtures/runCanaryChild.ts", import.meta.url));
    const child = spawn(process.execPath, ["--import", "tsx", childScript, runId, "--hang"], {
      stdio: "pipe"
    });

    let childLogs = "";
    child.stdout?.on("data", (d) => { childLogs += d.toString(); });
    child.stderr?.on("data", (d) => { childLogs += d.toString(); });

    // Wait until child process reaches await_runs polling
    console.log("Waiting for child process...");
    const start = Date.now();
    while (true) {
      const effects = readEffects(testDir);
      if (effects.some((e) => e.op === "await_runs_polling_started")) {
        break;
      }
      if (Date.now() - start > 15000) {
        child.kill("SIGKILL");
        throw new Error(`Timed out waiting for child process to reach await_runs_polling_started. Logs: ${childLogs}`);
      }
      await new Promise((r) => setTimeout(r, 50));
    }

    child.kill("SIGKILL");
    await new Promise((r) => setTimeout(r, 200));

    const repo = "KaustubhUp025/keep-a-changelog";
    const baseSha = "08d0df5c1234567890abcdef1234567890abcdef";
    const runKey = `canary:v2:${repo}:08d0df5:ubuntu-24.04->ubuntu-26.04`;

    const store = new CheckpointStore({ stateDir });
    const saved = store.load(runKey);

    expect(saved).not.toBeNull();
    expect(saved?.checkpoint?.completedNodeIds).toContain("canary_open_prs");
    expect(saved?.checkpoint?.nextNodeIds).toContain("canary_await_runs");

    // Setup fake GitHub client for resume with completed runs
    const gh = new FakeGitHubClient(
      {
        ".github/workflows/ci.yml":
          "name: CI checks\njobs:\n  test:\n    runs-on: ubuntu-latest\n  axe:\n    runs-on: ubuntu-latest\n"
      },
      baseSha
    );

    // Seed the exact branches and PRs created prior to crash
    const lanes = (saved?.checkpoint?.state?.nodes?.canary_prepare_branches as any)?.content?.lanes;
    const canaryBranch = lanes.canary.branch;
    const controlBranch = lanes.control.branch;
    const canaryCommit = lanes.canary.headSha;
    const controlCommit = lanes.control.headSha;

    gh.commits.set(canaryCommit, { sha: canaryCommit, tree: { sha: "t1" }, parents: [{ sha: baseSha }] });
    gh.commits.set(controlCommit, { sha: controlCommit, tree: { sha: "t2" }, parents: [{ sha: baseSha }] });

    await gh.createRef(repo, canaryBranch, canaryCommit);
    await gh.createRef(repo, controlBranch, controlCommit);
    await gh.createDraftPr(repo, "canary pr", "body", canaryBranch, "main");
    await gh.createDraftPr(repo, "control pr", "body", controlBranch, "main");

    // Add completed runs matching both workflows
    gh.addWorkflowRun({
      id: 2001,
      name: "CSS Lint",
      head_sha: canaryCommit,
      status: "completed",
      conclusion: "success",
      event: "pull_request"
    });
    gh.addWorkflowRun({
      id: 2002,
      name: "CI checks",
      head_sha: canaryCommit,
      status: "completed",
      conclusion: "failure",
      event: "pull_request"
    });
    gh.addWorkflowRun({
      id: 2003,
      name: "CSS Lint",
      head_sha: controlCommit,
      status: "completed",
      conclusion: "success",
      event: "pull_request"
    });
    gh.addWorkflowRun({
      id: 2004,
      name: "CI checks",
      head_sha: controlCommit,
      status: "completed",
      conclusion: "success",
      event: "pull_request"
    });

    // Add jobs for each run
    gh.addJob(2001, { name: "stylelint", status: "completed", conclusion: "success" });

    gh.addJob(2002, { name: "test (3.3)", status: "completed", conclusion: "success" });
    const axeJob = gh.addJob(2002, { name: "axe", status: "completed", conclusion: "failure" });

    gh.addJob(2003, { name: "stylelint", status: "completed", conclusion: "success" });

    gh.addJob(2004, { name: "test (3.3)", status: "completed", conclusion: "success" });
    gh.addJob(2004, { name: "axe", status: "completed", conclusion: "success" });

    gh.setLog(axeJob.id, "ERROR: Playwright does not support chromium on ubuntu26.04-x64");

    const writes = [...gh.writes];
    const prCount = gh.prs.size;
    const createRef = vi.fn(async (): Promise<never> => {
      throw new Error("duplicate ref");
    });
    const createDraftPr = vi.fn(async (): Promise<never> => {
      throw new Error("duplicate PR");
    });
    Object.assign(gh, { createRef, createDraftPr });
    // A workflow dispatch would go through the raw API.
    const api = vi.spyOn(gh, "api");

    const resumeResult = await resumeCanaryWorkflow({
      runKey,
      gh,
      store,
      runsDir
    });

    expect(resumeResult.status).toBe("succeeded");
    expect(createRef).not.toHaveBeenCalled();
    expect(createDraftPr).not.toHaveBeenCalled();
    expect(api).not.toHaveBeenCalled();
    expect(gh.writes).toEqual(writes);
    expect(gh.prs.size).toBe(prCount);

    // Read ledger to verify resume evidence
    const ledger = new Ledger({ runId: runKey, runsDir });
    const records = ledger.read();
    const resumedRecord = records.find((r) => r.step === "workflow" && r.event === "resumed");
    expect(resumedRecord).toBeDefined();

    const settledRecord = records.find(
      (r) => r.step === "await_runs" && (r.event === "runs.settled" || r.event === "resume.reused")
    );
    expect(settledRecord).toBeDefined();

    fs.rmSync(testDir, { recursive: true, force: true });
  }, 25000);
});
