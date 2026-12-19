// Runs the verifier until both PRs are open, saves the fake GitHub state and hangs until killed.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runVerifierWorkflow } from "../../src/crew/verifierWorkflow.js";
import { CheckpointStore } from "../../src/store/checkpointStore.js";
import { resolveInside } from "../../src/util/safePath.js";
import { FAST_VERIFY, fakeSonar, fixGitHub } from "../fakes/verifierScenario.js";

const runId = process.argv[2];
if (!runId || !/^[A-Za-z0-9-]{1,64}$/.test(runId)) {
  console.error("Invalid or missing run id specified for runVerifierChild");
  process.exit(1);
}

const dir = resolveInside(os.tmpdir(), path.join(os.tmpdir(), "brownout-verify-" + runId));
const gh = fixGitHub();

async function main() {
  await runVerifierWorkflow({
    ...FAST_VERIFY,
    migrationPath: path.join(dir, "migration.json"),
    gh,
    sonar: fakeSonar(),
    store: new CheckpointStore({ stateDir: path.join(dir, "state") }),
    runsDir: path.join(dir, "runs"),
    onToolStart: async (toolName) => {
      if (toolName !== "verify_await_runs") return;
      const state = {
        refs: [...gh.refs],
        commits: [...gh.commits],
        commitFiles: [...gh.commitFiles].map(([sha, files]) => [sha, [...files]]),
        prs: [...gh.prs]
      };
      const marker = path.join(dir, "github.json");
      fs.writeFileSync(`${marker}.tmp`, JSON.stringify(state), "utf8");
      fs.renameSync(`${marker}.tmp`, marker);
      await new Promise(() => {
        setInterval(() => {}, 1000);
      });
    }
  });
}

main().catch((err) => {
  console.error("runVerifierChild error:", err);
  process.exit(1);
});
