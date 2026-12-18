import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  AgentWorkflowRunner,
  OmegaRuntime,
  ToolRegistry,
  defineWorkflow,
  inputStep,
  outputStep,
  tool,
  toolStep
} from "@future-agi/omega-core";
import { describe, expect, it } from "vitest";
import { CheckpointStore, omegaCheckpointSaver } from "../src/store/checkpointStore.js";

function readEffects(dir: string): Array<{ op: string; ts: number }> {
  const effectsFile = path.join(dir, "effects.jsonl");
  if (!fs.existsSync(effectsFile)) return [];
  const lines = fs.readFileSync(effectsFile, "utf8").trim().split("\n");
  return lines.filter(Boolean).map((line) => JSON.parse(line));
}

describe("Crash and Resume Workflow (Recipe 39 style)", () => {
  it("resumes from saved checkpoint without re-running completed steps", async () => {
    const testDir = path.join(os.tmpdir(), `brownout-crash-test-${Date.now()}`);
    const stateDir = path.join(testDir, "state");
    fs.mkdirSync(testDir, { recursive: true });

    const childScript = path.join(__dirname, "fixtures/runChild.ts");
    const child = spawn(process.execPath, ["--import", "tsx", childScript, testDir, "--hang"], {
      stdio: "ignore"
    });

    // Wait until child process reaches load_manifest
    const start = Date.now();
    while (true) {
      const effects = readEffects(testDir);
      if (effects.some((e) => e.op === "load_manifest")) {
        break;
      }
      if (Date.now() - start > 15000) {
        child.kill("SIGKILL");
        throw new Error("Timed out waiting for child process to reach load_manifest");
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

    const fetchWorkflowsTool = tool({
      name: "fetch_workflows",
      description: "fetch workflows",
      inputSchema: { repo: "string" },
      execute: () => {
        logEffect("fetch_workflows");
        return { files: [] } as any;
      }
    });

    const loadManifestTool = tool({
      name: "load_manifest",
      description: "load manifest",
      inputSchema: { manifestPath: "string" },
      execute: () => {
        logEffect("load_manifest");
        return { manifest: { from: "ubuntu-24.04", to: "ubuntu-26.04", changes: [] } } as any;
      }
    });

    const scoreJobsTool = tool({
      name: "score_jobs",
      description: "score jobs",
      inputSchema: { files: "any", manifest: "any" },
      execute: () => {
        logEffect("score_jobs");
        return { scoredJobs: [{ job: "test", risk: "low", reasons: [] }] } as any;
      }
    });

    const tools = new ToolRegistry();
    tools.register(fetchWorkflowsTool);
    tools.register(loadManifestTool);
    tools.register(scoreJobsTool);

    const runtime = new OmegaRuntime({ tools });
    const runner = new AgentWorkflowRunner({
      runtime,
      onEvent: omegaCheckpointSaver(store, "crash-run-1")
    });

    const wf = defineWorkflow({
      id: "scout-workflow",
      name: "Scout Workflow",
      steps: [
        inputStep(),
        toolStep("fetch_workflows", "fetch_workflows", { arguments: { repo: "{{input.repo}}" } }),
        toolStep("load_manifest", "load_manifest", { arguments: { manifestPath: "{{input.manifestPath}}" } }),
        toolStep("score_jobs", "score_jobs", { arguments: { files: "{{nodes.fetch_workflows.content.files}}", manifest: "{{nodes.load_manifest.content.manifest}}" } }),
        outputStep("output", { inputFrom: "nodes.score_jobs.content.scoredJobs" })
      ]
    }).workflow;

    const resumeResult = await runner.resume(
      wf,
      { input: saved.checkpoint.state.input },
      { checkpoint: saved.checkpoint }
    );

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
