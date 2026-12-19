// The guard decision table. Each case changes one thing in evidence that passes.
import { describe, expect, it } from "vitest";
import { decide } from "../src/guard/decide.js";
import { DiffFile, GuardEvidence } from "../src/guard/types.js";
import { BASE_FILES, BASE_SHA, FIX_FILES, FIX_PR, FIX_SHA, REPO } from "./fakes/verifierScenario.js";

function file(name: string, base: string | null, head: string | null, extra: Partial<DiffFile> = {}): DiffFile {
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
function passing(): GuardEvidence {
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
function setPackageJson(e: GuardEvidence, edit: (text: string) => string): void {
  e.headPackageJson = edit(e.headPackageJson!);
  e.diff.files[0].headContent = e.headPackageJson;
}

const setLock = (e: GuardEvidence, edit: (text: string) => string) => {
  e.diff.files[1].headContent = edit(e.diff.files[1].headContent!);
};

const addFile = (e: GuardEvidence, added: DiffFile) => {
  e.diff.files.push(added);
};

const TEST_FILE = "test('a', () => {});\ntest('b', () => {});\n";
const PIN = "jobs:\n  axe:\n    runs-on: ubuntu-24.04\n";

/** name, change, checks expected to block */
const blocking: Array<[string, (e: GuardEvidence) => void, string[]]> = [
  [
    "a lazy pin of runs-on to ubuntu-24.04",
    (e) => addFile(e, file(".github/workflows/ci.yml", BASE_FILES[".github/workflows/ci.yml"], PIN)),
    ["allowed_files", "no_github_changes"]
  ],
  ["a downgrade", (e) => setPackageJson(e, (t) => t.replace("1.61.0", "1.50.0")), ["package_json"]],
  ["a locked-only downgrade", (e) => setLock(e, (t) => t.replaceAll("1.61.0", "1.59.0")), ["lockfile_audit"]],
  ["a prerelease", (e) => setPackageJson(e, (t) => t.replace("1.61.0", "1.61.0-beta.1")), ["package_json"]],
  ["a version that cannot be compared", (e) => setPackageJson(e, (t) => t.replace("^1.61.0", "latest")), ["package_json"]],
  ["a script change", (e) => setPackageJson(e, (t) => t.replace("playwright test", "true")), ["package_json"]],
  [
    "a deleted test",
    (e) => addFile(e, file("test/a.test.js", TEST_FILE, null)),
    ["allowed_files", "tests_intact"]
  ],
  [
    "a skipped test",
    (e) => addFile(e, file("test/a.test.js", TEST_FILE, TEST_FILE.replace("test(", "test.skip("))),
    ["allowed_files", "tests_intact"]
  ],
  ["a file outside the boundary", (e) => addFile(e, file("src/app.js", "a", "b")), ["allowed_files"]],
  [
    "a symlink",
    (e) => {
      e.diff.files[0].headMode = "120000";
    },
    ["allowed_files"]
  ],
  [
    "an untrusted lockfile URL",
    (e) => setLock(e, (t) => t.replace("https://registry.npmjs.org/", "https://evil.example/")),
    ["lockfile_audit"]
  ],
  [
    "a removed lockfile",
    (e) => {
      e.diff.files[1] = file("package-lock.json", BASE_FILES["package-lock.json"], null);
    },
    ["allowed_files", "lockfile_audit"]
  ],
  [
    "dependencies changed without the lockfile",
    (e) => {
      e.diff.files.pop();
    },
    ["lockfile_audit"]
  ],
  [
    "a truncated diff",
    (e) => {
      e.diff.truncated = true;
    },
    ["allowed_files"]
  ],
  [
    "more than 400 changed lines",
    (e) => {
      e.diff.files[0].additions = 400;
    },
    ["diff_size"]
  ],
  [
    "more than 10 changed files",
    (e) => {
      for (let i = 0; i < 9; i++) addFile(e, file(`__snapshots__/${i}.snap`, "a", "b"));
    },
    ["diff_size"]
  ],
  [
    "a missing job",
    (e) => {
      e.verification.jobs.new.pop();
    },
    ["jobs_present", "regression_fixed"]
  ],
  [
    "a canary job missing from both images",
    (e) => {
      e.verification.jobs.old.shift();
      e.verification.jobs.new.shift();
    },
    ["jobs_present"]
  ],
  [
    "an empty job list",
    (e) => {
      e.verification.jobs = { old: [], new: [] };
    },
    ["jobs_present", "jobs_success", "regression_fixed"]
  ],
  ...["skipped", "neutral", "cancelled"].map((conclusion): [string, (e: GuardEvidence) => void, string[]] => [
    `a ${conclusion} job`,
    (e) => {
      e.verification.jobs.old[0].conclusion = conclusion;
    },
    ["jobs_success"]
  ]),
  [
    "a failed run",
    (e) => {
      e.verification.runs.new[0].conclusion = "startup_failure";
    },
    ["runs"]
  ],
  [
    "a canary with no regressed job",
    (e) => {
      e.canary.jobs[1].verdict = "pass";
    },
    ["regression_fixed"]
  ],
  [
    "a head that moved after verification",
    (e) => {
      e.pr.headSha = "c".repeat(40);
    },
    ["fix_pr"]
  ],
  [
    "a closed PR",
    (e) => {
      e.pr.state = "closed";
    },
    ["fix_pr"]
  ],
  [
    "a gate that is OK for another commit",
    (e) => {
      e.verification.gate.analysedSha = "c".repeat(40);
    },
    ["sonar_gate"]
  ],
  [
    "a failed gate",
    (e) => {
      e.verification.gate.status = "ERROR";
    },
    ["sonar_gate"]
  ],
  [
    "a canary for another base",
    (e) => {
      e.canary.baseSha = "c".repeat(40);
    },
    ["evidence"]
  ]
];

const ids = (e: GuardEvidence, status: string) =>
  decide(e)
    .checks.filter((c) => c.status === status)
    .map((c) => c.id);

describe("guard decision", () => {
  it("passes a real forward bump", () => {
    const decision = decide(passing());
    expect(decision.checks.filter((c) => c.status !== "pass")).toEqual([]);
    expect(decision.verdict).toBe("pass");
  });

  it("passes the same jobs listed in a different order on the two images", () => {
    const evidence = passing();
    evidence.verification.jobs.new.reverse();

    expect(decide(evidence).verdict).toBe("pass");
  });

  it.each(blocking)("blocks %s", (_name, change, expected) => {
    const evidence = passing();
    change(evidence);

    expect(decide(evidence).verdict).toBe("block");
    expect(ids(evidence, "block")).toEqual(expected);
  });

  it.each([
    ["a major bump", (t: string) => t.replace("1.61.0", "2.0.0")],
    ["a new dependency", (t: string) => t.replace('"devDependencies": {', '"devDependencies": {\n    "left-pad": "^1.3.0",')]
  ])("asks for review on %s", (_name, edit) => {
    const evidence = passing();
    setPackageJson(evidence, edit);

    expect(decide(evidence).verdict).toBe("review");
    expect(ids(evidence, "review")).toEqual(["review_rules"]);
  });
});
