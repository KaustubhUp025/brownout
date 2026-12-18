import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runCanaryWorkflow } from "../../src/crew/canaryWorkflow.js";
import { WorkflowRun } from "../../src/github/gh.js";
import { FakeGitHubClient } from "../fakes/FakeGitHubClient.js";
import { CheckpointStore } from "../../src/store/checkpointStore.js";
import { resolveInside } from "../../src/util/safePath.js";

const runId = process.argv[2];
const shouldHang = process.argv[3] === "--hang";

const ID_REGEX = /^[A-Za-z0-9-]{1,64}$/;
if (!runId || !ID_REGEX.test(runId)) {
  console.error("Invalid or missing run id specified for runCanaryChild");
  process.exit(1);
}

const dir = resolveInside(os.tmpdir(), path.join(os.tmpdir(), "brownout-test-" + runId));

const effectsFile = path.join(dir, "effects.jsonl");
function logEffect(op: string, details?: unknown) {
  fs.mkdirSync(path.dirname(effectsFile), { recursive: true });
  fs.appendFileSync(
    effectsFile,
    JSON.stringify({ op, ts: Date.now(), details }) + "\n",
    "utf8"
  );
}

const repo = "KaustubhUp025/keep-a-changelog";
const baseSha = "08d0df5c1234567890abcdef1234567890abcdef";

const gh = new FakeGitHubClient(
  {
    ".github/workflows/ci.yml":
      "name: CI checks\njobs:\n  test:\n    runs-on: ubuntu-latest\n  axe:\n    runs-on: ubuntu-latest\n"
  },
  baseSha
);

const headShaMap = new Map<string, number[]>();

gh.listWorkflowRuns = async (r: string, headSha: string): Promise<WorkflowRun[]> => {
  logEffect("listWorkflowRuns", { headSha });
  if (!headShaMap.has(headSha)) {
    const isCanary = headShaMap.size === 0;
    const runIds = isCanary ? [2001, 2002] : [2003, 2004];
    headShaMap.set(headSha, runIds);
  }
  const runIds = headShaMap.get(headSha)!;
  return [
    {
      id: runIds[0],
      name: "CSS Lint",
      status: "in_progress",
      conclusion: null,
      html_url: `https://github.com/${r}/actions/runs/${runIds[0]}`,
      head_sha: headSha,
      event: "pull_request"
    },
    {
      id: runIds[1],
      name: "CI checks",
      status: "in_progress",
      conclusion: null,
      html_url: `https://github.com/${r}/actions/runs/${runIds[1]}`,
      head_sha: headSha,
      event: "pull_request"
    }
  ];
};

const store = new CheckpointStore({ stateDir: path.join(dir, "state") });
const runsDir = path.join(dir, "runs");
const runKey = `canary:v2:${repo}:08d0df5:ubuntu-24.04->ubuntu-26.04`;

async function main() {
  await runCanaryWorkflow({
    repo,
    to: "ubuntu-26.04",
    from: "ubuntu-24.04",
    baseRef: "main",
    pollIntervalMs: 50,
    settleWindowMs: 200,
    timeoutMs: 30000,
    gh,
    store,
    runKey,
    runsDir,
    onToolStart: async (toolName) => {
      logEffect(toolName);
      if (shouldHang && toolName === "canary_await_runs") {
        logEffect("await_runs_polling_started");
        await new Promise(() => {
          setInterval(() => {}, 1000);
        });
      }
    }
  });
}

main().catch((err) => {
  console.error("CHILD RUN ERROR:", err);
  process.exit(1);
});
