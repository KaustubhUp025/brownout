// Missing evidence blocks: a failed GitHub request is never fixture content or an empty result.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { extractLogExcerpt } from "../src/canary/canary.js";
import { runCanaryWorkflow } from "../src/crew/canaryWorkflow.js";
import { matchSignatures } from "../src/diagnoser/signatures.js";
import { GhCliClient, GhExec, isConnectionLost } from "../src/github/gh.js";
import { CheckpointStore } from "../src/store/checkpointStore.js";
import { Ledger } from "../src/store/ledger.js";
import { CommandTimeoutError } from "../src/util/exec.js";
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

describe("GhCliClient job logs with terminal sequences", () => {
  const REFUSAL = "the response contains terminal escape sequences; pass --allow-escape-sequences to output it anyway";
  const FLAG = "--allow-escape-sequences";

  /** Answers each call with the next reply; an Error is what gh wrote to stderr before it failed. */
  function scripted(...replies: Array<string | Error>): { client: GhCliClient; calls: string[][] } {
    const calls: string[][] = [];
    const exec: GhExec = async (_bin, args) => {
      calls.push(args);
      const next = replies[calls.length - 1];
      if (typeof next !== "string") {
        throw Object.assign(new Error("Command failed: gh api"), { stderr: next.message, stdout: "" });
      }
      return { stdout: next, stderr: "" };
    };
    return { client: new GhCliClient(undefined, exec), calls };
  }

  it("calls once more with the flag after the refusal", async () => {
    const { client, calls } = scripted(new Error(REFUSAL), "Error");
    await expect(client.getJobLog(REPO, 1)).resolves.toBe("Error");
    expect(calls).toHaveLength(2);
    expect(calls[0]).not.toContain(FLAG);
    expect(calls[1]).toEqual([...calls[0], FLAG]);
  });

  it("gives an older gh no new flag", async () => {
    const { client, calls } = scripted("Error");
    await expect(client.getJobLog(REPO, 1)).resolves.toBe("Error");
    expect(calls).toHaveLength(1);
    expect(calls[0]).not.toContain(FLAG);
  });

  it("does not retry another error", async () => {
    const { client, calls } = scripted(new Error("gh: Forbidden (HTTP 403)"), "Error");
    await expect(client.getJobLog(REPO, 1)).rejects.toThrow("Command failed");
    expect(calls).toHaveLength(1);
  });

  it("removes colour codes, so that a coloured log gives the signature match", async () => {
    const coloured =
      "\u001b[31mError\u001b[0m: \u001b[1;36mPlaywright\u001b[0m does not support \u001b[33mchromium\u001b[0m on ubuntu26.04-x64";
    const { client } = scripted(new Error(REFUSAL), coloured);

    const excerpt = extractLogExcerpt(await client.getJobLog(REPO, 1));

    expect(excerpt).toBe("Error: Playwright does not support chromium on ubuntu26.04-x64");
    expect(matchSignatures(excerpt)?.signatureId).toBe("playwright-unsupported-os");
  });
});

describe("GhCliClient lost connection", () => {
  /** gh's own text for a failed name lookup. */
  const LOST = "error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com";
  const PR = { number: 7, html_url: "u", state: "open", draft: false, head: { sha: "a" }, base: { sha: "b", ref: "main" }, node_id: "N7" };

  /** Every distinct request fails `lostTimes` times with `stderr`, then is answered. `sent` lists the answered ones. */
  function flaky(lostTimes: number, stderr = LOST, failure: Error = new Error("Command failed: gh api")) {
    const tries = new Map<string, number>();
    const sent: string[] = [];
    const waits: number[] = [];
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "brownout-gh-"));
    const ledger = new Ledger({ runId: "gh", runsDir: dir });
    const exec: GhExec = async (_bin, args, input) => {
      const key = `${args[1]} ${input ?? ""}`;
      const n = (tries.get(key) ?? 0) + 1;
      tries.set(key, n);
      if (n <= lostTimes) throw Object.assign(failure, { stderr, stdout: "" });
      sent.push(key);
      if (args[1].endsWith(`/repos/${REPO}`)) return reply({ default_branch: "main" });
      return reply(args[1].includes("/pulls/") ? PR : {});
    };
    const client = new GhCliClient(ledger, exec, async (ms) => void waits.push(ms));
    const events = () => ledger.read().map((r) => `${r.step}/${r.event}`);
    return { client, sent, waits, events, ledger, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
  }

  it("waits 5 and 10 seconds and sends a read once after two lost connections", async () => {
    const gh = flaky(2);
    await expect(gh.client.getDefaultBranch(REPO)).resolves.toBeDefined();
    expect(gh.sent).toHaveLength(1);
    expect(gh.waits).toEqual([5_000, 10_000]);
    expect(gh.events()).toEqual(["gh_client/connection_lost", "gh_client/connection_back"]);
    expect(gh.ledger.read()[1].data).toEqual({ waitedSeconds: 15 });
    gh.cleanup();
  });

  it("waits 5 and 10 seconds and sends a write once after two lost connections", async () => {
    const gh = flaky(2);
    await gh.client.createIssueComment(REPO, 1, "hi");
    expect(gh.sent).toHaveLength(1);
    expect(gh.waits).toEqual([5_000, 10_000]);
    expect(gh.events()).toEqual(["gh_client/connection_lost", "gh_client/connection_back"]);
    gh.cleanup();
  });

  it("takes effect once for enableAutoMerge and createCommitStatus after a lost connection", async () => {
    const gh = flaky(2);
    await gh.client.enableAutoMerge(REPO, 7, "a".repeat(40));
    await gh.client.createCommitStatus(REPO, "a".repeat(40), { state: "success", context: "brownout/guard", description: "d", targetUrl: "u" });
    const writes = gh.sent.filter((key) => key.includes("{"));
    expect(writes.filter((key) => key.includes("enablePullRequestAutoMerge"))).toHaveLength(1);
    expect(writes.filter((key) => key.includes("brownout/guard"))).toHaveLength(1);
    expect(writes).toHaveLength(2);
    gh.cleanup();
  });

  it("throws the original error after 5 minutes without a connection", async () => {
    const original = new Error("Command failed: gh api");
    const gh = flaky(Infinity, LOST, original);
    await expect(gh.client.getDefaultBranch(REPO)).rejects.toBe(original);
    expect(gh.waits.slice(0, 4)).toEqual([5_000, 10_000, 20_000, 30_000]);
    expect(gh.waits.slice(3).every((ms) => ms <= 30_000)).toBe(true);
    expect(gh.waits.reduce((a, b) => a + b, 0)).toBe(5 * 60_000);
    expect(gh.sent).toEqual([]);
    expect(gh.events()).toEqual(["gh_client/connection_lost"]);
    gh.cleanup();
  });

  it.each([
    ["ECONNRESET", "read tcp 1.2.3.4:443: ECONNRESET", 3, [500, 1000]],
    ["HTTP 502", "gh: Server Error (HTTP 502)", 3, [500, 1000]],
    ["a response body that mentions it", '{"message":"error connecting to the database"}\ngh: Forbidden (HTTP 403)', 1, []],
    ["another error that mentions it", "gh: Forbidden (HTTP 403): error connecting to github.com", 1, []]
  ])("treats a POST that ends with %s as before", async (_name, stderr, tries, waits) => {
    const gh = flaky(Infinity, stderr);
    await expect(gh.client.createIssueComment(REPO, 1, "hi")).rejects.toThrow("Command failed");
    expect(gh.waits).toEqual(waits);
    expect(gh.events()).toEqual([]);
    const again = flaky(tries - 1, stderr);
    await again.client.createIssueComment(REPO, 1, "hi");
    expect(again.sent).toHaveLength(1);
    gh.cleanup();
    again.cleanup();
  });

  it("does not repeat a POST that timed out, and does not take a timeout for a lost connection", async () => {
    const timeout = new CommandTimeoutError("gh", 120_000);
    const gh = flaky(Infinity, LOST, timeout);
    await expect(gh.client.createIssueComment(REPO, 1, "hi")).rejects.toBe(timeout);
    expect(gh.waits).toEqual([]);
    gh.cleanup();
  });

  it("recognises only a line that starts with the words", () => {
    expect(isConnectionLost(LOST)).toBe(true);
    expect(isConnectionLost(`Command failed: gh api\n${LOST}`)).toBe(true);
    expect(isConnectionLost("gh: error connecting to api.github.com")).toBe(false);
    expect(isConnectionLost('{"message":"error connecting to x"}')).toBe(false);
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
