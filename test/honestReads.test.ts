// Missing evidence blocks: a failed GitHub request is never fixture content or an empty result.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runCanaryWorkflow } from "../src/crew/canaryWorkflow.js";
import { GhCliClient, GhExec } from "../src/github/gh.js";
import { CheckpointStore } from "../src/store/checkpointStore.js";
import { Ledger } from "../src/store/ledger.js";
import { FakeGitHubClient } from "./fakes/FakeGitHubClient.js";

const REPO = "KaustubhUp025/keep-a-changelog";

function failing(stderr: string): { client: GhCliClient; calls: () => number } {
  let calls = 0;
  const exec: GhExec = async () => {
    calls++;
    throw Object.assign(new Error("Command failed: gh api"), { stderr, stdout: "" });
  };
  return { client: new GhCliClient(undefined, exec), calls: () => calls };
}

const reply = (body: unknown) => ({ stdout: `HTTP/2.0 200 OK\r\n\r\n${JSON.stringify(body)}`, stderr: "" });

describe("GhCliClient errors", () => {
  const requests: Array<[string, (gh: GhCliClient) => Promise<unknown>]> = [
    ["readFile", (gh) => gh.readFile(REPO, "main", ".github/workflows/ci.yml")],
    ["listWorkflowFiles", (gh) => gh.listWorkflowFiles(REPO, "main")],
    ["listWorkflowRuns", (gh) => gh.listWorkflowRuns(REPO, "a".repeat(40))],
    ["getRunJobs", (gh) => gh.getRunJobs(REPO, 1)],
    ["getJobLog", (gh) => gh.getJobLog(REPO, 1)]
  ];

  it.each(requests)("%s throws when the request fails", async (_name, request) => {
    await expect(request(failing("gh: Forbidden (HTTP 403)").client)).rejects.toThrow("Command failed");
  });

  it.each(requests.slice(0, 4))("%s throws on a 404", async (_name, request) => {
    await expect(request(failing("gh: Not Found (HTTP 404)").client)).rejects.toThrow("HTTP 404");
  });

  it("getJobLog returns an empty log only for a real 404", async () => {
    await expect(failing("gh: Not Found (HTTP 404)").client.getJobLog(REPO, 1)).resolves.toBe("");
    await expect(failing("dial tcp: host Not Found").client.getJobLog(REPO, 1)).rejects.toThrow();
  });

  it("throws a server error only after the retries", async () => {
    const { client, calls } = failing("gh: Server Error (HTTP 502)");
    await expect(client.getJobLog(REPO, 1)).rejects.toThrow();
    expect(calls()).toBe(3);
  });

  it("reads every page of a run's jobs", async () => {
    const exec: GhExec = async (_bin, args) => {
      const page = Number(/&?page=(\d+)$/.exec(args[1])?.[1]);
      const count = page === 1 ? 100 : 30;
      return reply({ total_count: 130, jobs: Array.from({ length: count }, (_, i) => ({ id: page * 1000 + i })) });
    };
    await expect(new GhCliClient(undefined, exec).getRunJobs(REPO, 1)).resolves.toHaveLength(130);
  });

  it("throws when a job list is incomplete or absent", async () => {
    const short = new GhCliClient(undefined, async () => reply({ total_count: 3, jobs: [{ id: 1 }] }));
    await expect(short.getRunJobs(REPO, 1)).rejects.toThrow("Incomplete list");

    const absent = new GhCliClient(undefined, async () => reply({ message: "odd" }));
    await expect(absent.getRunJobs(REPO, 1)).rejects.toThrow("no jobs list");
  });
});

describe("canary completion deadline", () => {
  it("fails with a clear message and records completion once", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "brownout-deadline-"));
    const gh = new FakeGitHubClient(
      { ".github/workflows/ci.yml": "name: CI\njobs:\n  test:\n    runs-on: ubuntu-latest\n" },
      "a".repeat(40)
    );
    gh.listWorkflowRuns = async (_repo, headSha) => {
      const id = Number(headSha.replace(/\D/g, ""));
      return [gh.addWorkflowRun({ id, head_sha: headSha, status: "in_progress", conclusion: null })];
    };
    const runKey = "deadline-run";

    await expect(
      runCanaryWorkflow({
        repo: REPO,
        to: "ubuntu-26.04",
        pollIntervalMs: 10,
        settleWindowMs: 20,
        timeoutMs: 300,
        gh,
        store: new CheckpointStore({ stateDir: path.join(tmpDir, "state") }),
        runKey,
        runsDir: tmpDir
      })
    ).rejects.toThrow(/Timed out after 300 ms waiting for workflow runs to complete/);

    const completed = new Ledger({ runId: runKey, runsDir: tmpDir })
      .read()
      .filter((r) => r.step === "workflow" && r.event === "completed");
    expect(completed).toHaveLength(1);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
