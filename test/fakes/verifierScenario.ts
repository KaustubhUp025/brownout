// A fix PR with a forward Playwright bump on top of a canary base, plus scripted runs and gate.
import fs from "node:fs";
import path from "node:path";
import type { CanaryResult } from "../../src/canary/canary.js";
import type { SonarClient } from "../../src/verifier/sonar.js";
import { FakeGitHubClient } from "./FakeGitHubClient.js";

export const REPO = "KaustubhUp025/keep-a-changelog";
export const BASE_SHA = "a".repeat(40);
export const FIX_SHA = "b".repeat(40);
export const FIX_PR = 7;

/** Short verifier waits, so no test sits through the production settle window. */
export const FAST_VERIFY = { pollIntervalMs: 10, settleWindowMs: 20, timeoutMs: 500, gateTimeoutMs: 200 };

const packageJson = (playwright: string) =>
  `{\n  "scripts": { "test": "playwright test" },\n  "devDependencies": {\n    "@playwright/test": "^${playwright}"\n  }\n}\n`;

const lockfile = (playwright: string) =>
  JSON.stringify(
    {
      lockfileVersion: 3,
      packages: {
        "": { devDependencies: { "@playwright/test": `^${playwright}` } },
        "node_modules/@playwright/test": {
          version: playwright,
          resolved: `https://registry.npmjs.org/@playwright/test/-/test-${playwright}.tgz`,
          integrity: `sha512-${playwright}`
        }
      }
    },
    null,
    2
  );

export const BASE_FILES = {
  ".github/workflows/ci.yml":
    "name: CI checks\njobs:\n  test:\n    runs-on: ubuntu-latest\n  axe:\n    runs-on: ubuntu-latest\n",
  "package.json": packageJson("1.60.0"),
  "package-lock.json": lockfile("1.60.0")
};

export const FIX_FILES = {
  ...BASE_FILES,
  "package.json": packageJson("1.61.0"),
  "package-lock.json": lockfile("1.61.0")
};

export function fixGitHub(): FakeGitHubClient {
  const gh = new FakeGitHubClient(BASE_FILES, BASE_SHA);
  gh.setCommit(FIX_SHA, BASE_SHA, FIX_FILES);
  gh.prs.set(FIX_PR, {
    number: FIX_PR,
    html_url: `https://github.com/${REPO}/pull/${FIX_PR}`,
    state: "open",
    draft: true,
    head: { sha: FIX_SHA, ref: "tm/fix/aaaaaaa/playwright", repo: REPO },
    base: { ref: "main", sha: BASE_SHA }
  });
  return gh;
}

export interface LaneScript {
  status?: string;
  /** Conclusion of the axe job; the run fails with it. */
  axe?: string;
}

/** Each verification branch head gets one run with a `test` and an `axe` job the first time it is listed. */
export function scriptRuns(gh: FakeGitHubClient, script: { old?: LaneScript; new?: LaneScript } = {}): void {
  gh.listWorkflowRuns = async (_repo, headSha) => {
    const existing = Array.from(gh.runs.values()).filter((r) => r.head_sha === headSha);
    if (existing.length > 0) return existing;

    const ref = Array.from(gh.refs.values()).find((r) => r.object.sha === headSha);
    const lane = ref?.ref.endsWith("ubuntu-26.04") ? "new" : "old";
    const { status = "completed", axe = "success" } = script[lane] ?? {};
    const run = gh.addWorkflowRun({
      name: "CI checks",
      head_sha: headSha,
      status,
      conclusion: status === "completed" ? axe : null
    });
    gh.addJob(run.id, { name: "test", status, conclusion: "success" });
    const job = gh.addJob(run.id, { name: "axe", status, conclusion: axe });
    gh.setLog(job.id, "ERROR: the axe job failed");
    return [run];
  };
}

export function fakeSonar(analysedSha = FIX_SHA, status = "OK"): SonarClient {
  return {
    getPullRequestAnalysis: async () => ({ analysedSha, analysisDate: "2026-12-20T00:00:00Z" }),
    getGateStatus: async () => status
  };
}

export function writeInputs(dir: string): { migrationPath: string; canaryPath: string } {
  const migrationPath = path.join(dir, "migration.json");
  const canaryPath = path.join(dir, "canary.json");
  const canaryJob = (name: string, verdict: "pass" | "environment-regression") => ({
    workflowName: "CI checks",
    name,
    verdict,
    canary: null,
    control: null
  });
  const canary: CanaryResult = {
    repo: REPO,
    baseSha: BASE_SHA,
    sha7: BASE_SHA.slice(0, 7),
    from: "ubuntu-24.04",
    to: "ubuntu-26.04",
    timestamp: "2026-12-18T00:00:00Z",
    jobs: [canaryJob("test", "pass"), canaryJob("axe", "environment-regression")]
  };
  const migration = { repo: REPO, baseSha: BASE_SHA, prNumber: FIX_PR, to: "ubuntu-26.04", outcome: "done" };

  fs.writeFileSync(migrationPath, JSON.stringify(migration), "utf8");
  fs.writeFileSync(canaryPath, JSON.stringify(canary), "utf8");
  return { migrationPath, canaryPath };
}
