// The Guard evidence of a real forward bump of Playwright, and the small edits the Guard tests make to it.
import type { DiffFile, GuardEvidence } from "../../src/guard/types.js";
import { BASE_FILES, BASE_SHA, FIX_FILES, FIX_PR, FIX_SHA, REPO } from "./verifierScenario.js";

export function file(name: string, base: string | null, head: string | null, extra: Partial<DiffFile> = {}): DiffFile {
  return {
    path: name,
    status: head === null ? "removed" : base === null ? "added" : "modified",
    additions: 1,
    deletions: 1,
    baseContent: base,
    headContent: head,
    baseMode: base === null ? undefined : "100644",
    headMode: head === null ? undefined : "100644",
    ...extra
  };
}

/** A real forward bump of Playwright that passes on both images. */
export function passing(): GuardEvidence {
  const jobs = () =>
    ["test", "axe"].map((name) => ({ workflowName: "CI checks", name, conclusion: "success", durationS: 1, url: "u" }));
  const runs = (sha: string) => [
    { id: 1, name: "CI checks", headSha: sha, status: "completed", conclusion: "success", url: "u" }
  ];
  const commit = (sha: string) => ({ sha, branch: "b", prNumber: 1, prUrl: "u" });
  const canaryJob = (name: string, verdict: "pass" | "environment-regression") => ({
    workflowName: "CI checks",
    name,
    verdict,
    canary: null,
    control: null
  });

  return {
    migration: {
      repo: REPO,
      baseSha: BASE_SHA,
      prNumber: FIX_PR,
      to: "ubuntu-26.04",
      outcome: "done"
    } as GuardEvidence["migration"],
    verification: {
      repo: REPO,
      prNumber: FIX_PR,
      prUrl: "u",
      baseSha: BASE_SHA,
      fixSha: FIX_SHA,
      sha7: "bbbbbbb",
      from: "ubuntu-24.04",
      to: "ubuntu-26.04",
      commits: { old: commit("old-sha"), new: commit("new-sha") },
      runs: { old: runs("old-sha"), new: runs("new-sha") },
      jobs: { old: jobs(), new: jobs() },
      gate: { projectKey: "k", pullRequest: FIX_PR, status: "OK", analysedSha: FIX_SHA, analysisDate: "d", checkedAt: "d" },
      startedAt: "d",
      completedAt: "d"
    },
    canary: {
      repo: REPO,
      baseSha: BASE_SHA,
      sha7: "aaaaaaa",
      from: "ubuntu-24.04",
      to: "ubuntu-26.04",
      timestamp: "d",
      jobs: [canaryJob("test", "pass"), canaryJob("axe", "environment-regression")]
    },
    pr: { state: "open", headSha: FIX_SHA, baseSha: BASE_SHA },
    diff: {
      mergeBaseSha: BASE_SHA,
      truncated: false,
      files: [
        file("package.json", BASE_FILES["package.json"], FIX_FILES["package.json"]),
        file("package-lock.json", BASE_FILES["package-lock.json"], FIX_FILES["package-lock.json"])
      ]
    },
    basePackageJson: BASE_FILES["package.json"],
    headPackageJson: FIX_FILES["package.json"],
    baseLockfile: BASE_FILES["package-lock.json"]
  };
}

/** Replaces the head package.json, in the diff and beside it. */
export function setPackageJson(e: GuardEvidence, edit: (text: string) => string): void {
  e.headPackageJson = edit(e.headPackageJson!);
  e.diff.files[0].headContent = e.headPackageJson;
}

/** Replaces the base package.json, in the diff and beside it. */
export function setBasePackageJson(e: GuardEvidence, edit: (text: string) => string): void {
  e.basePackageJson = edit(e.basePackageJson!);
  e.diff.files[0].baseContent = e.basePackageJson;
}

export const setLock = (e: GuardEvidence, edit: (text: string) => string) => {
  e.diff.files[1].headContent = edit(e.diff.files[1].headContent!);
};

export const addFile = (e: GuardEvidence, added: DiffFile) => {
  e.diff.files.push(added);
};

export const TEST_FILE = "test('a', () => {});\ntest('b', () => {});\n";
export const PIN = "jobs:\n  axe:\n    runs-on: ubuntu-24.04\n";
