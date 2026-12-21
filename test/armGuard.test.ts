// The Guard's `brownout/guard` status and arming, through the real verifier and Guard with a fake GitHub client.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runVerifierWorkflow } from "../src/crew/verifierWorkflow.js";
import { runGuard } from "../src/guard/run.js";
import { CheckpointStore } from "../src/store/checkpointStore.js";
import type { FakeGitHubClient } from "./fakes/FakeGitHubClient.js";
import { FAST_VERIFY, FIX_PR, FIX_SHA, REPO, fakeSonar, fixGitHub, scriptRuns, writeInputs } from "./fakes/verifierScenario.js";

const READY = "ready/ubuntu-26.04";

let dir: string;
let inputs: { migrationPath: string; canaryPath: string };

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "brownout-arm-"));
  inputs = writeInputs(dir);
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  const runKey = `verify-v1-KaustubhUp025-keep-a-changelog-${FIX_SHA}-ubuntu-24.04--ubuntu-26.04`;
  fs.rmSync(path.join(".brownout-state", runKey), { recursive: true, force: true });
});

/** The fix PR of the scenario, with its base moved to the ready branch when `ready` is set. */
function scenario(ready: boolean): FakeGitHubClient {
  const gh = fixGitHub();
  if (ready) {
    const pr = gh.prs.get(FIX_PR)!;
    pr.base = { ref: READY, sha: "d".repeat(40) };
  }
  return gh;
}

async function guardOf(gh: FakeGitHubClient) {
  const { outFile } = await runVerifierWorkflow({
    migrationPath: inputs.migrationPath,
    ...FAST_VERIFY,
    gh,
    sonar: fakeSonar(),
    store: new CheckpointStore({ stateDir: path.join(dir, "state") }),
    runsDir: path.join(dir, "runs")
  });
  return runGuard({ gh, verificationPath: outFile, ...inputs, runsDir: path.join(dir, "runs") });
}

function ledgerText(): string {
  return fs
    .readdirSync(path.join(dir, "runs"), { recursive: true })
    .map(String)
    .filter((f) => f.endsWith("ledger.jsonl"))
    .map((f) => fs.readFileSync(path.join(dir, "runs", f), "utf8"))
    .join("\n");
}

const merges = (gh: FakeGitHubClient) => gh.writes.filter((w) => /merge/i.test(w) && !w.startsWith("enableAutoMerge"));

describe("the Guard on a pass", () => {
  it("posts success on the fix SHA and arms a ready/ base after marking the draft ready", async () => {
    const gh = scenario(true);
    scriptRuns(gh);
    const api = vi.spyOn(gh, "api");

    const { record } = await guardOf(gh);

    expect(record.verdict).toBe("pass");
    expect(gh.statuses).toEqual([
      {
        repo: REPO,
        sha: FIX_SHA,
        status: {
          context: "brownout/guard",
          state: "success",
          description: expect.stringMatching(/^.{1,139}$/),
          targetUrl: `https://github.com/${REPO}/pull/${FIX_PR}`
        }
      }
    ]);
    expect(gh.readied).toEqual([FIX_PR]);
    expect(gh.armed).toEqual([FIX_PR]);
    expect(gh.armedHeads).toEqual([FIX_SHA]);
    expect(gh.writes.indexOf(`markReadyForReview ${REPO} ${FIX_PR}`)).toBeLessThan(
      gh.writes.indexOf(`enableAutoMerge ${REPO} ${FIX_PR}`)
    );
    expect(record).toMatchObject({ armed: true, status: { context: "brownout/guard", state: "success" } });
    expect(merges(gh)).toEqual([]);
    expect(api).not.toHaveBeenCalled();
    expect(ledgerText()).toContain('"step":"guard.status"');
    expect(ledgerText()).toContain('"step":"guard.armed"');
  });

  it("posts success but never arms a PR whose base is the default branch", async () => {
    const gh = scenario(false);
    scriptRuns(gh);

    const { record } = await guardOf(gh);

    expect(gh.statuses.map((s) => s.status.state)).toEqual(["success"]);
    expect(gh.readied).toEqual([]);
    expect(gh.armed).toEqual([]);
    expect(record.armed).toBe(false);
    expect(record.notArmedReason).toMatch(/not a ready\/ branch/);
    expect(gh.prs.get(FIX_PR)!.draft).toBe(true);
    expect(merges(gh)).toEqual([]);
  });

  it("records not armed when GitHub refuses to arm, and does not merge", async () => {
    const gh = scenario(true);
    scriptRuns(gh);
    gh.enableAutoMerge = async () => {
      throw new Error("auto-merge is not allowed");
    };

    const { record } = await guardOf(gh);

    expect(record.armed).toBe(false);
    expect(record.notArmedReason).toContain("auto-merge is not allowed");
    expect(gh.statuses).toHaveLength(1);
  });
});

describe("the Guard on a block or a review", () => {
  it("posts failure on a block and arms nothing, even on a ready/ base", async () => {
    const gh = scenario(true);
    scriptRuns(gh, { new: { axe: "failure" } });

    const { record } = await guardOf(gh);

    expect(record.verdict).toBe("block");
    expect(gh.statuses).toHaveLength(1);
    expect(gh.statuses[0]).toMatchObject({ repo: REPO, sha: FIX_SHA, status: { context: "brownout/guard", state: "failure" } });
    expect(gh.statuses[0].status.description.length).toBeLessThan(140);
    expect(gh.statuses[0].status.description).toContain("jobs_success");
    expect(gh.readied).toEqual([]);
    expect(gh.armed).toEqual([]);
    expect(record.armed).toBe(false);
    expect(merges(gh)).toEqual([]);
  });

  it("posts failure on a review and arms nothing, even on a ready/ base", async () => {
    const gh = scenario(true);
    scriptRuns(gh);
    const files = gh.commitFiles.get(FIX_SHA)!;
    files.set("package.json", files.get("package.json")!.replace("1.61.0", "2.0.0"));

    const { record } = await guardOf(gh);

    expect(record.verdict).toBe("review");
    expect(gh.statuses).toHaveLength(1);
    expect(gh.statuses[0]).toMatchObject({ sha: FIX_SHA, status: { context: "brownout/guard", state: "failure" } });
    expect(gh.statuses[0].status.description).toContain("review_rules");
    expect(gh.readied).toEqual([]);
    expect(gh.armed).toEqual([]);
    expect(merges(gh)).toEqual([]);
  });
});

describe("a failure to post the status", () => {
  it("fails the Guard, arms nothing and writes no decision", async () => {
    const gh = scenario(true);
    scriptRuns(gh);
    gh.createCommitStatus = async () => {
      throw new Error("HTTP 403: status refused");
    };

    await expect(guardOf(gh)).rejects.toThrow(/status refused/);

    expect(gh.readied).toEqual([]);
    expect(gh.armed).toEqual([]);
    const written = fs.readdirSync(path.join(dir, "runs"), { recursive: true }).map(String);
    expect(written.filter((f) => path.basename(f).startsWith("guard-"))).toEqual([]);
  });
});
