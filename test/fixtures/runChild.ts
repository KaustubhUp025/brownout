import fs from "node:fs";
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
import { CheckpointStore, omegaCheckpointSaver } from "../../src/store/checkpointStore.js";

const dir = process.argv[2];
const shouldHang = process.argv[3] === "--hang";

if (!dir) {
  console.error("No dir specified for runChild");
  process.exit(1);
}

const effectsFile = path.join(dir, "effects.jsonl");
function logEffect(op: string) {
  fs.mkdirSync(path.dirname(effectsFile), { recursive: true });
  fs.appendFileSync(effectsFile, JSON.stringify({ op, ts: Date.now() }) + "\n", "utf8");
}

const fetchWorkflowsTool = tool({
  name: "fetch_workflows",
  description: "fetch workflows",
  inputSchema: { repo: "string" },
  execute: (input: any) => {
    logEffect("fetch_workflows");
    return { files: [{ name: "ci.yml", path: ".github/workflows/ci.yml", content: "name: CI\njobs:\n  test:\n    runs-on: ubuntu-latest\n" }] } as any;
  }
});

const loadManifestTool = tool({
  name: "load_manifest",
  description: "load manifest",
  inputSchema: { manifestPath: "string" },
  execute: async () => {
    logEffect("load_manifest");
    if (shouldHang) {
      // Hang forever until killed
      await new Promise(() => {
        setInterval(() => {}, 1000);
      });
    }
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
const store = new CheckpointStore({ stateDir: path.join(dir, "state") });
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

await runner.run(wf, { input: { repo: "test/repo", manifestPath: "data/manifest.json" } });
