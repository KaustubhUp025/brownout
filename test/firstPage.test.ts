import { describe, expect, it } from "vitest";
import type { Provenance } from "../src/guard/provenance.js";
import type { ReportFacts, TargetResult } from "../src/report/facts.js";
import { firstPage } from "../src/report/firstPage.js";

const NIGHT = "20261222T140000Z-abcd";
const PR = "https://github.com/o/r/pull/3";

const facts = (extra: Partial<ReportFacts> = {}): ReportFacts => ({
  nightId: NIGHT,
  problems: [],
  aliveMs: 0,
  heartbeats: 0,
  gaps: [],
  resumes: 0,
  workCycles: 0,
  unchangedCycles: 0,
  failedCycles: 0,
  results: [],
  rechecks: [],
  recheckRegressions: [],
  wrong: [],
  remediations: [],
  stageFailures: 0,
  handoffs: [],
  needsHuman: false,
  budgetReached: false,
  cost: { recordedUsd: 0, unknownRuns: 0, countedUsd: 0 },
  notCovered: [],
  ...extra
});

const regressed = (name = "build") => ({ workflowName: "CI", name, verdict: "environment-regression" });
const job = (verdict: string) => ({ workflowName: "CI", name: "axe", verdict });
const check = (id: string, status = "block") => ({ id, status, detail: `${id} detail` });
const canary = (...jobs: object[]) => ({ from: "ubuntu-24.04", to: "ubuntu-26.04", jobs });
const diagnosis = (extra: object = {}) => ({
  workflow: "CI",
  job: "build",
  component: "typescript",
  kind: "version-upgrade",
  method: "signature",
  fixSurface: [],
  ...extra
});

function target(repo: string, data: Record<string, object>, options: { reused?: boolean; fix?: Provenance; baseSha?: string } = {}): TargetResult {
  const stages = Object.fromEntries(
    Object.entries(data).map(([stage, d]) => [stage, { detail: "", reused: options.reused === true && stage === "migrate", data: d as Record<string, any> }])
  );
  return { repo, baseSha: options.baseSha ?? "a".repeat(40), stages, fix: options.fix };
}

const merged = (extra: object = {}): Provenance => ({
  outcome: "merged",
  base: "ready/ubuntu-26.04",
  headAtMerge: "b".repeat(40),
  headMatches: true,
  checksAtMerge: [],
  statusesAtMerge: [],
  sonarPinned: true,
  guardGreen: true,
  forkMainUnchanged: true,
  mergeIntoReady: true,
  ...extra
});

const migrated = { outcome: "done", prUrl: PR, prNumber: 3 };
const ref = { label: "#3", url: PR };

/** The one row of a night with one result. */
function rowOf(result: TargetResult) {
  const page = firstPage(facts({ results: [result] }));
  return { page, row: [...page.needsYou, ...page.others][0], where: page.needsYou.length > 0 ? "needsYou" : "others" };
}

describe("firstPage rows", () => {
  it("puts a merged fix whose proofs hold and whose Guard passed among the others", () => {
    const { row, where } = rowOf(target("o/r", { canary: canary(regressed()), migrate: migrated, guard: { verdict: "pass", checks: [] } }, { fix: merged() }));
    expect(where).toBe("others");
    expect(row).toEqual({ repo: "r", status: "Merged", tone: "pass", what: [ref, " into ready/ubuntu-26.04"] });
  });

  it("asks to check a merge when a proof does not hold or the Guard did not pass", () => {
    const next = [ref, " was merged, but not every proof holds."];
    for (const [guard, fix] of [
      [{ verdict: "pass", checks: [] }, merged({ headMatches: false })],
      [{ verdict: "review", checks: [] }, merged()],
      [{ verdict: "block", checks: [] }, merged()]
    ] as const) {
      const { row, where } = rowOf(target("o/r", { canary: canary(regressed()), migrate: migrated, guard }, { fix }));
      expect(where).toBe("needsYou");
      expect(row).toMatchObject({ status: "Check the merge", tone: "block", next });
    }
  });

  it("blocks a fix with failing tests, or names the failing checks", () => {
    const blocked = (checks: object[], reused = false) =>
      rowOf(target("o/r", { canary: canary(regressed()), migrate: migrated, guard: { verdict: "block", checks } }, { reused })).row;

    for (const id of ["runs", "jobs_success", "regression_fixed"]) {
      const row = blocked([check("review_rules"), check(id)]);
      expect(row).toMatchObject({ status: "Blocked", tone: "block", next: ["Do not merge ", ref, ": ", "its jobs do not all pass."] });
    }
    expect(blocked([check("review_rules"), check("diff_size"), check("fine", "pass")]).next).toEqual([
      "Do not merge ",
      ref,
      ": ",
      "the Merge Guard blocked it (review_rules, diff_size)."
    ]);
    expect(blocked([check("diff_size")], true).next).toEqual([
      "Do not merge ",
      ref,
      ", a fix from an earlier run: ",
      "the Merge Guard blocked it (diff_size)."
    ]);
  });

  it("says a merged fix from an earlier run, and only for a merged row", () => {
    const done = (reused: boolean) =>
      rowOf(target("o/r", { canary: canary(regressed()), migrate: migrated, guard: { verdict: "pass", checks: [] } }, { fix: merged(), reused })).row;

    expect(done(true)).toEqual({ repo: "r", status: "Merged", tone: "pass", what: [ref, " into ready/ubuntu-26.04, a fix from an earlier run"] });
    expect(done(false).what).toEqual([ref, " into ready/ubuntu-26.04"]);
  });

  it("has the row Closed for a pull request closed without a merge, whatever the Guard passed or asked for", () => {
    const closed = (verdict: string) =>
      rowOf(target("o/r", { canary: canary(regressed()), migrate: migrated, guard: { verdict, checks: [] } }, { fix: { outcome: "closed" } })).row;

    for (const verdict of ["review", "pass"]) {
      expect(closed(verdict)).toMatchObject({ status: "Closed", tone: "review", next: [ref, " was closed without a merge."] });
    }
  });

  it("keeps a blocked fix Blocked when the pull request is closed", () => {
    const { row } = rowOf(
      target("o/r", { canary: canary(regressed()), migrate: migrated, guard: { verdict: "block", checks: [check("diff_size")] } }, { fix: { outcome: "closed" } })
    );
    expect(row).toMatchObject({ status: "Blocked", tone: "block", next: ["Do not merge ", ref, ": ", "the Merge Guard blocked it (diff_size)."] });
  });

  it("says its jobs do not all pass when a run or job is missing, not only when a test fails", () => {
    const { row } = rowOf(
      target("o/r", { canary: canary(regressed()), migrate: migrated, guard: { verdict: "block", checks: [check("runs", "block")] } })
    );
    expect(row.next).toEqual(["Do not merge ", ref, ": ", "its jobs do not all pass."]);
    expect(JSON.stringify(row)).not.toContain("tests still fail");
  });

  it("asks for a decision on a Guard review", () => {
    const { row } = rowOf(target("o/r", { canary: canary(regressed()), migrate: migrated, guard: { verdict: "review", checks: [] } }));
    expect(row).toMatchObject({ status: "Your decision", tone: "review", next: ["Review ", ref, " and decide."] });
  });

  it("says what is left to do after a Guard pass", () => {
    const passed = (fix?: Provenance) => rowOf(target("o/r", { canary: canary(regressed()), migrate: migrated, guard: { verdict: "pass", checks: [] } }, { fix })).row;

    expect(passed({ outcome: "closed" })).toMatchObject({ status: "Closed", tone: "review", next: [ref, " was closed without a merge."] });
    expect(passed({ outcome: "waiting", autoMerge: true })).toMatchObject({
      status: "Not merged",
      tone: "review",
      next: [ref, " passed, but GitHub has not merged it yet."]
    });
    for (const fix of [undefined, { outcome: "unknown", reason: "offline" } as const]) {
      expect(passed(fix)).toMatchObject({ status: "Not merged", next: [ref, " passed; its merge state was not read."] });
    }
  });

  it("does not link a pull request outside github.com, and says the fix without a number", () => {
    const row = (migrate: object) => rowOf(target("o/r", { canary: canary(regressed()), migrate, guard: { verdict: "review", checks: [] } })).row;

    expect(row({ prUrl: "https://evil.example/pull/1", prNumber: 1 }).next).toEqual(["Review ", "#1", " and decide."]);
    expect(row({ prUrl: "javascript:alert(1)", prNumber: 1 }).next).toEqual(["Review ", "#1", " and decide."]);
    expect(row({ prUrl: PR }).next).toEqual(["Review ", { label: "the fix", url: PR }, " and decide."]);
  });

  it("has a regression without a verdict not finished when there is a pull request, else no fix", () => {
    const unfinished = rowOf(target("o/r", { canary: canary(regressed()), migrate: migrated })).row;
    expect(unfinished).toMatchObject({ status: "Not finished", tone: "review", next: [ref, " was not checked to the end."] });

    const noFix = rowOf(target("o/r", { canary: canary(regressed()), migrate: { outcome: "no-change" } })).row;
    expect(noFix).toMatchObject({ status: "No fix", tone: "review", next: ["Decide; there is no tested suggestion."] });
    expect(rowOf(target("o/r", { canary: canary(regressed()) })).row.status).toBe("No fix");
  });

  it("has no result when the canary result is missing or unreadable", () => {
    const what = ["The comparison has no readable result."];
    expect(rowOf(target("o/r", {})).row).toEqual({ repo: "r", status: "No result", tone: "review", what });
    const unreadable = target("o/r", {});
    unreadable.stages.canary = { detail: "", reused: false, data: null };
    const { row } = rowOf(unreadable);
    expect(row).toEqual({ repo: "r", status: "No result", tone: "review", what });
    expect(row).not.toHaveProperty("next");
    expect(JSON.stringify(row)).not.toContain("not known");
  });

  it("puts a night whose only canary result is unreadable among the rows that need you", () => {
    const unreadable = target("o/r", {});
    unreadable.stages.canary = { detail: "", reused: false, data: null };
    const page = firstPage(facts({ results: [unreadable] }));

    expect(page.sentence).toBe("Good morning. No fix is merged. 1 repository needs you.");
    expect(page.scope).toEqual(["1 repository"]);
    expect(page.others).toEqual([]);
    expect(page.needsYou).toEqual([{ repo: "r", status: "No result", tone: "review", what: ["The comparison has no readable result."] }]);
  });

  it("puts a night without a regression among the others, quiet", () => {
    const { row, where } = rowOf(target("o/r", { canary: canary(job("pass"), { ...job("pass"), name: "build" }) }));
    expect(where).toBe("others");
    expect(row).toEqual({ repo: "r", status: "No regression", tone: "quiet", what: ["every compared job passes on both images"] });
  });

  it("does not judge a job that fails on both images or has no clear result", () => {
    const what = (...jobs: object[]) => rowOf(target("o/r", { canary: canary(...jobs) })).row;

    expect(what(job("both-fail"), job("pass"))).toMatchObject({ status: "Not judged", tone: "quiet", what: ["fails on both images"] });
    expect(what(job("both-fail"), job("incomplete"))).toMatchObject({ status: "Not judged", what: ["no clear result"] });
    expect(what()).toMatchObject({ status: "Not judged", what: ["no clear result"] });
  });
});

describe("firstPage what", () => {
  const withDiagnoses = (diagnoses: object[], jobs: object[] = [regressed()], extra: Record<string, object> = {}) =>
    rowOf(target("o/r", { canary: canary(...jobs), diagnose: { diagnoses }, migrate: { outcome: "no-change" }, ...extra })).row.what;

  it("writes one sentence per diagnosis kind", () => {
    expect(withDiagnoses([diagnosis({ kind: "os-support", component: "pg" })])).toEqual(["pg does not support ubuntu-26.04."]);
    expect(withDiagnoses([diagnosis({ kind: "removed-tool", signatureId: "removed-tool-tsc" })])).toEqual(["tsc is no longer installed on ubuntu-26.04."]);
    expect(withDiagnoses([diagnosis({ kind: "removed-tool", component: "typescript" })])).toEqual(["typescript is no longer installed on ubuntu-26.04."]);
    expect(withDiagnoses([diagnosis()])).toEqual(["Likely cause: typescript (version-upgrade)."]);
    expect(withDiagnoses([diagnosis({ method: "llm" })])).toEqual(["Likely cause: typescript (version-upgrade). Read from the log by a model."]);
  });

  it("says the cause is not known without a diagnosis or with an unknown component", () => {
    expect(withDiagnoses([])).toEqual(["The cause is not known."]);
    expect(withDiagnoses([diagnosis({ component: "unknown" })])).toEqual(["The cause is not known."]);
  });

  it("names each different sentence once and counts the jobs", () => {
    const jobs = [regressed("build"), regressed("lint"), regressed("test")];
    const diagnoses = [diagnosis(), diagnosis({ job: "lint" }), diagnosis({ job: "test", kind: "os-support", component: "pg" })];
    expect(withDiagnoses(diagnoses, jobs)).toEqual(["Likely cause: typescript (version-upgrade). pg does not support ubuntu-26.04 (3 jobs)."]);
  });

  it("puts the count of several jobs with one cause inside the sentence", () => {
    const jobs = [regressed("build"), regressed("lint")];
    const same = [diagnosis({ kind: "os-support", component: "playwright" }), diagnosis({ job: "lint", kind: "os-support", component: "playwright" })];
    expect(withDiagnoses(same, jobs)).toEqual(["playwright does not support ubuntu-26.04 (2 jobs)."]);
    expect(withDiagnoses([], jobs)).toEqual(["The cause is not known (2 jobs)."]);
    expect(withDiagnoses([diagnosis({ method: "llm" }), diagnosis({ job: "lint", method: "llm" })], jobs)).toEqual([
      "Likely cause: typescript (version-upgrade). Read from the log by a model (2 jobs)."
    ]);
  });
});

describe("firstPage suggestion for no fix", () => {
  const runStep = (declared: string) => ({ path: ".github/workflows/ci.yml", line: 12, declared, kind: "run-step" });
  const script = { path: "package.json", line: 7, declared: "tsc -b", kind: "npm-script" };
  const next = (d: object) => rowOf(target("o/r", { canary: canary(regressed()), diagnose: { diagnoses: [diagnosis(d)] }, migrate: { outcome: "no-change" } })).row.next;
  const removed = { kind: "removed-tool", signatureId: "removed-tool-tsc" };

  it("changes the run step only for the exact line `run: <tool>`", () => {
    for (const declared of ["run: tsc", "- run: tsc"]) {
      expect(next({ ...removed, fixSurface: [runStep(declared)] })).toEqual(["Change .github/workflows/ci.yml:12 to npx --no-install tsc (not tested)."]);
    }
    for (const declared of ["run: tsc && npm test", "run: eslint", "run: tsc --noEmit"]) {
      expect(next({ ...removed, fixSurface: [runStep(declared)] })).toEqual(["Decide; there is no tested suggestion."]);
    }
  });

  it("adds the package when only npm scripts call a tool the project does not declare", () => {
    const reason = "package.json does not declare `typescript`";
    expect(next({ ...removed, reason, fixSurface: [script] })).toEqual(["Add typescript to package.json (not tested)."]);
    expect(next({ ...removed, reason: "something else", fixSurface: [script] })).toEqual(["Decide; there is no tested suggestion."]);
    expect(next({ ...removed, reason, fixSurface: [script, runStep("run: tsc")] })).toEqual(["Change .github/workflows/ci.yml:12 to npx --no-install tsc (not tested)."]);
    expect(next({ kind: "version-upgrade", reason, fixSurface: [script] })).toEqual(["Decide; there is no tested suggestion."]);
  });

  it("has no suggestion without a surface", () => {
    expect(next({ ...removed })).toEqual(["Decide; there is no tested suggestion."]);
  });
});

describe("firstPage sentence", () => {
  const mergedResult = (repo: string) =>
    target(repo, { canary: canary(regressed()), migrate: migrated, guard: { verdict: "pass", checks: [] } }, { fix: merged() });
  const reviewResult = (repo: string) => target(repo, { canary: canary(regressed()), migrate: migrated, guard: { verdict: "review", checks: [] } });

  it("uses the singular for one and the plural for more", () => {
    expect(firstPage(facts({ results: [mergedResult("o/a"), reviewResult("o/b")] })).sentence).toBe("Good morning. 1 fix is merged. 1 repository needs you.");
    const many = [mergedResult("o/a"), mergedResult("o/b"), reviewResult("o/c"), reviewResult("o/d")];
    expect(firstPage(facts({ results: many })).sentence).toBe("Good morning. 2 fixes are merged. 2 repositories need you.");
  });

  it("says none when nothing is merged and nothing needs you", () => {
    expect(firstPage(facts()).sentence).toBe("Good morning. No fix is merged. No repository needs you.");
  });

  it("counts the different repositories that need you, and only the rows with the status Merged", () => {
    const twice = [reviewResult("o/a"), { ...reviewResult("o/a"), baseSha: "c".repeat(40) }, reviewResult("o/b")];
    expect(firstPage(facts({ results: twice })).sentence).toBe("Good morning. No fix is merged. 2 repositories need you.");
    const quiet = target("o/q", { canary: canary(job("pass")) });
    expect(firstPage(facts({ results: [quiet] })).sentence).toBe("Good morning. No fix is merged. No repository needs you.");
  });
});

describe("firstPage names", () => {
  const review = (repo: string, baseSha?: string) =>
    target(repo, { canary: canary(regressed()), migrate: migrated, guard: { verdict: "review", checks: [] } }, { baseSha });

  it("drops the owner", () => {
    expect(firstPage(facts({ results: [review("octo/kiwi")] })).needsYou[0].repo).toBe("kiwi");
  });

  it("adds owner and SHA when two owners have the same name or one repo has several results", () => {
    const sameName = firstPage(facts({ results: [review("a/kiwi", "1".repeat(40)), review("b/kiwi", "2".repeat(40)), review("a/plum")] }));
    expect(sameName.needsYou.map((r) => r.repo)).toEqual(["a/kiwi at 1111111", "b/kiwi at 2222222", "plum"]);

    const several = firstPage(facts({ results: [review("a/kiwi", "1".repeat(40)), review("a/kiwi", "2".repeat(40))] }));
    expect(several.needsYou.map((r) => r.repo)).toEqual(["a/kiwi at 1111111", "a/kiwi at 2222222"]);
  });
});

describe("firstPage order", () => {
  it("puts blocks first in the order of the results, then the others as Merged, No regression, Not judged", () => {
    const review = (repo: string) => target(repo, { canary: canary(regressed()), migrate: migrated, guard: { verdict: "review", checks: [] } });
    const blocked = (repo: string) => target(repo, { canary: canary(regressed()), migrate: migrated, guard: { verdict: "block", checks: [] } });
    const done = (repo: string) => target(repo, { canary: canary(regressed()), migrate: migrated, guard: { verdict: "pass", checks: [] } }, { fix: merged() });
    const quiet = (repo: string) => target(repo, { canary: canary(job("pass")) });
    const unjudged = (repo: string) => target(repo, { canary: canary(job("both-fail")) });

    const page = firstPage(
      facts({ results: [unjudged("o/n1"), review("o/r1"), quiet("o/q1"), blocked("o/b1"), done("o/m1"), review("o/r2"), blocked("o/b2"), unjudged("o/n2"), quiet("o/q2"), done("o/m2")] })
    );

    expect(page.needsYou.map((r) => r.repo)).toEqual(["b1", "b2", "r1", "r2"]);
    expect(page.others.map((r) => r.repo)).toEqual(["m1", "m2", "q1", "q2", "n1", "n2"]);
  });
});

describe("firstPage date, scope, warnings and run", () => {
  it("writes the date of the start in UTC, or the night id", () => {
    expect(firstPage(facts({ startedAt: "2026-12-22T14:26:00.000Z" })).date).toBe("22 December 2026");
    expect(firstPage(facts({ startedAt: "2026-01-05T23:59:59.000Z" })).date).toBe("5 January 2026");
    expect(firstPage(facts()).date).toBe(NIGHT);
    expect(firstPage(facts({ startedAt: "not a time" })).date).toBe(NIGHT);
  });

  it("names the repositories and the images of the first readable canary result", () => {
    const unreadable = target("o/a", {});
    unreadable.stages.canary = { detail: "", reused: false, data: null };
    const second = target("o/b", { canary: canary(job("pass")) });
    const third = target("o/b", { canary: { from: "x", to: "y", jobs: [] } });
    expect(firstPage(facts({ results: [unreadable, second, third] })).scope).toEqual(["2 repositories", "ubuntu-24.04 to ubuntu-26.04"]);
    expect(firstPage(facts({ results: [second] })).scope).toEqual(["1 repository", "ubuntu-24.04 to ubuntu-26.04"]);
    expect(firstPage(facts()).scope).toEqual([]);
    expect(firstPage(facts({ results: [unreadable] })).scope).toEqual(["1 repository"]);
  });

  it("takes the warnings from the problems", () => {
    expect(firstPage(facts({ problems: ["a", "b"] })).warnings).toEqual(["a", "b"]);
  });

  it("writes the run with the time and the cost only when nothing else is to be said", () => {
    const base = { startedAt: "2026-12-22T14:26:00.000Z", aliveMs: (6 * 60 + 11) * 60_000, cost: { recordedUsd: 0.0078, unknownRuns: 0, countedUsd: 0.0078 } };
    expect(firstPage(facts({ ...base, finishedAt: "2026-12-22T21:26:00.000Z" })).run).toBe("14:26 to 21:26 UTC, alive 6 h 11 min. Recorded cost $0.0078.");
    expect(firstPage(facts(base)).run).toBe("Started 14:26 UTC, no recorded end, alive 6 h 11 min. Recorded cost $0.0078.");
  });

  it("says what went wrong, singular and plural", () => {
    const one = facts({
      startedAt: "2026-12-22T14:26:00.000Z",
      resumes: 1,
      failedCycles: 1,
      stageFailures: 1,
      gaps: [{ from: "a", to: "b" }],
      recheckRegressions: ["x"],
      budgetReached: true,
      cost: { recordedUsd: 0.0078, unknownRuns: 1, countedUsd: 0.1 }
    });
    expect(firstPage(one).run).toBe(
      "Started 14:26 UTC, no recorded end, alive 0 h 0 min. Stopped once and resumed. 1 round failed. 1 stage failure. 1 gap in the log of more than 10 minutes. " +
        "1 job that passed before stopped passing. The budget was reached. Recorded cost $0.0078. 1 run has no recorded cost."
    );
    const many = facts({
      startedAt: "2026-12-22T14:26:00.000Z",
      resumes: 2,
      failedCycles: 3,
      stageFailures: 7,
      gaps: [{ from: "a", to: "b" }, { from: "c", to: "d" }],
      recheckRegressions: ["x", "y"],
      cost: { recordedUsd: 1, unknownRuns: 2, countedUsd: 1 }
    });
    expect(firstPage(many).run).toBe(
      "Started 14:26 UTC, no recorded end, alive 0 h 0 min. Stopped 2 times and resumed. 3 rounds failed. 7 stage failures. 2 gaps in the log of more than 10 minutes. " +
        "2 jobs that passed before stopped passing. Recorded cost $1.0000. 2 runs have no recorded cost."
    );
  });
});
