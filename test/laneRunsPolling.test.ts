import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { awaitLaneRuns } from "../src/crew/laneRuns.js";
import type { GitHubClient } from "../src/github/gh.js";
import { CheckpointStore } from "../src/store/checkpointStore.js";
import { Ledger } from "../src/store/ledger.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "brownout-poll-"));

afterEach(() => {
  vi.useRealTimers();
  fs.rmSync(dir, { recursive: true, force: true });
});

it("waits the whole poll interval, while the runs settle and while they complete", async () => {
  vi.useFakeTimers();
  let lists = 0;
  let gets = 0;
  const run = { id: 1, name: "CI", head_sha: "sha", status: "completed" };
  const gh = {
    listWorkflowRuns: async () => (lists++, [run]),
    getWorkflowRun: async () => (++gets === 1 ? { ...run, status: "in_progress" } : run)
  } as unknown as GitHubClient;
  const waiting = awaitLaneRuns({
    gh, repo: "o/r", runKey: "poll", heads: { new: "sha" },
    ledger: new Ledger({ runId: "poll", runsDir: dir }),
    store: new CheckpointStore({ stateDir: dir }),
    pollIntervalMs: 5000, settleWindowMs: 0, timeoutMs: 60_000
  });

  await vi.advanceTimersByTimeAsync(4999);
  expect([lists, gets]).toEqual([1, 0]);
  await vi.advanceTimersByTimeAsync(5000);
  expect([lists, gets]).toEqual([2, 1]);
  await vi.advanceTimersByTimeAsync(1);
  await waiting;
  expect(gets).toBe(2);
});
