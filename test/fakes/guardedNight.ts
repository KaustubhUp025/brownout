// The scripted night with the real verifier and Guard. What the Guard did on GitHub is kept on disk, so that a
// second process sees what a killed one left behind.
import fs from "node:fs";
import path from "node:path";
import { runVerifierWorkflow } from "../../src/crew/verifierWorkflow.js";
import { readProvenance } from "../../src/guard/provenance.js";
import { runGuard } from "../../src/guard/run.js";
import type { NightStages, StageContext, StageOutput } from "../../src/night/types.js";
import { CheckpointStore } from "../../src/store/checkpointStore.js";
import type { FakeGitHubClient } from "./FakeGitHubClient.js";
import { World, scriptedStages } from "./nightScenario.js";
import { BASE_SHA, FAST_VERIFY, FIX_PR, fakeSonar, fixGitHub, scriptRuns, writeInputs } from "./verifierScenario.js";

/**
 * `pending`: the Guard posted it. `armed`: GitHub turned auto-merge on, and the Guard has not heard back.
 * `success`: the Guard posted it, and has written no record yet.
 */
export type GuardStep = "pending" | "armed" | "success";

export const MERGE_SHA = "c".repeat(40);

/** GitHub merges the armed fix while no process runs. */
export function mergeOnDisk(dir: string): void {
  fs.writeFileSync(path.join(dir, "merged"), MERGE_SHA, "utf8");
}

function diskGitHub(dir: string, reached: (step: GuardStep) => Promise<void>): FakeGitHubClient {
  const gh = fixGitHub();
  scriptRuns(gh);
  gh.prs.get(FIX_PR)!.base = { ref: "ready/ubuntu-26.04", sha: BASE_SHA };
  const note = (effect: string) => fs.appendFileSync(path.join(dir, "effects.log"), `${effect}\n`, "utf8");
  const armedFile = path.join(dir, "automerge");

  const read = gh.getPullRequest.bind(gh);
  gh.getPullRequest = async (repo, prNumber) => {
    const pr = await read(repo, prNumber);
    if (fs.existsSync(path.join(dir, "merged"))) {
      return { ...pr, state: "closed", draft: false, merged: true, mergeCommitSha: MERGE_SHA };
    }
    return fs.existsSync(armedFile) ? { ...pr, draft: false, autoMerge: true } : pr;
  };
  const enable = gh.enableAutoMerge.bind(gh);
  gh.enableAutoMerge = async (repo, prNumber, expectedHeadOid) => {
    await enable(repo, prNumber, expectedHeadOid);
    note("enableAutoMerge");
    fs.writeFileSync(armedFile, expectedHeadOid, "utf8");
    await reached("armed");
  };
  const post = gh.createCommitStatus.bind(gh);
  gh.createCommitStatus = async (repo, sha, status) => {
    await post(repo, sha, status);
    note(`status ${status.context} ${status.state}`);
    if (status.state === "pending") await reached("pending");
    if (status.state === "success" && status.context === "brownout/guard") await reached("success");
  };
  return gh;
}

export function guardedStages(
  world: World,
  dir: string,
  reached: (step: GuardStep) => Promise<void> = async () => {}
): NightStages {
  const stages = scriptedStages(world, dir);
  const gh = diskGitHub(dir, reached);
  const store = new CheckpointStore({ stateDir: path.join(dir, "state") });

  const verify = async (context: StageContext): Promise<StageOutput> => {
    await stages.run.verify(context);
    const { migrationPath } = writeInputs(dir);
    const options = { ...FAST_VERIFY, migrationPath, gh, sonar: fakeSonar(), store, runsDir: context.runsDir };
    const { outFile, runKey } = await runVerifierWorkflow(options);
    return { usable: true, detail: "verified", file: outFile, omega: { runKey, ...store.lastCheckpoint(runKey)! } };
  };
  const guard = async (context: StageContext): Promise<StageOutput> => {
    await stages.run.guard(context);
    const inputs = writeInputs(dir);
    const options = { gh, verificationPath: context.files.verify!, ...inputs, runsDir: context.runsDir };
    const { record, outFile } = await runGuard(options);
    return { usable: true, detail: `Merge Guard: ${record.verdict}`, file: outFile };
  };
  const provenance: NightStages["readProvenance"] = (record) => readProvenance(gh, record);
  return { ...stages, run: { ...stages.run, verify, guard }, readProvenance: provenance };
}
