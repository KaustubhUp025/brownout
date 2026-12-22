// The Guard's `brownout/guard` status and arming, through the real verifier and Guard with a fake GitHub client.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runVerifierWorkflow } from "../src/crew/verifierWorkflow.js";
import { armIfPassed } from "../src/guard/arm.js";
import type { PullRequest } from "../src/github/gh.js";
import { renderTable, runGuard } from "../src/guard/run.js";
import { CheckpointStore } from "../src/store/checkpointStore.js";
import type { LedgerRecord } from "../src/store/ledger.js";
import type { FakeGitHubClient } from "./fakes/FakeGitHubClient.js";
import { FAST_VERIFY, FIX_PR, FIX_SHA, REPO, fakeSonar, fixGitHub, scriptRuns, writeInputs } from "./fakes/verifierScenario.js";

const READY = "ready/ubuntu-26.04";

let dir: string;
let inputs: { migrationPath: string; canaryPath: string };
/** Stands in for the wait between the reads that confirm arming, so no test uses a timer. */
let sleep: ReturnType<typeof vi.fn<(ms: number) => Promise<void>>>;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "brownout-arm-"));
  inputs = writeInputs(dir);
  sleep = vi.fn<(ms: number) => Promise<void>>().mockResolvedValue(undefined);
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

/** `beforeGuard` changes the client after the verification, so that only the Guard sees the change. */
async function guardOf(gh: FakeGitHubClient, beforeGuard: () => void = () => {}) {
  const { outFile } = await runVerifierWorkflow({
    migrationPath: inputs.migrationPath,
    ...FAST_VERIFY,
    gh,
    sonar: fakeSonar(),
    store: new CheckpointStore({ stateDir: path.join(dir, "state") }),
    runsDir: path.join(dir, "runs")
  });
  beforeGuard();
  return runGuard({ gh, verificationPath: outFile, ...inputs, runsDir: path.join(dir, "runs"), sleep });
}

function ledger(): LedgerRecord[] {
  return fs
    .readdirSync(path.join(dir, "runs"), { recursive: true })
    .map(String)
    .filter((f) => f.endsWith("ledger.jsonl"))
    .flatMap((f) => fs.readFileSync(path.join(dir, "runs", f), "utf8").trim().split("\n"))
    .map((line) => JSON.parse(line) as LedgerRecord);
}

const entries = (step: string) => ledger().filter((r) => r.step === step);

const statusStates = () =>
  entries("guard.status").map((r) => {
    const { context, state } = r.data as { context: string; state: string };
    return `${context} ${state}`;
  });

const merges = (gh: FakeGitHubClient) =>
  gh.writes.filter((w) => /merge/i.test(w) && !w.startsWith("enableAutoMerge") && !w.startsWith("disableAutoMerge"));

/** The Guard's own writes, in order; the verifier's branch writes are left out. */
const guardWrites = (gh: FakeGitHubClient) =>
  gh.writes.filter((w) => /^(createCommitStatus|markReadyForReview|enableAutoMerge|disableAutoMerge) /.test(w));

const status = (state: string, context = "brownout/guard") => `createCommitStatus ${REPO} ${FIX_SHA} ${context} ${state}`;
const READIED = `markReadyForReview ${REPO} ${FIX_PR}`;
const ARMED = `enableAutoMerge ${REPO} ${FIX_PR}`;
const DISARMED = `disableAutoMerge ${REPO} ${FIX_PR}`;

/** The PR reports auto-merge only from the `onRead`th read after arming; never when `onRead` is infinite. */
function slowAutoMerge(gh: FakeGitHubClient, onRead: number): { reads: number } {
  const seen = { reads: 0 };
  let enabled = false;
  const read = gh.getPullRequest.bind(gh);
  gh.enableAutoMerge = async (repo, prNumber) => {
    gh.writes.push(`enableAutoMerge ${repo} ${prNumber}`);
    enabled = true;
  };
  gh.getPullRequest = async (repo, prNumber) => {
    const pr = await read(repo, prNumber);
    if (!enabled) return pr;
    seen.reads++;
    return { ...pr, autoMerge: seen.reads >= onRead };
  };
  return seen;
}

describe("the Guard on a pass", () => {
  it("holds pending while it marks the draft ready and arms a ready/ base, then posts success", async () => {
    const gh = scenario(true);
    scriptRuns(gh);
    const api = vi.spyOn(gh, "api");

    const { record } = await guardOf(gh);

    expect(record.verdict).toBe("pass");
    expect(guardWrites(gh)).toEqual([status("pending"), READIED, ARMED, status("success")]);
    const targetUrl = `https://github.com/${REPO}/pull/${FIX_PR}`;
    expect(gh.statuses.map((s) => s.status)).toEqual([
      { context: "brownout/guard", state: "pending", description: "Merge Guard running 14 checks", targetUrl },
      { context: "brownout/guard", state: "success", description: expect.stringMatching(/^.{1,139}$/), targetUrl }
    ]);
    expect(gh.armedHeads).toEqual([FIX_SHA]);
    expect(record).toMatchObject({ armed: true, status: { context: "brownout/guard", state: "success" } });
    expect(record.verdictStatus).toBeUndefined();
    expect(renderTable(record)).toContain("Status brownout/guard: success; auto-merge armed");
    expect(merges(gh)).toEqual([]);
    expect(api).not.toHaveBeenCalled();
    expect(sleep).not.toHaveBeenCalled();
    expect(statusStates()).toEqual(["brownout/guard pending", "brownout/guard success"]);
    expect(entries("guard.armed")).toMatchObject([{ event: "armed", data: { armed: true, reads: 1 } }]);
  });

  it("sends today's pending status and runs today's 14 checks, in order, for a migration that names npm-upgrade", async () => {
    const migration = JSON.parse(fs.readFileSync(inputs.migrationPath, "utf8"));
    fs.writeFileSync(inputs.migrationPath, JSON.stringify({ ...migration, recipe: "npm-upgrade" }), "utf8");
    const gh = scenario(true);
    scriptRuns(gh);

    const { record } = await guardOf(gh);

    expect(record.verdict).toBe("pass");
    expect(gh.statuses[0].status).toMatchObject({ context: "brownout/guard", state: "pending", description: "Merge Guard running 14 checks" });
    expect(record.checks.map((c) => c.id)).toEqual([
      "fix_pr",
      "evidence",
      "runs",
      "jobs_present",
      "jobs_success",
      "regression_fixed",
      "sonar_gate",
      "allowed_files",
      "no_github_changes",
      "tests_intact",
      "package_json",
      "lockfile_audit",
      "diff_size",
      "review_rules"
    ]);
    expect(gh.armedHeads).toEqual([FIX_SHA]);
  });

  it("does not arm again a PR that a stopped run armed already, only confirms it", async () => {
    const gh = scenario(true);
    scriptRuns(gh);
    Object.assign(gh.prs.get(FIX_PR)!, { draft: false, autoMerge: true });
    const enable = vi.spyOn(gh, "enableAutoMerge");

    const { record } = await guardOf(gh);

    expect(await armIfPassed(gh, record, sleep)).toEqual({ armed: true, reads: 1, alreadyArmed: true });
    expect(enable).not.toHaveBeenCalled();
    expect(guardWrites(gh)).toEqual([status("pending"), status("success")]);
    expect(entries("guard.armed")).toMatchObject([{ event: "armed", data: { armed: true, alreadyArmed: true } }]);
  });

  it("posts PASS_NOT_ARMED and the verdict for a default-branch base, and leaves the draft alone", async () => {
    const gh = scenario(false);
    scriptRuns(gh);

    const { record } = await guardOf(gh);

    expect(guardWrites(gh)).toEqual([status("pending"), status("error"), status("success", "brownout/verdict")]);
    expect(record.status?.description).toMatch(/^PASS_NOT_ARMED: the PR base is main, not a ready\/ branch/);
    expect(record.status?.description.length).toBeLessThan(140);
    expect(record.verdictStatus).toMatchObject({ context: "brownout/verdict", state: "success", description: "Merge Guard PASS" });
    expect(record.armed).toBe(false);
    expect(renderTable(record)).toContain("auto-merge not armed: PASS_NOT_ARMED: the PR base is main");
    expect(gh.prs.get(FIX_PR)!.draft).toBe(true);
    expect(merges(gh)).toEqual([]);
    expect(statusStates()).toEqual(["brownout/guard pending", "brownout/guard error", "brownout/verdict success"]);
    expect(entries("guard.armed")).toMatchObject([{ event: "not_armed", data: { reason: expect.stringContaining("main") } }]);
  });

  it("never posts success when GitHub refuses to arm", async () => {
    const gh = scenario(true);
    scriptRuns(gh);
    gh.enableAutoMerge = async () => {
      throw new Error("auto-merge is not allowed");
    };

    const { record } = await guardOf(gh);

    expect(guardWrites(gh)).toEqual([status("pending"), READIED, status("error"), status("success", "brownout/verdict")]);
    expect(record.status?.description).toMatch(/^PASS_NOT_ARMED: .*auto-merge is not allowed/);
    expect(record.armed).toBe(false);
    expect(merges(gh)).toEqual([]);
  });

  it("never posts success when auto-merge is still off after 5 reads", async () => {
    const gh = scenario(true);
    scriptRuns(gh);
    let seen = { reads: 0 };

    const { record } = await guardOf(gh, () => {
      seen = slowAutoMerge(gh, Infinity);
    });

    expect(seen.reads).toBe(5);
    expect(sleep.mock.calls).toEqual([[2000], [2000], [2000], [2000]]);
    expect(guardWrites(gh)).toEqual([status("pending"), READIED, ARMED, status("error"), status("success", "brownout/verdict")]);
    expect(record.status?.description).toMatch(/^PASS_NOT_ARMED: /);
    expect(record.armed).toBe(false);
  });

  it("posts success once a later read shows auto-merge on", async () => {
    const gh = scenario(true);
    scriptRuns(gh);
    let seen = { reads: 0 };

    const { record } = await guardOf(gh, () => {
      seen = slowAutoMerge(gh, 3);
    });

    expect(seen.reads).toBe(3);
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(guardWrites(gh)).toEqual([status("pending"), READIED, ARMED, status("success")]);
    expect(record.armed).toBe(true);
    expect(entries("guard.armed")).toMatchObject([{ event: "armed", data: { reads: 3 } }]);
  });
});

describe("the Guard on a block or a review", () => {
  it("posts failure on a block and arms nothing, even on a ready/ base", async () => {
    const gh = scenario(true);
    scriptRuns(gh, { new: { axe: "failure" } });

    const { record } = await guardOf(gh);

    expect(record.verdict).toBe("block");
    expect(guardWrites(gh)).toEqual([status("pending"), status("failure")]);
    expect(record.status?.description.length).toBeLessThan(140);
    expect(record.status?.description).toContain("jobs_success");
    expect(record.armed).toBe(false);
    expect(record.disarmed).toBeUndefined();
    expect(merges(gh)).toEqual([]);
    expect(statusStates()).toEqual(["brownout/guard pending", "brownout/guard failure"]);
    expect(entries("guard.disarmed")).toEqual([]);
  });

  it("disarms a PR armed by an earlier run, after it posts the failure", async () => {
    const gh = scenario(true);
    scriptRuns(gh, { new: { axe: "failure" } });
    gh.prs.get(FIX_PR)!.autoMerge = true;

    const { record } = await guardOf(gh);

    expect(guardWrites(gh)).toEqual([status("pending"), status("failure"), DISARMED]);
    expect(gh.disarmed).toEqual([FIX_PR]);
    expect(record.disarmed).toBe(true);
    expect(renderTable(record)).toContain("auto-merge disabled");
    expect(merges(gh)).toEqual([]);
    expect(entries("guard.disarmed")).toHaveLength(1);
  });

  it("keeps the verdict and records the error when the disarm fails", async () => {
    const gh = scenario(true);
    scriptRuns(gh, { new: { axe: "failure" } });
    gh.prs.get(FIX_PR)!.autoMerge = true;
    gh.disableAutoMerge = async () => {
      throw new Error("disarm refused");
    };

    const { record } = await guardOf(gh);

    expect(record).toMatchObject({ verdict: "block", disarmError: "disarm refused", status: { state: "failure" } });
    expect(record.disarmed).toBeUndefined();
    expect(entries("guard.disarm_failed")).toMatchObject([{ data: { error: "disarm refused" } }]);
    expect(entries("guard.disarmed")).toEqual([]);
  });

  it("posts failure on a review and arms nothing, even on a ready/ base", async () => {
    const gh = scenario(true);
    scriptRuns(gh);
    const files = gh.commitFiles.get(FIX_SHA)!;
    files.set("package.json", files.get("package.json")!.replace("1.61.0", "2.0.0"));

    const { record } = await guardOf(gh);

    expect(record.verdict).toBe("review");
    expect(guardWrites(gh)).toEqual([status("pending"), status("failure")]);
    expect(record.status?.description).toContain("review_rules");
    expect(merges(gh)).toEqual([]);
  });
});

describe("an exception after the pending status", () => {
  const written = () =>
    fs
      .readdirSync(path.join(dir, "runs"), { recursive: true })
      .map(String)
      .filter((f) => path.basename(f).startsWith("guard-"));

  it("posts error, disarms and rethrows when the evidence cannot be read", async () => {
    const gh = scenario(true);
    scriptRuns(gh);
    gh.prs.get(FIX_PR)!.autoMerge = true;
    const failure = new Error("evidence unavailable");

    const run = guardOf(gh, () => {
      gh.compareCommits = async () => {
        throw failure;
      };
    });

    await expect(run).rejects.toBe(failure);
    expect(guardWrites(gh)).toEqual([status("pending"), status("error"), DISARMED]);
    expect(gh.statuses.at(-1)!.status.description).toBe("Merge Guard ERROR: evidence unavailable");
    expect(statusStates()).toEqual(["brownout/guard pending", "brownout/guard error"]);
    expect(entries("guard.disarmed")).toHaveLength(1);
    expect(written()).toEqual([]);
  });

  it("disarms what it just armed when the PR cannot be read to confirm it", async () => {
    const gh = scenario(true);
    scriptRuns(gh);
    const failure = new Error("HTTP 502");

    const run = guardOf(gh, () => {
      const enable = gh.enableAutoMerge.bind(gh);
      const read = gh.getPullRequest.bind(gh);
      gh.enableAutoMerge = async (repo, prNumber, oid) => {
        await enable(repo, prNumber, oid);
        gh.getPullRequest = async () => {
          gh.getPullRequest = read;
          throw failure;
        };
      };
    });

    await expect(run).rejects.toBe(failure);
    expect(guardWrites(gh)).toEqual([status("pending"), READIED, ARMED, status("error"), DISARMED]);
    expect(gh.prs.get(FIX_PR)!.autoMerge).toBe(false);
  });

  it("rethrows the original error when the disarm fails too", async () => {
    const gh = scenario(true);
    scriptRuns(gh);
    gh.prs.get(FIX_PR)!.autoMerge = true;
    gh.disableAutoMerge = async () => {
      throw new Error("disarm refused");
    };

    const run = guardOf(gh, () => {
      gh.compareCommits = async () => {
        throw new Error("evidence unavailable");
      };
    });

    await expect(run).rejects.toThrow("evidence unavailable");
    expect(entries("guard.disarm_failed")).toHaveLength(1);
  });
});

/** Makes posting `brownout/guard` in one of `states` fail, with an error that names the state. */
function refuseStatuses(gh: FakeGitHubClient, states: string[]): Map<string, Error> {
  const errors = new Map(states.map((state) => [state, new Error(`HTTP 502: ${state} refused`)]));
  const post = gh.createCommitStatus.bind(gh);
  gh.createCommitStatus = async (repo, sha, posted) => {
    const error = posted.context === "brownout/guard" ? errors.get(posted.state) : undefined;
    if (error) throw error;
    await post(repo, sha, posted);
  };
  return errors;
}

/** Changes the PR once the Guard has read it for its evidence: at the first file it reads after that. */
function changeAfterEvidence(gh: FakeGitHubClient, change: (pr: PullRequest) => void): void {
  const read = gh.readFile.bind(gh);
  gh.readFile = async (repo, ref, filePath) => {
    change(gh.prs.get(FIX_PR)!);
    return read(repo, ref, filePath);
  };
}

describe("the Guard failing closed around arming", () => {
  it.each([
    ["posts error and disarms", ["success"], [status("error")]],
    ["disarms although error cannot be posted either", ["success", "error"], []]
  ])("%s when success cannot be posted after arming", async (_name, refused, errorWrites) => {
    const gh = scenario(true);
    scriptRuns(gh);
    let errors = new Map<string, Error>();

    const run = guardOf(gh, () => {
      errors = refuseStatuses(gh, refused);
    });

    const thrown = await run.catch((err: unknown) => err);
    expect(thrown).toBe(errors.get("success"));
    expect(guardWrites(gh)).toEqual([status("pending"), READIED, ARMED, ...errorWrites, DISARMED]);
    expect(gh.prs.get(FIX_PR)!.autoMerge).toBe(false);
  });

  it.each<[string, (pr: PullRequest) => void, string]>([
    ["head moves", (pr) => (pr.head = { ...pr.head, sha: "f".repeat(40) }), "the PR head moved after the verification"],
    ["is closed", (pr) => (pr.state = "closed"), "the PR is closed, not open"]
  ])("does not arm a PR whose %s after the evidence was read", async (_name, change, reason) => {
    const gh = scenario(true);
    scriptRuns(gh);

    const { record } = await guardOf(gh, () => changeAfterEvidence(gh, change));

    expect(record.verdict).toBe("pass");
    expect(guardWrites(gh)).toEqual([status("pending"), status("error"), status("success", "brownout/verdict")]);
    expect(record.status?.description).toBe(`PASS_NOT_ARMED: ${reason}`);
    expect(record.armed).toBe(false);
  });

  it("does not arm when success went first: GitHub refuses a PR that could merge already", async () => {
    const gh = scenario(true);
    scriptRuns(gh);

    // The bug of 2026-12-22: the required check is green before auto-merge is armed.
    const { record } = await guardOf(gh, () => {
      const post = gh.createCommitStatus.bind(gh);
      gh.createCommitStatus = (repo, sha, posted) =>
        post(repo, sha, posted.state === "pending" ? { ...posted, state: "success" } : posted);
    });

    expect(record.notArmedReason).toBe("arming failed: Pull request is in clean status");
    expect(record.armed).toBe(false);
    expect(gh.armed).toEqual([]);
  });
});

describe("the Guard on a PR that is merged or closed already", () => {
  const merge = (gh: FakeGitHubClient) =>
    Object.assign(gh.prs.get(FIX_PR)!, { state: "closed", merged: true, mergeCommitSha: "c".repeat(40) });

  it("posts nothing for a merged PR and does not claim the merge as armed", async () => {
    const gh = scenario(true);
    scriptRuns(gh);

    const { record, outFile } = await guardOf(gh, () => merge(gh));

    expect(guardWrites(gh)).toEqual([]);
    expect(record).toMatchObject({ alreadyMerged: true, verdict: "review" });
    expect(record.armed).toBeUndefined();
    expect(JSON.parse(fs.readFileSync(outFile, "utf8"))).toEqual(record);
    expect(entries("guard.already_merged").map((r) => r.data)).toMatchObject([
      { repo: REPO, prNumber: FIX_PR, fixSha: FIX_SHA, mergeCommit: "c".repeat(40) }
    ]);
  });

  it("keeps what an earlier run recorded once the PR is merged", async () => {
    const gh = scenario(true);
    scriptRuns(gh);
    const first = await guardOf(gh);
    const written = guardWrites(gh);

    const { record } = await guardOf(gh, () => merge(gh));

    expect(record).toEqual({ ...first.record, alreadyMerged: true });
    expect(guardWrites(gh)).toEqual(written);
  });

  it("posts nothing for a closed PR and returns a block", async () => {
    const gh = scenario(true);
    scriptRuns(gh);

    const { record } = await guardOf(gh, () => {
      gh.prs.get(FIX_PR)!.state = "closed";
    });

    expect(guardWrites(gh)).toEqual([]);
    expect(record).toMatchObject({ verdict: "block", checks: [{ id: "pr_closed" }] });
    expect(entries("guard.pr_closed")).toHaveLength(1);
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
