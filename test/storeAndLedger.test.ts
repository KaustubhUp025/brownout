import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { NightJournal } from "../src/night/journal.js";
import { CheckpointStore, omegaCheckpointSaver } from "../src/store/checkpointStore.js";
import { Ledger } from "../src/store/ledger.js";
import { hideLocalPaths, openablePath, portablePath } from "../src/util/localPaths.js";
import { writeScoutResult } from "../src/crew/scoutWorkflow.js";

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

describe("local paths in ledgers", () => {
  const forward = (p: string) => p.replace(/\\/g, "/");
  const backward = (p: string) => p.replace(/\//g, "\\");
  const cwd = process.cwd();

  it("replaces the working, temp and home directories at any depth, without touching the caller's object", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "brownout-paths-"));
    const data = {
      file: path.join(cwd, "runs", "a.json"),
      nested: [{ temp: path.join(os.tmpdir(), "x"), home: path.join(os.homedir(), "y") }],
      text: `open '${cwd}', then ${os.homedir()}.`,
      count: 2,
      none: null
    };
    const original = structuredClone(data);
    const expected = {
      file: [".", "runs", "a.json"].join(path.sep),
      nested: [{ temp: `<tmp>${path.sep}x`, home: `~${path.sep}y` }],
      text: "open '.', then ~.",
      count: 2,
      none: null
    };
    const ledgerFile = path.join(tmpDir, "night.jsonl");
    const journal = new NightJournal(ledgerFile, "20261220T200000Z-abcd", () => 0);

    const record = new Ledger({ runId: "paths", runsDir: tmpDir }).append("step", "started", data);
    journal.append("stage.completed", data);

    expect(record.data).toEqual(expected);
    expect(new Ledger({ runId: "paths", runsDir: tmpDir }).read()[0].data).toEqual(expected);
    expect(journal.read().records[0].data).toEqual(expected);
    expect(data).toEqual(original);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("handles both slash styles, and either case on Windows", () => {
    expect(hideLocalPaths(`${forward(cwd)}/a`)).toBe("./a");
    expect(hideLocalPaths(`${backward(cwd)}\\a`)).toBe(".\\a");
    expect(hideLocalPaths(JSON.stringify(backward(cwd)))).toBe('"."');
    const url = `file:///${forward(cwd).replace(/^\//, "")}/a`;
    expect(hideLocalPaths(url)).toBe(process.platform === "win32" ? "file:///./a" : "file://./a");
    if (process.platform === "win32") {
      expect(hideLocalPaths(cwd.toUpperCase())).toBe(".");
      expect(hideLocalPaths(cwd.toLowerCase())).toBe(".");
    }
  });

  it("takes a POSIX folder's leading separator as one slash or a run of backslashes", () => {
    const hide = (text: string) => hideLocalPaths(text, [["/home/user", "~"]]);

    expect(hide("/home/user/a")).toBe("~/a");
    expect(hide(String.raw`\home\user\a`)).toBe(String.raw`~\a`);
    expect(hide(JSON.stringify(String.raw`\home\user`))).toBe('"~"');
    expect(hide("file:///home/user/a")).toBe("file://~/a");
    for (const longer of ["/srv/home/user", String.raw`srv\home\user`, String.raw`srv\\home\\user`]) {
      expect(hide(longer)).toBe(longer);
    }
  });

  it("writes result file paths without local folders and reads them back", () => {
    const outside = path.join(os.tmpdir(), "x", "canary.json");
    expect(portablePath(path.join(cwd, "runs", "a.json"))).toBe("runs/a.json");
    expect(portablePath(outside)).toBe("<tmp>/x/canary.json");
    expect(path.resolve(openablePath(portablePath(outside)))).toBe(path.resolve(outside));
    expect(openablePath(outside)).toBe(outside);

    const runsDir = fs.mkdtempSync(path.join(os.tmpdir(), "brownout-scout-"));
    const manifestPath = path.join(cwd, "data", "m.json");
    const file = writeScoutResult(runsDir, { repo: "o/r", ref: "main", manifestPath, runId: "s", jobs: [] });
    expect(JSON.parse(fs.readFileSync(file, "utf8")).manifestPath).toBe("data/m.json");
    fs.rmSync(runsDir, { recursive: true, force: true });
  });

  it("matches whole path segments only", () => {
    for (const sibling of [`${cwd}-old`, `${cwd}2`, `${cwd}.bak`]) {
      const hidden = hideLocalPaths(path.join(sibling, "a"));
      expect(hidden.startsWith(`.${path.sep}`)).toBe(false);
      expect(hidden.endsWith(path.join(path.basename(sibling), "a"))).toBe(true);
    }
    const other = path.join(`${os.homedir()}2`, "a");
    expect(hideLocalPaths(other)).toBe(other);
  });
});
