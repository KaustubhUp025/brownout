import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runScoutWorkflow } from "../../src/crew/scoutWorkflow.js";
import { FakeGitHubClient } from "../fakes/FakeGitHubClient.js";
import { CheckpointStore } from "../../src/store/checkpointStore.js";
import { resolveInside } from "../../src/util/safePath.js";

const runId = process.argv[2];
const shouldHang = process.argv[3] === "--hang";

const ID_REGEX = /^[A-Za-z0-9-]{1,64}$/;
if (!runId || !ID_REGEX.test(runId)) {
  console.error("Invalid or missing run id specified for runChild");
  process.exit(1);
}

const dir = resolveInside(os.tmpdir(), path.join(os.tmpdir(), "brownout-test-" + runId));

const effectsFile = path.join(dir, "effects.jsonl");
function logEffect(op: string) {
  fs.mkdirSync(path.dirname(effectsFile), { recursive: true });
  fs.appendFileSync(effectsFile, JSON.stringify({ op, ts: Date.now() }) + "\n", "utf8");
}

const baseSha = "08d0df5c1234567890abcdef1234567890abcdef";
const gh = new FakeGitHubClient(
  {
    ".github/workflows/ci.yml": "name: CI\njobs:\n  test:\n    runs-on: ubuntu-latest\n"
  },
  baseSha
);

fs.mkdirSync(dir, { recursive: true });
const manifestPath = path.join(dir, "manifest.json");
fs.writeFileSync(
  manifestPath,
  JSON.stringify({ from: "ubuntu-24.04", to: "ubuntu-26.04", changes: [] }),
  "utf8"
);

const store = new CheckpointStore({ stateDir: path.join(dir, "state") });

async function main() {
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
}

main().catch((err) => {
  console.error("runChild error:", err);
  process.exit(1);
});
