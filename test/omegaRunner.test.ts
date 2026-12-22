import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runScoutWorkflow } from "../src/crew/scoutWorkflow.js";
import { readLedgerFile } from "../src/night/journal.js";
import { CheckpointStore } from "../src/store/checkpointStore.js";
import { withLedgerFile } from "../src/store/ledger.js";
import { BASE_SHA, REPO, fixGitHub } from "./fakes/verifierScenario.js";

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "brownout-omega-"));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("Omega checkpoints", () => {
  it("names each checkpoint in the ledger by id, phase and workflow run, without its state", async () => {
    const store = new CheckpointStore({ stateDir: path.join(dir, "state") });
    const file = path.join(dir, "ledger.jsonl");
    const options = { repo: REPO, ref: BASE_SHA, gh: fixGitHub(), store, runsDir: dir, runId: "scout-omega" };

    const { runKey } = await withLedgerFile(file, () => runScoutWorkflow(options));

    const omega = readLedgerFile(file).records.filter((r) => r.step === "omega");
    const checkpoints = omega.filter((r) => r.event === "workflow.checkpointed");
    expect(checkpoints.length).toBeGreaterThan(0);
    for (const { data } of checkpoints) {
      expect(data).toMatchObject({
        checkpointId: expect.stringMatching(/^workflow_checkpoint_/),
        phase: expect.any(String),
        workflowRunId: expect.any(String)
      });
    }
    for (const { data } of omega) {
      expect(data.workflowRunId).toEqual(expect.any(String));
      expect(data).not.toHaveProperty("state");
    }
    const last = checkpoints.at(-1)!.data;
    expect(store.lastCheckpoint(runKey)).toEqual({ workflowRunId: last.workflowRunId, checkpointId: last.checkpointId });
  });

  it("gives the last saved checkpoint of a run key, and null for an unknown one", () => {
    const store = new CheckpointStore({ stateDir: path.join(dir, "state") });
    store.save("run:a", { workflowRunId: "w1", checkpoint: { id: "first" } });
    store.save("run:a", { workflowRunId: "w1", checkpoint: { id: "second" } });

    expect(store.lastCheckpoint("run:a")).toEqual({ workflowRunId: "w1", checkpointId: "second" });
    expect(store.lastCheckpoint("run:unknown")).toBeNull();
  });
});
