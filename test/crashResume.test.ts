import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { resumeScoutWorkflow } from "../src/crew/scoutWorkflow.js";
import { FakeGitHubClient } from "./fakes/FakeGitHubClient.js";
import { CheckpointStore } from "../src/store/checkpointStore.js";

function readEffects(dir: string): Array<{ op: string; ts: number }> {
  const effectsFile = path.join(dir, "effects.jsonl");
  if (!fs.existsSync(effectsFile)) return [];
  const lines = fs.readFileSync(effectsFile, "utf8").trim().split("\n");
  return lines.filter(Boolean).map((line) => JSON.parse(line));
}

describe("Crash and Resume Workflow (Recipe 39 style)", () => {
  it("resumes from saved checkpoint without re-running completed steps", async () => {
    const runId = `crash-test-${Date.now()}`;
    const testDir = path.join(os.tmpdir(), `brownout-test-${runId}`);
    const stateDir = path.join(testDir, "state");
    fs.mkdirSync(testDir, { recursive: true });

    const childScript = fileURLToPath(new URL("./fixtures/runChild.ts", import.meta.url));
    const child = spawn(process.execPath, ["--import", "tsx", childScript, runId, "--hang"], {
      stdio: "pipe"
    });

    let childLogs = "";
    child.stdout?.on("data", (d) => { childLogs += d.toString(); });
    child.stderr?.on("data", (d) => { childLogs += d.toString(); });

    // Wait until child process reaches load_manifest
    const start = Date.now();
    while (true) {
      const effects = readEffects(testDir);
      if (effects.some((e) => e.op === "load_manifest")) {
        break;
      }
      if (Date.now() - start > 15000) {
        child.kill("SIGKILL");
        throw new Error(`Timed out waiting for child process to reach load_manifest. Logs: ${childLogs}`);
      }
      await new Promise((r) => setTimeout(r, 50));
    }

    // Kill the child mid-workflow during load_manifest
    child.kill("SIGKILL");

    // Give process time to exit
    await new Promise((r) => setTimeout(r, 200));

    // Verify saved checkpoint
    const store = new CheckpointStore({ stateDir });
    const saved = store.load("crash-run-1");

    expect(saved).not.toBeNull();
    expect(saved.checkpoint.completedNodeIds).toContain("fetch_workflows");
    expect(saved.checkpoint.nextNodeIds).toContain("load_manifest");

    const preResumeEffects = readEffects(testDir);
    const fetchCountPre = preResumeEffects.filter((e) => e.op === "fetch_workflows").length;
    const loadCountPre = preResumeEffects.filter((e) => e.op === "load_manifest").length;

    expect(fetchCountPre).toBe(1);
    expect(loadCountPre).toBe(1);

    // Resume workflow from checkpoint without hanging
    const effectsFile = path.join(testDir, "effects.jsonl");
    const logEffect = (op: string) => {
      fs.appendFileSync(effectsFile, JSON.stringify({ op, ts: Date.now() }) + "\n", "utf8");
    };

    const baseSha = "08d0df5c1234567890abcdef1234567890abcdef";
    const gh = new FakeGitHubClient(
      {
        ".github/workflows/ci.yml": "name: CI\njobs:\n  test:\n    runs-on: ubuntu-latest\n"
      },
      baseSha
    );

    const resumeResult = await resumeScoutWorkflow({
      runId: "crash-run-1",
      gh,
      store,
      runsDir: path.join(testDir, "runs"),
      onToolStart: (toolName) => {
        logEffect(toolName);
      }
    });

    expect(resumeResult.status).toBe("succeeded");

    const postResumeEffects = readEffects(testDir);
    const fetchCountPost = postResumeEffects.filter((e) => e.op === "fetch_workflows").length;
    const loadCountPost = postResumeEffects.filter((e) => e.op === "load_manifest").length;
    const scoreCountPost = postResumeEffects.filter((e) => e.op === "score_jobs").length;

    // fetch_workflows MUST NOT have run again!
    expect(fetchCountPost).toBe(1);
    // load_manifest ran a second time during resume
    expect(loadCountPost).toBe(2);
    // score_jobs ran once during resume
    expect(scoreCountPost).toBe(1);

    fs.rmSync(testDir, { recursive: true, force: true });
  }, 20000);
});
