// The fix recipes of step 33: the closed list, the refusal texts, and the Guard that does not trust a recipe name.
import { describe, expect, it } from "vitest";
import { classifyChangedPaths } from "../src/boundary/pathRules.js";
import type { Diagnosis } from "../src/crew/diagnoserWorkflow.js";
import { findRemovedToolFixSurface, type FixSurfaceItem } from "../src/diagnoser/fixSurface.js";
import { decide } from "../src/guard/decide.js";
import type { GuardEvidence } from "../src/guard/types.js";
import { DEFAULT_RECIPE, migrationRecipe, recipeById, recipeFor, type FixRecipe } from "../src/recipes/recipes.js";
import { FakeGitHubClient } from "./fakes/FakeGitHubClient.js";
import { addFile, file, passing, setPackageJson } from "./fakes/guardEvidence.js";

const item = (kind: FixSurfaceItem["kind"], path = "package.json", line = 7): FixSurfaceItem => ({
  path,
  line,
  declared: "x",
  kind
});

const diagnosis = (extra: Partial<Diagnosis> = {}): Diagnosis =>
  ({
    workflow: "CI checks",
    job: "axe",
    component: "playwright",
    kind: "os-support",
    method: "signature",
    confidence: 0.9,
    evidence: [],
    fixSurface: [item("dependency")],
    ...extra
  }) as Diagnosis;

describe("recipeFor", () => {
  it("picks npm-upgrade for a fix surface with a dependency item", () => {
    const choice = recipeFor(diagnosis({ fixSurface: [item("dependency"), item("run-step", ".github/workflows/ci.yml", 3)] }));

    expect(choice.reason).toBeUndefined();
    expect(choice.recipe?.id).toBe("npm-upgrade");
    expect(choice.recipe).toBe(DEFAULT_RECIPE);
  });

  it.each([
    ["an unknown component", diagnosis({ component: "unknown" }), "the component is unknown"],
    ["no component", diagnosis({ component: "" }), "the component is unknown"],
    ["a diagnosis that needs a human", diagnosis({ needsHuman: true }), "it is marked as needing a human"],
    ["an empty fix surface", diagnosis({ fixSurface: [] }), "the fix surface is empty"],
    [
      "only run-step items",
      diagnosis({ fixSurface: [item("run-step", ".github/workflows/ci.yml", 73)] }),
      "Only a workflow change could fix this: the fix surface has no dependency item, only .github/workflows/ci.yml:73 (run-step)."
    ],
    [
      "only npm-script items",
      diagnosis({ fixSurface: [item("npm-script", "package.json", 12)] }),
      "Only a workflow change could fix this: the fix surface has no dependency item, only package.json:12 (npm-script)."
    ]
  ])("gives a reason, and no recipe, for %s", (_name, d, reason) => {
    const choice = recipeFor(d);

    expect(choice.recipe).toBeUndefined();
    expect(choice.reason).toBe(reason);
  });

  it("gives a reason for no diagnosis at all", () => {
    expect(recipeFor(undefined)).toEqual({ reason: "the component is unknown" });
  });
});

describe("the npm-upgrade recipe", () => {
  it("is found by its id, and no other id is", () => {
    expect(recipeById("npm-upgrade")).toBe(DEFAULT_RECIPE);
    for (const id of ["made-up", "", "__proto__", "constructor", "toString"]) expect(recipeById(id)).toBeUndefined();
  });

  it("holds the rules the boundary and the Guard used before recipes", () => {
    expect(DEFAULT_RECIPE).toMatchObject({
      id: "npm-upgrade",
      surfaceKind: "dependency",
      regeneratesNpmLockfile: true,
      allowsSnapshots: true,
      maxVerdict: "pass"
    });
    expect(DEFAULT_RECIPE.editableFiles([item("dependency", "sub\\package.json"), item("dependency")])).toEqual([
      "sub/package.json",
      "package.json",
      "package-lock.json"
    ]);
  });
});

describe("the recipe of a migration result", () => {
  it("is npm-upgrade when the result names none", () => {
    expect(migrationRecipe({}).recipe).toBe(DEFAULT_RECIPE);
    expect(migrationRecipe({ recipe: undefined }).recipe).toBe(DEFAULT_RECIPE);
  });

  it.each([["made-up"], [""], [7], ["__proto__"], [null], [{}]])("is a problem for %j", (named) => {
    const found = migrationRecipe({ recipe: named });

    expect(found.recipe).toBeUndefined();
    expect(found.problem).toMatch(/^unknown fix recipe /);
  });
});

describe("the Guard does not trust the name of a recipe", () => {
  const withRecipe = (e: GuardEvidence, recipe: unknown): GuardEvidence => ({
    ...e,
    migration: { ...e.migration, recipe } as GuardEvidence["migration"]
  });

  const scenarios: Array<[string, (e: GuardEvidence) => void, string]> = [
    ["a passing fix", () => {}, "pass"],
    ["a major bump", (e) => setPackageJson(e, (t) => t.replace("1.61.0", "2.0.0")), "review"],
    ["a file outside the boundary", (e) => addFile(e, file("src/app.js", "a", "b")), "block"]
  ];

  it.each(scenarios)("gives a result without recipe and one with npm-upgrade the same decision: %s", (_name, change, verdict) => {
    const bare = passing();
    change(bare);
    const named = passing();
    change(named);

    const before = decide(bare);
    const after = decide(withRecipe(named, "npm-upgrade"));

    expect(before.verdict).toBe(verdict);
    expect(after).toEqual(before);
  });

  it.each([["made-up"], [""], [7], ["__proto__"]])("blocks the recipe %j in evidence and never passes", (named) => {
    const decision = decide(withRecipe(passing(), named));

    expect(decision.verdict).toBe("block");
    expect(decision.checks.filter((c) => c.status === "block").map((c) => c.id)).toEqual(["evidence"]);
    expect(decision.checks.find((c) => c.id === "evidence")?.detail).toContain("unknown fix recipe");
  });

  it("keeps the 14 check ids, in today's order", () => {
    expect(decide(passing()).checks.map((c) => c.id)).toEqual([
      "fix_pr",
      "evidence",
      "runs",
      "jobs_present",
      "jobs_success",
      "regression_fixed",
      "sonar_gate",
      "allowed_files",
      "no_github_changes",
      "tests_intact",
      "package_json",
      "lockfile_audit",
      "diff_size",
      "review_rules"
    ]);
  });

  it("never gives pass for a recipe whose best verdict is review, even when every check passes", () => {
    const humanOnly: FixRecipe = { ...DEFAULT_RECIPE, maxVerdict: "review" };
    const evidence = withRecipe(passing(), "npm-upgrade");

    expect(decide(evidence).verdict).toBe("pass");
    const decision = decide(evidence, (id) => (id === "npm-upgrade" ? humanOnly : undefined));

    expect(decision.verdict).toBe("review");
    expect(decision.checks.filter((c) => c.status !== "pass").map((c) => c.id)).toEqual(["review_rules"]);
    expect(decision.checks.find((c) => c.id === "review_rules")?.detail).toContain("npm-upgrade fixes always need a human");
  });

  it("still blocks a change under .github/ for a recipe that is allowed to review", () => {
    const humanOnly: FixRecipe = { ...DEFAULT_RECIPE, maxVerdict: "review" };
    const evidence = withRecipe(passing(), "npm-upgrade");
    addFile(evidence, file(".github/workflows/ci.yml", "a", "b"));

    const decision = decide(evidence, () => humanOnly);

    expect(decision.verdict).toBe("block");
    expect(decision.checks.filter((c) => c.status === "block").map((c) => c.id)).toEqual(["allowed_files", "no_github_changes"]);
  });
});

describe("the boundary with the recipe passed in", () => {
  it("refuses an agent's change under .github/", () => {
    const { violations } = classifyChangedPaths([".github/workflows/ci.yml", "package.json"], [item("dependency")], DEFAULT_RECIPE);

    expect(violations.length).toBeGreaterThan(0);
    expect(violations.join("\n")).toContain(".github/workflows/ci.yml");
  });

  it("allows only the recipe's files, and snapshots only when the recipe says so", () => {
    const files = ["package.json", "package-lock.json", "test/__snapshots__/a.snap"];
    const surface = [item("dependency")];

    const allowed = classifyChangedPaths(files, surface, DEFAULT_RECIPE);
    const refused = classifyChangedPaths(files, surface, { ...DEFAULT_RECIPE, allowsSnapshots: false });

    expect(allowed.violations).toEqual([]);
    expect(allowed.tierReasons.length).toBeGreaterThan(0);
    expect(refused.violations.join("\n")).toContain("__snapshots__");
  });
});

describe("directRunLines, through findRemovedToolFixSurface", () => {
  const BASH = "bash: line 1: tsc: command not found";

  const surfaceOf = async (workflow: string) => {
    const gh = new FakeGitHubClient("a".repeat(40), { ".github/workflows/ci.yml": workflow });
    return findRemovedToolFixSurface("o/r", "a".repeat(40), "tsc", "typescript", BASH, "ubuntu-26.04", gh);
  };
  const lines = (r: { fixSurface: FixSurfaceItem[] }) => r.fixSurface.map((f) => [f.line, f.kind, f.declared]);

  it("finds `run: tsc`", async () => {
    const found = await surfaceOf("jobs:\n  a:\n    steps:\n      run: tsc\n");

    expect(lines(found)).toEqual([[4, "run-step", "run: tsc"]]);
  });

  it("finds `- run: tsc`", async () => {
    const found = await surfaceOf("jobs:\n  a:\n    steps:\n      - run: tsc --noEmit\n");

    expect(lines(found)).toEqual([[4, "run-step", "- run: tsc --noEmit"]]);
  });

  it("finds a call inside a `run: |` block, and not the lines after it", async () => {
    const found = await surfaceOf(
      "jobs:\n  a:\n    steps:\n      - run: |\n          echo hi\n          tsc -p .\n      - run: echo tsc\n"
    );

    expect(lines(found)).toEqual([[6, "run-step", "tsc -p ."]]);
  });

  it("does not find `run: |` itself or a tool called through npx", async () => {
    const found = await surfaceOf("steps:\n  - run: |\n      npx tsc\n  - run: npx tsc\n");

    expect(found.fixSurface).toEqual([]);
  });

  it("reads a line of 100,000 spaces in under one second", async () => {
    const started = Date.now();
    const found = await surfaceOf(`steps:\n${" ".repeat(100_000)}\n  - run: tsc\n${" ".repeat(100_000)}run:\n`);

    expect(Date.now() - started).toBeLessThan(1000);
    expect(lines(found)).toEqual([[3, "run-step", "- run: tsc"]]);
  });
});
