import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runMigratorWorkflow } from "../../src/crew/migratorWorkflow.js";
import { LocalProcessSandboxRunner } from "../fakes/LocalProcessSandboxRunner.js";
import { FakeGitHubClient } from "../fakes/FakeGitHubClient.js";
import { FakeLockfileRegenerator } from "../fakes/FakeLockfileRegenerator.js";
import { CheckpointStore } from "../../src/store/checkpointStore.js";
import { resolveInside } from "../../src/util/safePath.js";

process.env.BROWNOUT_TIRION_BIN = process.env.BROWNOUT_TIRION_BIN || path.resolve("test/fixtures/fakeTirion.js");

const runId = process.argv[2];
const hangStage = process.argv[3]; // e.g. --hang-during-tirion or --hang-after-save-patch

const ID_REGEX = /^[A-Za-z0-9-]{1,64}$/;
if (!runId || !ID_REGEX.test(runId)) {
  console.error("Invalid or missing run id specified for runMigratorChild");
  process.exit(1);
}

const dir = resolveInside(os.tmpdir(), path.join(os.tmpdir(), "brownout-test-" + runId));
fs.mkdirSync(dir, { recursive: true });

const effectsFile = path.join(dir, "effects.jsonl");
function logEffect(op: string) {
  fs.mkdirSync(path.dirname(effectsFile), { recursive: true });
  fs.appendFileSync(effectsFile, JSON.stringify({ op, ts: Date.now() }) + "\n", "utf8");
}

const baseSha = process.env.BROWNOUT_BASE_SHA || "08d0df5c1234567890abcdef1234567890abcdef";

const diagnosisPath = path.join(dir, "diagnosis.json");
fs.writeFileSync(
  diagnosisPath,
  JSON.stringify({
    repo: process.env.BROWNOUT_TARGET_REPO || "KaustubhUp025/keep-a-changelog",
    baseSha,
    sha7: baseSha.slice(0, 7),
    from: "ubuntu-24.04",
    to: "ubuntu-26.04",
    diagnoses: [{
      workflow: "CI checks",
      job: "axe",
      failedStep: "Install Playwright Chromium",
      component: "playwright",
      kind: "os-support",
      method: "signature",
      confidence: 0.95,
      evidence: ["ERROR: Playwright does not support chromium on ubuntu26.04-x64"],
      fixSurface: [
        { path: "package.json", line: 10, declared: '"@playwright/test": "^1.60.0"', kind: "dependency" },
        { path: "package-lock.json", line: 20, declared: '"node_modules/@playwright/test"', kind: "dependency" }
      ],
      candidateVersion: "1.61.0"
    }]
  }, null, 2),
  "utf8"
);

const stateDir = path.join(dir, "state");
class DyingStore extends CheckpointStore {
  override save(key: string, value: unknown): void {
    const done = (value as { checkpoint?: { completedNodeIds?: string[] } }).checkpoint?.completedNodeIds;
    // The commit is made; the checkpoint that would record it is never written.
    if (hangStage === "--die-after-commit" && done?.includes("save_patch")) process.exit(3);
    super.save(key, value);
  }
}
const store = new DyingStore({ stateDir });

const gh = new FakeGitHubClient(
  {
    "package.json": fs.readFileSync("test/fixtures/keep-a-changelog.package.json", "utf8"),
    "package-lock.json": fs.readFileSync("test/fixtures/keep-a-changelog.package-lock.json", "utf8"),
    ".github/workflows/ci.yml": fs.readFileSync("test/fixtures/keep-a-changelog-ci.yml", "utf8")
  },
  baseSha
);

async function main() {
  const tirionBin = process.env.BROWNOUT_TIRION_BIN || path.resolve("test/fixtures/fakeTirion.js");
  const sandboxRunner = new LocalProcessSandboxRunner({ tirionBin });

  if (hangStage === "--hang-during-tirion") {
    const run = sandboxRunner.runAttempt.bind(sandboxRunner);
    // Still inside run_tirion: the agent has run and the step has no record of it yet.
    sandboxRunner.runAttempt = async (options) => {
      await run(options);
      logEffect("migrator_agent_ran");
      return new Promise<never>(() => {
        setInterval(() => {}, 1000);
      });
    };
  }

  await runMigratorWorkflow({
    diagnosisPath,
    gh,
    store,
    sandboxRunner,
    runKey: `migrator:${runId}`,
    runsDir: path.join(dir, "runs"),
    lockfileRegenerator: new FakeLockfileRegenerator(),
    onToolStart: async (toolName) => {
      logEffect(toolName);
      if (hangStage === "--hang-after-save-patch" && toolName === "migrator_push_branch") {
        logEffect("migrator_push_branch_started");
        await new Promise(() => {
          setInterval(() => {}, 1000);
        });
      }
    }
  });
}

main().catch((err) => {
  fs.appendFileSync(path.join(dir, "child_error.log"), String(err?.stack ?? err) + "\n");
  console.error("runMigratorChild error:", err);
  process.exit(1);
});
