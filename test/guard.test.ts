// The guard decision table. Each case changes one thing in evidence that passes.
import { describe, expect, it } from "vitest";
import { decide } from "../src/guard/decide.js";
import { GuardEvidence } from "../src/guard/types.js";
import { BASE_FILES } from "./fakes/verifierScenario.js";
import { PIN, TEST_FILE, addFile, file, passing, setBasePackageJson, setLock, setPackageJson } from "./fakes/guardEvidence.js";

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
    "a removed dependency",
    (e) =>
      setBasePackageJson(e, (t) => t.replace('"devDependencies": {', '"devDependencies": {\n    "left-pad": "^1.3.0",')),
    ["package_json"]
  ],
  [
    "a removed dependency section",
    (e) =>
      setBasePackageJson(e, (t) =>
        t.replace('"devDependencies": {', '"dependencies": {\n    "left-pad": "^1.3.0"\n  },\n  "devDependencies": {')
      ),
    ["package_json"]
  ],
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

  describe("a prerelease dependency", () => {
    const SPEC = '"@modelcontextprotocol/server": "^2.0.0-beta.1"';
    const withPrerelease = (e: GuardEvidence, headSpec: string) => {
      const add = (text: string, spec: string) =>
        text.replace('"devDependencies": {', `"devDependencies": {\n    "@modelcontextprotocol/server": "${spec}",`);
      e.basePackageJson = add(e.basePackageJson!, "^2.0.0-beta.1");
      e.diff.files[0].baseContent = e.basePackageJson;
      setPackageJson(e, (t) => add(t, headSpec));
    };
    const packageJsonStatus = (e: GuardEvidence) => decide(e).checks.find((c) => c.id === "package_json")?.status;

    it("does not block one that the change leaves as it was", () => {
      const evidence = passing();
      withPrerelease(evidence, "^2.0.0-beta.1");
      expect(evidence.headPackageJson).toContain(SPEC);
      expect(packageJsonStatus(evidence)).toBe("pass");
    });

    it("blocks one that the change raises", () => {
      const evidence = passing();
      withPrerelease(evidence, "^2.0.0-beta.2");
      expect(packageJsonStatus(evidence)).toBe("block");
    });

    it("blocks one that the change turns into another prerelease", () => {
      const evidence = passing();
      withPrerelease(evidence, "^2.0.0-rc.1");
      expect(packageJsonStatus(evidence)).toBe("block");
    });
  });

  it.each([
    ["a major bump", (t: string) => t.replace("1.61.0", "2.0.0")],
    ["a new dependency", (t: string) => t.replace('"devDependencies": {', '"devDependencies": {\n    "left-pad": "^1.3.0",')],
    ["a dependency moved from devDependencies to dependencies", (t: string) => t.replace('"devDependencies"', '"dependencies"')]
  ])("asks for review on %s", (_name, edit) => {
    const evidence = passing();
    setPackageJson(evidence, edit);

    expect(decide(evidence).verdict).toBe("review");
    expect(ids(evidence, "review")).toEqual(["review_rules"]);
  });
});
