import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CheckpointStore, omegaCheckpointSaver } from "../src/store/checkpointStore.js";
import { Ledger } from "../src/store/ledger.js";

describe("CheckpointStore and Ledger", () => {
  it("atomically writes checkpoints and list/loads saved keys", () => {
    const tmpDir = path.join(os.tmpdir(), `brownout-test-store-${Date.now()}`);
    const store = new CheckpointStore({ stateDir: tmpDir });

    expect(store.list()).toEqual([]);
    expect(store.load("run-1")).toBeNull();

    store.save("run-1", { step: 1, name: "checkpoint-1" });

    // Ensure state file exists and no leftover .tmp files
    const files = fs.readdirSync(tmpDir);
    expect(files.filter((f) => f.endsWith(".json"))).toHaveLength(1);
    expect(files.filter((f) => f.endsWith(".tmp"))).toHaveLength(0);

    const loaded = store.load("run-1");
    expect(loaded).toEqual({ step: 1, name: "checkpoint-1" });
    expect(store.list()).toEqual(["run-1"]);

    // Simulate crash mid-write: leave a stray .tmp file
    fs.writeFileSync(path.join(tmpDir, "run-1.stray.tmp"), "partial json", "utf8");
    store.save("run-1", { step: 2, name: "checkpoint-2" });

    const loaded2 = store.load("run-1");
    expect(loaded2).toEqual({ step: 2, name: "checkpoint-2" });

    // Clean up
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("omegaCheckpointSaver saves workflow.checkpointed events", () => {
    const tmpDir = path.join(os.tmpdir(), `brownout-test-saver-${Date.now()}`);
    const store = new CheckpointStore({ stateDir: tmpDir });
    const saver = omegaCheckpointSaver(store, "wf-run-1");

    saver({ kind: "other_event", data: 123 });
    expect(store.load("wf-run-1")).toBeNull();

    saver({
      kind: "workflow.checkpointed",
      workflowRunId: "wf-123",
      checkpoint: { phase: "after_superstep", superstep: 1 }
    });

    const saved = store.load("wf-run-1");
    expect(saved).toEqual({
      workflowRunId: "wf-123",
      checkpoint: { phase: "after_superstep", superstep: 1 }
    });

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("ledger appends lines in order and reads them back synchronously", () => {
    const tmpDir = path.join(os.tmpdir(), `brownout-test-ledger-${Date.now()}`);
    const ledger = new Ledger({ runId: "test-run-100", runsDir: tmpDir });

    ledger.append("step-1", "started", { a: 1 });
    ledger.append("step-1", "completed", { a: 1, ok: true });
    ledger.append("step-2", "started", { b: 2 });

    const records = ledger.read();
    expect(records).toHaveLength(3);
    expect(records[0].step).toBe("step-1");
    expect(records[0].event).toBe("started");
    expect(records[1].event).toBe("completed");
    expect(records[2].step).toBe("step-2");

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
