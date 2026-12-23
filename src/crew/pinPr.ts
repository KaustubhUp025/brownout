// `brownout pin`: opens a pin-only draft PR from a canary result, so the Guard can judge a real pin-only change.
// No model and no Docker: it reuses the lane branch and PR helpers and writes the migration file by itself.
import fs from "node:fs";
import path from "node:path";
import type { CanaryResult } from "../canary/canary.js";
import { rewriteRunsOn } from "../canary/rewriteRunsOn.js";
import { assertRepoAllowed, resolveBaseRef } from "../config.js";
import type { GitHubClient } from "../github/gh.js";
import { fixPrBase } from "../github/ready.js";
import { Ledger } from "../store/ledger.js";
import { REPO_PATTERN, SHA_PATTERN, assertImageLabel, readJsonFile } from "../verifier/inputs.js";
import type { MigrationResult } from "./migratorWorkflow.js";
import { openLanePrs, prepareLaneBranches } from "./laneRuns.js";

export const MADE_BY_PIN = "brownout pin";
const LANE = "pin";

export interface PinOptions {
  canaryPath: string;
  /** Runner label to pin to. Defaults to the canary's `from`. */
  image?: string;
  /** The branch the pull request goes to when there is no `ready/<label>` branch (`--ref`). */
  ref?: string;
  gh: GitHubClient;
  runsDir?: string;
}

export interface PinOutcome {
  result: MigrationResult;
  outFile: string;
  /** True when the branch and PR of an earlier run were reused. */
  reused: boolean;
}

interface PinInput {
  repo: string;
  baseSha: string;
  sha7: string;
  from: string;
  to: string;
  label: string;
}

function readPinInput(canaryPath: string, image: string | undefined): PinInput {
  const canary = readJsonFile(canaryPath) as Partial<CanaryResult>;
  const { repo, baseSha, from, to } = canary;

  if (typeof repo !== "string" || !REPO_PATTERN.test(repo)) {
    throw new Error(`Canary result has no valid repo: ${canaryPath}`);
  }
  if (typeof baseSha !== "string" || !SHA_PATTERN.test(baseSha)) {
    throw new Error(`Canary result has no 40-hex baseSha: ${canaryPath}`);
  }
  if (typeof from !== "string" || typeof to !== "string") {
    throw new Error(`Canary result has no from and to labels: ${canaryPath}`);
  }
  return {
    repo,
    baseSha,
    sha7: baseSha.slice(0, 7),
    from: assertImageLabel(from),
    to: assertImageLabel(to),
    label: assertImageLabel(image ?? from)
  };
}

/** Workflow files whose `runs-on` the pin would change at the base commit. */
async function pinnedWorkflows(gh: GitHubClient, input: PinInput): Promise<string[]> {
  const files = await gh.listWorkflowFiles(input.repo, input.baseSha);
  return files
    .filter((file) => rewriteRunsOn(file.content, input.from, input.label).content !== file.content)
    .map((file) => file.path);
}

function describeResult(input: PinInput, branchName: string, pr: { number: number; url: string }, changedFiles: string[]): MigrationResult {
  return {
    repo: input.repo,
    baseSha: input.baseSha,
    sha7: input.sha7,
    branchName,
    prUrl: pr.url,
    prNumber: pr.number,
    component: "runner-image",
    to: input.to,
    tier: "human-review",
    tierReasons: ["pin-only pull request made to show the Guard's decision"],
    tirionCostUsdMicros: 0,
    changedFiles,
    summary:
      `No agent made this change. brownout pin changed runs-on to '${input.label}' in ${changedFiles.length} ` +
      "workflow file(s) so the Guard can judge a pin-only pull request. It fixes nothing; do not merge it.",
    migratedAt: new Date().toISOString(),
    outcome: "done",
    madeBy: MADE_BY_PIN
  };
}

function writeMigrationFile(runsDir: string, result: MigrationResult): string {
  const outDir = path.join(runsDir, result.migratedAt.slice(0, 10));
  fs.mkdirSync(outDir, { recursive: true });
  const repoPart = result.repo.replace(/[^a-zA-Z0-9._-]/g, "-");
  const outFile = path.join(outDir, `migration-${repoPart}-pin-${result.sha7}.json`);
  fs.writeFileSync(outFile, JSON.stringify(result, null, 2), "utf8");
  return outFile;
}

export async function runPin(options: PinOptions): Promise<PinOutcome> {
  const { gh, runsDir = "runs" } = options;
  const input = readPinInput(options.canaryPath, options.image);
  assertRepoAllowed(input.repo);

  const { repo, baseSha, sha7, from, label } = input;
  const ledger = new Ledger({ runId: `pin:${repo}:${sha7}:${label}`, runsDir });
  ledger.append("pin", "started", { repo, baseSha, from, label });

  const changedFiles = await pinnedWorkflows(gh, input);
  if (changedFiles.length === 0) {
    ledger.append("pin", "failed", { reason: "no runs-on to change" });
    throw new Error(`No runs-on in ${repo} at ${sha7} is 'ubuntu-latest' or '${from}', so there is nothing to pin.`);
  }

  const branch = `brownout/pin-${label}-${sha7}`;
  const specs = [{ lane: LANE, branch, toLabel: label, commitMessage: `[brownout] pin ${label} @ ${sha7}` }];
  const lanes = await prepareLaneBranches({ gh, ledger, repo, parentSha: baseSha, from, specs, verifyReused: true });

  const prSpecs = [
    {
      lane: LANE,
      branch,
      title: `[brownout] pin ${label} (Guard check, not a fix)`,
      body:
        "Brownout made this PR to show the Guard deciding on a pin-only change.\n" +
        `It only pins runs-on to ${label}. Do not merge it.`
    }
  ];
  const prBase = await fixPrBase(gh, repo, input.to, () => resolveBaseRef(repo, options.ref, () => gh.getDefaultBranch(repo)));
  const prs = await openLanePrs({ gh, ledger, repo, baseRef: prBase, specs: prSpecs });

  const result = describeResult(input, branch, prs[LANE], changedFiles);
  const outFile = writeMigrationFile(runsDir, result);
  ledger.append("write_result", "completed", { outFile });

  return { result, outFile, reused: lanes[LANE].reused && prs[LANE].reused };
}
