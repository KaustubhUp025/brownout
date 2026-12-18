import fs from "node:fs";
import path from "node:path";
import { runScoutWorkflow } from "../../src/crew/scoutWorkflow.js";
import { FakeGitHubClient } from "../../src/github/gh.js";
import { CheckpointStore } from "../../src/store/checkpointStore.js";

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

const gh = new FakeGitHubClient({
  ".github/workflows/ci.yml": "name: CI\njobs:\n  test:\n    runs-on: ubuntu-latest\n"
});

const manifestPath = path.join(dir, "manifest.json");
fs.writeFileSync(
  manifestPath,
  JSON.stringify({ from: "ubuntu-24.04", to: "ubuntu-26.04", changes: [] }),
  "utf8"
);

const store = new CheckpointStore({ stateDir: path.join(dir, "state") });

await runScoutWorkflow({
  repo: "test/repo",
  ref: "main",
  manifestPath,
  gh,
  store,
  runId: "crash-run-1",
  runsDir: path.join(dir, "runs"),
  onToolStart: async (toolName) => {
    logEffect(toolName);
    if (shouldHang && toolName === "load_manifest") {
      await new Promise(() => {
        setInterval(() => {}, 1000);
      });
    }
  }
});
