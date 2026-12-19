import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runDiagnoserWorkflow } from "../../src/crew/diagnoserWorkflow.js";
import { FakeGitHubClient } from "../fakes/FakeGitHubClient.js";
import { CheckpointStore } from "../../src/store/checkpointStore.js";
import { resolveInside } from "../../src/util/safePath.js";

const runId = process.argv[2];
const shouldHang = process.argv[3] === "--hang";

const ID_REGEX = /^[A-Za-z0-9-]{1,64}$/;
if (!runId || !ID_REGEX.test(runId)) {
  console.error("Invalid or missing run id specified for runDiagnoserChild");
  process.exit(1);
}

const dir = resolveInside(os.tmpdir(), path.join(os.tmpdir(), "brownout-test-" + runId));
fs.mkdirSync(dir, { recursive: true });

const effectsFile = path.join(dir, "effects.jsonl");
function logEffect(op: string) {
  fs.mkdirSync(path.dirname(effectsFile), { recursive: true });
  fs.appendFileSync(effectsFile, JSON.stringify({ op, ts: Date.now() }) + "\n", "utf8");
}

const canaryPath = path.join(dir, "canary-result.json");
const manifestPath = path.join(dir, "manifest.json");

// Prepare dummy canary result with one regression job
fs.writeFileSync(
  canaryPath,
  JSON.stringify(
    {
      repo: "KaustubhUp025/keep-a-changelog",
      baseSha: "08d0df5a7e93b71d902def8be0f0d40025b56289",
      sha7: "08d0df5",
      from: "ubuntu-24.04",
      to: "ubuntu-26.04",
      timestamp: new Date().toISOString(),
      jobs: [
        {
          workflowName: "CI checks",
          name: "axe",
          verdict: "environment-regression",
          canary: {
            workflowName: "CI checks",
            name: "axe",
            conclusion: "failure",
            durationS: 74,
            url: "https://github.com/KaustubhUp025/keep-a-changelog/actions/runs/1/job/1",
            failedStep: "Install Playwright Chromium",
            logExcerptPath: path.resolve("test/fixtures/canary-CI-checks-axe.log")
          },
          control: {
            workflowName: "CI checks",
            name: "axe",
            conclusion: "success",
            durationS: 154,
            url: "https://github.com/KaustubhUp025/keep-a-changelog/actions/runs/2/job/2"
          }
        }
      ]
    },
    null,
    2
  ),
  "utf8"
);

fs.writeFileSync(
  manifestPath,
  JSON.stringify({ from: "ubuntu-24.04", to: "ubuntu-26.04", sourceUrl: "https://example.com", changes: [] }),
  "utf8"
);

const stateDir = path.join(dir, "state");
const store = new CheckpointStore({ stateDir });

const baseSha = "08d0df5a7e93b71d902def8be0f0d40025b56289";
const gh = new FakeGitHubClient(
  {
    "package.json": fs.readFileSync("test/fixtures/keep-a-changelog.package.json", "utf8"),
    "package-lock.json": fs.readFileSync("test/fixtures/keep-a-changelog.package-lock.json", "utf8"),
    ".github/workflows/ci.yml": fs.readFileSync("test/fixtures/keep-a-changelog-ci.yml", "utf8")
  },
  baseSha
);

async function main() {
  await runDiagnoserWorkflow({
    canaryPath,
    manifestPath,
    gh,
    store,
    runKey: "diagnoser-crash-run-1",
    runsDir: path.join(dir, "runs"),
    onToolStart: async (toolName) => {
      logEffect(toolName);
      if (shouldHang && toolName === "match_signatures") {
        logEffect("match_signatures_started");
        await new Promise(() => {
          setInterval(() => {}, 1000);
        });
      }
    }
  });
}

main().catch((err) => {
  console.error("runDiagnoserChild error:", err);
  process.exit(1);
});
