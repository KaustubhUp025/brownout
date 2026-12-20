import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runVerifierWorkflow } from "../src/crew/verifierWorkflow.js";
import { RECEIPT_MARKER, postReceipt, renderTable, runGuard } from "../src/guard/run.js";
import { CheckpointStore } from "../src/store/checkpointStore.js";
import { SonarCloudClient, waitForGate } from "../src/verifier/sonar.js";
import { FakeGitHubClient } from "./fakes/FakeGitHubClient.js";
import { FAST_VERIFY, FIX_PR, FIX_SHA, fakeSonar, fixGitHub, scriptRuns, writeInputs } from "./fakes/verifierScenario.js";

let dir: string;
let inputs: { migrationPath: string; canaryPath: string };

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "brownout-verify-"));
  inputs = writeInputs(dir);
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  // Failed jobs leave log excerpts under the working directory, keyed by the made-up fix SHA.
  const runKey = `verify-v1-KaustubhUp025-keep-a-changelog-${FIX_SHA}-ubuntu-24.04--ubuntu-26.04`;
  fs.rmSync(path.join(".brownout-state", runKey), { recursive: true, force: true });
});

function verify(gh: FakeGitHubClient, overrides: Partial<Parameters<typeof runVerifierWorkflow>[0]> = {}) {
  return runVerifierWorkflow({
    migrationPath: inputs.migrationPath,
    ...FAST_VERIFY,
    gh,
    sonar: fakeSonar(),
    store: new CheckpointStore({ stateDir: path.join(dir, "state") }),
    runsDir: path.join(dir, "runs"),
    ...overrides
  });
}

const guard = (gh: FakeGitHubClient, verificationPath: string) =>
  runGuard({ gh, verificationPath, ...inputs, runsDir: path.join(dir, "runs") });

function writtenFiles(prefix: string): string[] {
  const runs = path.join(dir, "runs");
  return fs.readdirSync(runs, { recursive: true }).map(String).filter((f) => path.basename(f).startsWith(prefix));
}

describe("verifier", () => {
  it("runs both images on the fix SHA, changes only runs-on and records the evidence", async () => {
    const gh = fixGitHub();
    scriptRuns(gh);

    const { result, outFile } = await verify(gh);

    expect(path.basename(outFile)).toBe("verification-KaustubhUp025-keep-a-changelog-bbbbbbb.json");
    expect(JSON.parse(fs.readFileSync(outFile, "utf8"))).toEqual(JSON.parse(JSON.stringify(result)));
    expect(result.fixSha).toBe(FIX_SHA);
    expect(result.gate).toMatchObject({ status: "OK", analysedSha: FIX_SHA });
    expect(result.commits.old.branch).toBe("tm/verify/bbbbbbb/ubuntu-24.04");
    expect(result.commits.new.branch).toBe("tm/verify/bbbbbbb/ubuntu-26.04");
    for (const lane of ["old", "new"] as const) {
      expect(result.jobs[lane].map((j) => j.name)).toEqual(["test", "axe"]);
      const comparison = await gh.compareCommits("r", FIX_SHA, result.commits[lane].sha);
      expect(comparison.files.map((f) => f.filename)).toEqual([".github/workflows/ci.yml"]);
      expect(gh.commits.get(result.commits[lane].sha)?.parents).toEqual([{ sha: FIX_SHA }]);
    }
    expect(gh.prs.size).toBe(3);
  });

  it("records a failure on the new image, and the guard blocks it", async () => {
    const gh = fixGitHub();
    scriptRuns(gh, { new: { axe: "failure" } });

    const { result, outFile } = await verify(gh);
    const { record } = await guard(gh, outFile);

    expect(result.jobs.new.find((j) => j.name === "axe")?.conclusion).toBe("failure");
    expect(record.verdict).toBe("block");
    expect(record.checks.filter((c) => c.status === "block").map((c) => c.id)).toEqual([
      "runs",
      "jobs_success",
      "regression_fixed"
    ]);
  });

  it("fails and writes nothing when a run never finishes", async () => {
    const gh = fixGitHub();
    scriptRuns(gh, { new: { status: "in_progress" } });

    await expect(verify(gh)).rejects.toThrow(/waiting for workflow runs to complete/);
    expect(writtenFiles("verification-")).toEqual([]);
  });

  it("fails on a GitHub error during collection, then resumes without new PRs", async () => {
    const gh = fixGitHub();
    scriptRuns(gh);
    const getRunJobs = gh.getRunJobs.bind(gh);
    gh.getRunJobs = async () => {
      throw new Error("HTTP 502: jobs");
    };

    await expect(verify(gh)).rejects.toThrow("HTTP 502");
    expect(writtenFiles("verification-")).toEqual([]);

    gh.getRunJobs = getRunJobs;
    const { result } = await verify(gh);
    expect(result.jobs.new).toHaveLength(2);
    expect(gh.prs.size).toBe(3);
  });

  it("waits for a SonarQube analysis of the fix SHA and fails at the deadline", async () => {
    const gh = fixGitHub();
    scriptRuns(gh);

    await expect(verify(gh, { sonar: fakeSonar("c".repeat(40)) })).rejects.toThrow(/Timed out waiting for a SonarQube/);
    expect(writtenFiles("verification-")).toEqual([]);
  });

  it("refuses a fix PR whose base does not match the migration", async () => {
    const gh = fixGitHub();
    gh.prs.get(FIX_PR)!.base = { ref: "main", sha: "d".repeat(40) };

    await expect(verify(gh)).rejects.toThrow("does not match the migration base");
    expect(gh.prs.size).toBe(1);
  });

  it("refuses to reuse a verification branch that changes more than runs-on", async () => {
    const gh = fixGitHub();
    const planted = "e".repeat(40);
    gh.setCommit(planted, FIX_SHA, { "package.json": "{}" });
    await gh.createRef("r", "tm/verify/bbbbbbb/ubuntu-26.04", planted);

    await expect(verify(gh)).rejects.toThrow("changes more than runs-on");
  });

  it("resumes after SIGKILL without opening duplicate PRs", async () => {
    const script = fileURLToPath(new URL("./fixtures/runVerifierChild.ts", import.meta.url));
    const runId = path.basename(dir).replace("brownout-verify-", "");
    const child = spawn(process.execPath, ["--import", "tsx", script, runId], { stdio: "pipe" });
    let logs = "";
    child.stdout?.on("data", (d) => { logs += d.toString(); });
    child.stderr?.on("data", (d) => { logs += d.toString(); });

    const childDir = path.join(os.tmpdir(), `brownout-verify-${runId}`);
    const marker = path.join(childDir, "github.json");
    const start = Date.now();
    while (!fs.existsSync(marker)) {
      if (Date.now() - start > 15000) {
        child.kill("SIGKILL");
        throw new Error(`Child never reached the await step. Logs: ${logs}`);
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    child.kill("SIGKILL");
    await new Promise((r) => setTimeout(r, 200));

    // Rebuild the GitHub state the killed process left behind.
    const saved = JSON.parse(fs.readFileSync(marker, "utf8"));
    const gh = fixGitHub();
    for (const [ref, value] of saved.refs) gh.refs.set(ref, value);
    for (const [sha, commit] of saved.commits) gh.commits.set(sha, commit);
    for (const [sha, files] of saved.commitFiles) gh.commitFiles.set(sha, new Map(files));
    for (const [number, pr] of saved.prs) gh.prs.set(number, pr);
    scriptRuns(gh);
    let created = 0;
    gh.createDraftPr = async () => {
      created++;
      throw new Error("duplicate PR");
    };

    const { result } = await verify(gh);

    expect(created).toBe(0);
    expect(gh.prs.size).toBe(3);
    expect(result.jobs.new).toHaveLength(2);
  }, 30000);
});

describe("guard command", () => {
  it("passes a real forward bump and posts one receipt that later runs update", async () => {
    const gh = fixGitHub();
    scriptRuns(gh);
    const { outFile } = await verify(gh);

    const first = await guard(gh, outFile);
    expect(renderTable(first.record)).toContain("Verdict: PASS");
    expect(path.basename(first.outFile)).toBe("guard-KaustubhUp025-keep-a-changelog-bbbbbbb.json");
    expect(gh.comments.get(FIX_PR)).toBeUndefined();

    await postReceipt(gh, first.record);
    gh.prs.get(FIX_PR)!.head.sha = "f".repeat(40);
    const second = await guard(gh, outFile);
    await postReceipt(gh, second.record);

    expect(second.record.verdict).toBe("block");
    const comments = gh.comments.get(FIX_PR)!;
    expect(comments).toHaveLength(1);
    expect(comments[0].body.startsWith(RECEIPT_MARKER)).toBe(true);
    expect(comments[0].body).toContain("BLOCK");
  });

  it("does not overwrite another account's comment that carries the marker", async () => {
    const gh = fixGitHub();
    scriptRuns(gh);
    const { record } = await guard(gh, (await verify(gh)).outFile);
    gh.comments.set(FIX_PR, [{ id: 99, author: "someone-else", body: `${RECEIPT_MARKER}\nfake` }]);

    await postReceipt(gh, record);

    expect(gh.comments.get(FIX_PR)).toHaveLength(2);
    expect(gh.comments.get(FIX_PR)![0].body).toBe(`${RECEIPT_MARKER}\nfake`);
  });
});

describe("SonarCloudClient", () => {
  const analysis = { pullRequests: [{ key: "1", commit: { sha: FIX_SHA }, analysisDate: "d" }] };
  const wait = (fetchFn: () => Promise<Response>) =>
    waitForGate({
      sonar: new SonarCloudClient("t", "https://sonar.invalid", fetchFn),
      projectKey: "key",
      prNumber: 1,
      fixSha: FIX_SHA,
      timeoutMs: 500,
      pollIntervalMs: 1
    });

  it("keeps polling through passing problems, then reads the gate", async () => {
    const problems: Array<number | Error> = [new TypeError("fetch failed"), new DOMException("slow", "TimeoutError"), 429, 503, 404];
    const gate = await wait(async () => {
      const next = problems.shift();
      if (next instanceof Error) throw next;
      if (next) return new Response("", { status: next });
      return Response.json({ ...analysis, projectStatus: { status: "OK" } });
    });

    expect(gate.status).toBe("OK");
  });

  it("names the last problem at the deadline and fails at once on 401 and 403", async () => {
    await expect(wait(async () => new Response("", { status: 502 }))).rejects.toThrow(/Timed out.*HTTP 502/);
    for (const status of [401, 403]) {
      await expect(wait(async () => new Response("", { status }))).rejects.toThrow(new RegExp(`^SonarQube request failed with HTTP ${status}`));
    }
  });

  it("never puts the token in the URL or in an error", async () => {
    let requested = "";
    const client = new SonarCloudClient("secret-token", "https://sonar.invalid", async (url) => {
      requested = String(url);
      return new Response("denied secret-token", { status: 401 });
    });

    const error = await client.getGateStatus("key", 1).catch((e: Error) => e);

    expect(requested).not.toContain("secret-token");
    expect(String(error)).toContain("HTTP 401");
    expect(String(error)).not.toContain("secret-token");
  });
});
