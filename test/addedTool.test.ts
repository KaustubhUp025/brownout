import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkBoundary } from "../src/boundary/index.js";
import { runVerifierWorkflow } from "../src/crew/verifierWorkflow.js";
import { decide } from "../src/guard/decide.js";
import { runGuard } from "../src/guard/run.js";
import type { GuardEvidence } from "../src/guard/types.js";
import { addedToolProblems, addedToolProblemsByFile } from "../src/recipes/addedTool.js";
import { recipeFor, recipeById } from "../src/recipes/recipes.js";
import type { Diagnosis } from "../src/crew/diagnoserWorkflow.js";
import { CheckpointStore } from "../src/store/checkpointStore.js";
import { FakeGitHubClient } from "./fakes/FakeGitHubClient.js";
import { FakeLockfileRegenerator } from "./fakes/FakeLockfileRegenerator.js";
import { file, passing } from "./fakes/guardEvidence.js";
import { BASE_FILES, BASE_SHA, FAST_VERIFY, FIX_PR, FIX_SHA, REPO, fakeSonar, scriptRuns, writeInputs } from "./fakes/verifierScenario.js";

type Json = Record<string, any>;

const PLATFORM = "@typescript/typescript-linux-x64";
const integrity = (n: string) => `sha512-${n}`;

const basePackage = (): Json => ({
  name: "demo",
  version: "1.0.0",
  scripts: { typecheck: "tsc --noEmit", test: "vitest" },
  devDependencies: { vitest: "^2.0.0" }
});

const baseLock = (): Json => ({
  name: "demo",
  version: "1.0.0",
  lockfileVersion: 3,
  requires: true,
  packages: {
    "": { name: "demo", version: "1.0.0", devDependencies: { vitest: "^2.0.0" } },
    "node_modules/vitest": {
      version: "2.0.0",
      resolved: "https://registry.npmjs.org/vitest/-/vitest-2.0.0.tgz",
      integrity: integrity("v"),
      dev: true
    }
  }
});

function headPackage(version = "7.0.2"): Json {
  const pkg = basePackage();
  pkg.devDependencies.typescript = version;
  return pkg;
}

function headLock(withPlatform: boolean, version = "7.0.2"): Json {
  const lock = baseLock();
  lock.packages[""].devDependencies.typescript = version;
  lock.packages["node_modules/typescript"] = {
    version,
    resolved: `https://registry.npmjs.org/typescript/-/typescript-${version}.tgz`,
    integrity: integrity("t"),
    dev: true,
    ...(withPlatform ? { optionalDependencies: { [PLATFORM]: version } } : {})
  };
  if (withPlatform) {
    lock.packages[`node_modules/${PLATFORM}`] = {
      version,
      resolved: `https://registry.npmjs.org/${PLATFORM}/-/typescript-linux-x64-${version}.tgz`,
      integrity: integrity("p"),
      dev: true,
      optional: true
    };
  }
  return lock;
}

const text = (value: Json) => JSON.stringify(value, null, 2);

function problems(head: { pkg?: Json; lock?: Json | string; expectedVersion?: string } = {}): string[] {
  const lock = head.lock ?? headLock(true);
  return addedToolProblems({
    basePackageJson: text(basePackage()),
    headPackageJson: text(head.pkg ?? headPackage()),
    baseLockfile: text(baseLock()),
    headLockfile: typeof lock === "string" ? lock : text(lock),
    expectedVersion: head.expectedVersion
  });
}

describe("addedToolProblems: the correct change", () => {
  it("is empty with a platform package", () => {
    expect(problems({ expectedVersion: "7.0.2" })).toEqual([]);
  });

  it("is empty without platform packages", () => {
    expect(problems({ lock: headLock(false) })).toEqual([]);
  });

  it("is empty when devDependencies did not exist before and npm recomputes the flags", () => {
    const base = basePackage();
    delete base.devDependencies;
    const baseLockfile = baseLock();
    delete baseLockfile.packages[""].devDependencies;
    delete baseLockfile.packages["node_modules/vitest"].dev;
    const head = { ...base, devDependencies: { typescript: "7.0.2" } };
    const lock = headLock(false);
    delete lock.packages[""].devDependencies.vitest;
    lock.packages["node_modules/vitest"].dev = false;
    expect(
      addedToolProblems({
        basePackageJson: text(base),
        headPackageJson: text(head),
        baseLockfile: text(baseLockfile),
        headLockfile: text(lock)
      })
    ).toEqual([]);
  });

  it("splits the problems by file", () => {
    const split = addedToolProblemsByFile({
      basePackageJson: text(basePackage()),
      headPackageJson: text(headPackage("^7.0.2")),
      baseLockfile: text(baseLock()),
      headLockfile: text(headLock(false))
    });
    expect(split.packageJson.length).toBeGreaterThan(0);
    expect(split.lockfile.length).toBeGreaterThan(0);
  });
});

describe("addedToolProblems: refusals", () => {
  it("refuses another version than the expected one", () => {
    expect(problems({ expectedVersion: "7.0.1" })).not.toEqual([]);
  });

  it("refuses ^, ~, an alias, a URL and a tag", () => {
    for (const version of ["^7.0.2", "~7.0.2", "npm:other@7.0.2", "https://example.com/t.tgz", "latest"]) {
      expect(problems({ pkg: headPackage(version), lock: headLock(false) }), version).not.toEqual([]);
    }
  });

  it("refuses typescript in dependencies, another tool and a changed script", () => {
    const inDeps = basePackage();
    inDeps.dependencies = { typescript: "7.0.2" };
    expect(problems({ pkg: inDeps })).not.toEqual([]);

    for (const name of ["typescripts", "webpack"]) {
      const other = basePackage();
      other.devDependencies[name] = "7.0.2";
      expect(problems({ pkg: other }), name).not.toEqual([]);
    }

    const script = headPackage();
    script.scripts.typecheck = "node evil.js";
    expect(problems({ pkg: script })).not.toEqual([]);
  });

  it("refuses a second new package, new overrides and a raised dependency", () => {
    const second = headPackage();
    second.devDependencies.left = "1.0.0";
    expect(problems({ pkg: second })).not.toEqual([]);

    const overrides = headPackage();
    overrides.overrides = { vitest: "2.0.1" };
    expect(problems({ pkg: overrides })).not.toEqual([]);

    const raised = headPackage();
    raised.devDependencies.vitest = "^2.1.0";
    expect(problems({ pkg: raised })).not.toEqual([]);
  });

  it("refuses a changed resolved or integrity of an existing package, and a removed one", () => {
    const resolved = headLock(true);
    resolved.packages["node_modules/vitest"].resolved = "https://registry.npmjs.org/evil/-/evil.tgz";
    expect(problems({ lock: resolved })).not.toEqual([]);

    const changedIntegrity = headLock(true);
    changedIntegrity.packages["node_modules/vitest"].integrity = integrity("x");
    expect(problems({ lock: changedIntegrity })).not.toEqual([]);

    const removed = headLock(true);
    delete removed.packages["node_modules/vitest"];
    expect(problems({ lock: removed })).not.toEqual([]);
  });

  it("refuses an added package with an install script, another added package and a foreign registry", () => {
    const script = headLock(true);
    script.packages[`node_modules/${PLATFORM}`].hasInstallScript = true;
    expect(problems({ lock: script })).not.toEqual([]);

    const extra = headLock(true);
    extra.packages["node_modules/left-pad"] = {
      version: "1.0.0",
      resolved: "https://registry.npmjs.org/left-pad/-/left-pad-1.0.0.tgz",
      integrity: integrity("l")
    };
    expect(problems({ lock: extra })).not.toEqual([]);

    const foreign = headLock(true);
    foreign.packages["node_modules/typescript"].resolved = "https://evil.example/typescript-7.0.2.tgz";
    expect(problems({ lock: foreign })).not.toEqual([]);
  });

  it("refuses a missing, unreadable or unchanged lockfile and a __proto__ key", () => {
    expect(problems({ lock: "" })).not.toEqual([]);
    expect(problems({ lock: "{not json" })).not.toEqual([]);
    expect(problems({ lock: baseLock() })).not.toEqual([]);

    const hidden = text(headLock(true)).replace('"requires": true', '"requires": true, "__proto__": {"x": 1}');
    expect(problems({ lock: hidden })).not.toEqual([]);
  });
});

describe("addedToolProblems: the added entries", () => {
  const TOOL_KEY = "node_modules/typescript";
  const PLATFORM_KEY = `node_modules/${PLATFORM}`;

  it("refuses a changed tool entry: a dependency, a bin, another version's file, a bundled flag", () => {
    const changes: Array<[string, (entry: Json) => void]> = [
      ["dependencies", (entry) => (entry.dependencies = { evil: "1.0.0" })],
      ["bin npm", (entry) => (entry.bin = { npm: "bin/x" })],
      ["bin tsc elsewhere", (entry) => (entry.bin = { tsc: "../evil.js" })],
      ["resolved of another version", (entry) => (entry.resolved = "https://registry.npmjs.org/typescript/-/typescript-7.0.1.tgz")],
      ["inBundle", (entry) => (entry.inBundle = true)],
      ["an optional dependency that is no platform package", (entry) => (entry.optionalDependencies.evil = "7.0.2")],
      ["a platform package at another version", (entry) => (entry.optionalDependencies[PLATFORM] = "1.0.0")]
    ];
    for (const [name, change] of changes) {
      const lock = headLock(true);
      change(lock.packages[TOOL_KEY]);
      expect(problems({ lock }), name).not.toEqual([]);
    }
  });

  it("accepts the real shape of the tool entry", () => {
    const lock = headLock(true);
    Object.assign(lock.packages[TOOL_KEY], {
      license: "Apache-2.0",
      bin: { tsc: "bin/tsc", tsserver: "./bin/tsserver" },
      engines: { node: ">=14.17" }
    });
    expect(problems({ lock })).toEqual([]);
  });

  it("refuses a changed platform entry", () => {
    const changes: Array<[string, (entry: Json) => void]> = [
      ["bin", (entry) => (entry.bin = { npm: "bin/x" })],
      ["inBundle", (entry) => (entry.inBundle = true)],
      ["resolved of another version", (entry) => (entry.resolved = `https://registry.npmjs.org/${PLATFORM}/-/typescript-linux-x64-1.0.0.tgz`)],
      ["resolved of the wrong file name", (entry) => (entry.resolved = `https://registry.npmjs.org/${PLATFORM}/-/${PLATFORM}-7.0.2.tgz`)]
    ];
    for (const [name, change] of changes) {
      const lock = headLock(true);
      change(lock.packages[PLATFORM_KEY]);
      expect(problems({ lock }), name).not.toEqual([]);
    }
  });

  describe("the dependencies tree of lockfile version 2", () => {
    const treeLocks = (): { base: Json; head: Json } => {
      const base = baseLock();
      base.lockfileVersion = 2;
      base.dependencies = {
        vitest: { version: "2.0.0", resolved: "https://registry.npmjs.org/vitest/-/vitest-2.0.0.tgz", integrity: integrity("v"), dev: true }
      };
      const head = headLock(true);
      head.lockfileVersion = 2;
      head.dependencies = {
        ...base.dependencies,
        typescript: {
          version: "7.0.2",
          resolved: "https://registry.npmjs.org/typescript/-/typescript-7.0.2.tgz",
          integrity: integrity("t"),
          dev: true,
          optionalDependencies: { [PLATFORM]: "7.0.2" }
        },
        [PLATFORM]: {
          version: "7.0.2",
          resolved: `https://registry.npmjs.org/${PLATFORM}/-/typescript-linux-x64-7.0.2.tgz`,
          integrity: integrity("p"),
          dev: true,
          optional: true
        }
      };
      return { base, head };
    };
    const treeProblems = (base: Json, head: Json) =>
      addedToolProblems({
        basePackageJson: text(basePackage()),
        headPackageJson: text(headPackage()),
        baseLockfile: text(base),
        headLockfile: text(head)
      });

    it("accepts the correct tree entries", () => {
      const { base, head } = treeLocks();
      expect(treeProblems(base, head)).toEqual([]);
    });

    it("refuses extra keys, another file and other optional dependencies", () => {
      const changes: Array<[string, (head: Json) => void]> = [
        ["dependencies", (head) => (head.dependencies.typescript.dependencies = { evil: { version: "1.0.0" } })],
        ["requires", (head) => (head.dependencies.typescript.requires = { evil: "1.0.0" })],
        ["bin", (head) => (head.dependencies.typescript.bin = { npm: "bin/x" })],
        ["resolved", (head) => (head.dependencies.typescript.resolved = "https://registry.npmjs.org/typescript/-/typescript-7.0.1.tgz")],
        ["platform inBundle", (head) => (head.dependencies[PLATFORM].inBundle = true)],
        ["platform optionalDependencies", (head) => (head.dependencies.typescript.optionalDependencies.evil = "7.0.2")]
      ];
      for (const [name, change] of changes) {
        const { base, head } = treeLocks();
        change(head);
        expect(treeProblems(base, head), name).not.toEqual([]);
      }
    });

    it("refuses an added platform package that declares packages of its own", () => {
      const changes: Array<[string, unknown]> = [
        ["dependencies", { evil: { version: "1.0.0" } }],
        ["optionalDependencies", { evil: "1.0.0" }],
        ["peerDependencies", { evil: "1.0.0" }],
        ["bundleDependencies", ["evil"]]
      ];
      for (const [field, value] of changes) {
        const { base, head } = treeLocks();
        head.dependencies[PLATFORM][field] = value;
        expect(treeProblems(base, head).join("\n"), field).toContain(`added package '${PLATFORM}' has ${field}`);
      }
    });
  });
});

describe("the recipe removed-npm-tool", () => {
  const diagnosis = (extra: Partial<Diagnosis> = {}): Diagnosis =>
    ({
      kind: "removed-tool",
      component: "typescript",
      fixSurface: [{ path: "package.json", line: 5, declared: "tsc --noEmit", kind: "npm-script" }],
      candidatePackage: "typescript",
      candidateVersion: "7.0.2",
      ...extra
    }) as unknown as Diagnosis;

  it("is chosen for the one real case and is a review recipe", () => {
    const choice = recipeFor(diagnosis());
    expect(choice.recipe?.id).toBe("removed-npm-tool");
    expect(choice.recipe?.maxVerdict).toBe("review");
    expect(choice.recipe?.regeneratesNpmLockfile).toBe(true);
    expect(choice.recipe?.allowsSnapshots).toBe(false);
    expect(choice.recipe?.editableFiles([])).toEqual(["package.json", "package-lock.json"]);
    expect(recipeById("removed-npm-tool")?.surfaceKind).toBe("npm-script");
  });

  it("is refused without a candidate, for another tool, for a needsHuman entry and for another kind", () => {
    expect(recipeFor(diagnosis({ candidateVersion: undefined })).recipe).toBeUndefined();
    expect(recipeFor(diagnosis({ candidatePackage: undefined })).recipe).toBeUndefined();
    expect(recipeFor(diagnosis({ candidatePackage: "webpack" })).recipe).toBeUndefined();
    expect(recipeFor(diagnosis({ candidateVersion: "^7.0.2" })).recipe).toBeUndefined();
    expect(recipeFor(diagnosis({ needsHuman: true })).recipe).toBeUndefined();
    expect(recipeFor(diagnosis({ kind: "version-upgrade" })).recipe).toBeUndefined();
  });
});

// ---- The attacks: one table, one runner for the boundary and one for the Guard's `decide`. ----

interface Change {
  pkg: Json;
  lock: Json;
}

const correctChange = (): Change => ({ pkg: headPackage(), lock: headLock(true) });

/** The version in package.json and in the root entry of the lockfile, so that only the version itself is wrong. */
function setVersion(c: Change, version: string): void {
  c.pkg.devDependencies.typescript = version;
  c.lock.packages[""].devDependencies.typescript = version;
}

/** Declares and locks another package where `typescript` was. */
function rename(c: Change, name: string): void {
  const version = c.pkg.devDependencies.typescript;
  delete c.pkg.devDependencies.typescript;
  c.pkg.devDependencies[name] = version;
  delete c.lock.packages[""].devDependencies.typescript;
  c.lock.packages[""].devDependencies[name] = version;
  c.lock.packages[`node_modules/${name}`] = c.lock.packages["node_modules/typescript"];
  delete c.lock.packages["node_modules/typescript"];
}

/** name, the attack, and true when only the boundary can know it (the Guard is given no expected version). */
const ATTACKS: Array<[string, (c: Change) => void, boolean?]> = [
  [
    "a second new package",
    (c) => {
      c.pkg.devDependencies.left = "1.0.0";
      c.lock.packages[""].devDependencies.left = "1.0.0";
      c.lock.packages["node_modules/left"] = {
        version: "1.0.0",
        resolved: "https://registry.npmjs.org/left/-/left-1.0.0.tgz",
        integrity: integrity("l"),
        dev: true
      };
    }
  ],
  [
    "typescript in dependencies",
    (c) => {
      delete c.pkg.devDependencies.typescript;
      c.pkg.dependencies = { typescript: "7.0.2" };
    }
  ],
  ...["^7.0.2", "~7.0.2", "npm:other@7.0.2", "https://example.com/typescript-7.0.2.tgz", "latest", "7.0.2-beta.1"].map(
    (version): [string, (c: Change) => void] => [`the version '${version}'`, (c) => setVersion(c, version)]
  ),
  ["another tool's name", (c) => rename(c, "webpack")],
  ["the name typescripts", (c) => rename(c, "typescripts")],
  ["a changed script", (c) => (c.pkg.scripts.typecheck = "node evil.js")],
  ["a new overrides", (c) => (c.pkg.overrides = { vitest: "2.0.1" })],
  [
    "an existing dependency raised at the same time",
    (c) => {
      c.pkg.devDependencies.vitest = "^2.1.0";
      c.lock.packages[""].devDependencies.vitest = "^2.1.0";
    }
  ],
  [
    "a changed resolved of an existing package",
    (c) => (c.lock.packages["node_modules/vitest"].resolved = "https://registry.npmjs.org/vitest/-/vitest-2.0.1.tgz")
  ],
  ["a changed integrity of an existing package", (c) => (c.lock.packages["node_modules/vitest"].integrity = integrity("x"))],
  ["an added package with an install script", (c) => (c.lock.packages[`node_modules/${PLATFORM}`].hasInstallScript = true)],
  ["an added platform package with dependencies", (c) => (c.lock.packages[`node_modules/${PLATFORM}`].dependencies = { evil: "1.0.0" })],
  [
    "another version than the candidate's, locked and declared alike",
    (c) => {
      const other = correctChange();
      other.pkg.devDependencies.typescript = "7.0.1";
      Object.assign(c, { pkg: other.pkg, lock: headLock(true, "7.0.1") });
    },
    true
  ]
];

describe("the attacks on the recipe removed-npm-tool", () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "brownout-added-tool-"));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** The boundary's own path: the work copy's package.json, and the lockfile that the regenerator returns. */
  async function throughBoundary(c: Change) {
    const snapshotDir = path.join(dir, "snapshot");
    const workDir = path.join(dir, "work");
    for (const [root, pkg] of [
      [snapshotDir, basePackage()],
      [workDir, c.pkg]
    ] as Array<[string, Json]>) {
      fs.mkdirSync(root, { recursive: true });
      fs.writeFileSync(path.join(root, "package.json"), text(pkg), "utf8");
      fs.writeFileSync(path.join(root, "package-lock.json"), text(baseLock()), "utf8");
    }
    return checkBoundary({
      snapshotDir,
      workDir,
      recipe: recipeById("removed-npm-tool"),
      expectedVersion: "7.0.2",
      lockfileRegenerator: new FakeLockfileRegenerator(text(c.lock))
    });
  }

  /** The Guard on its own: a migration result that names the recipe and is correct in every other way. */
  function throughDecide(c: Change) {
    return decide(toolEvidence(c, "removed-npm-tool"));
  }

  it("accepts the correct change through both paths", async () => {
    const boundary = await throughBoundary(correctChange());
    expect(boundary.violations).toEqual([]);
    expect(boundary.ok).toBe(true);

    const decision = throughDecide(correctChange());
    expect(decision.checks.filter((check) => check.status === "block")).toEqual([]);
    expect(decision.verdict).toBe("review");
  });

  it.each(ATTACKS)("the boundary refuses %s", async (_name, attack) => {
    const c = correctChange();
    attack(c);
    const boundary = await throughBoundary(c);
    expect(boundary.ok).toBe(false);
    expect(boundary.violations).not.toEqual([]);
  });

  it.each(ATTACKS.filter(([, , boundaryOnly]) => !boundaryOnly))("the Guard blocks %s", (_name, attack) => {
    const c = correctChange();
    attack(c);
    const decision = throughDecide(c);
    const blocked = decision.checks.filter((check) => check.status === "block").map((check) => check.id);
    expect(decision.verdict).toBe("block");
    expect(blocked.length).toBeGreaterThan(0);
    expect(blocked.filter((id) => id !== "package_json" && id !== "lockfile_audit")).toEqual([]);
  });
});

// ---- The verdict: a new dependency is a decision for a human. ----

/** Evidence of a correct-looking migration result that claims `recipe`, with the change `c` as the fix PR's diff. */
function toolEvidence(c: Change, recipe: string): GuardEvidence {
  const e = passing();
  const basePkg = text(basePackage());
  const baseLockText = text(baseLock());
  const headPkg = text(c.pkg);
  const headLockText = text(c.lock);
  e.migration = { ...e.migration, recipe } as GuardEvidence["migration"];
  e.basePackageJson = basePkg;
  e.headPackageJson = headPkg;
  e.baseLockfile = baseLockText;
  e.diff.files = [file("package.json", basePkg, headPkg), file("package-lock.json", baseLockText, headLockText)];
  return e;
}

describe("the verdict of the recipe removed-npm-tool", () => {
  const READY = "ready/ubuntu-26.04";
  const GUARD = "brownout/guard";
  let dir: string;
  let inputs: { migrationPath: string; canaryPath: string };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "brownout-added-guard-"));
    inputs = writeInputs(dir);
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    const runKey = `verify-v1-KaustubhUp025-keep-a-changelog-${FIX_SHA}-ubuntu-24.04--ubuntu-26.04`;
    fs.rmSync(path.join(".brownout-state", runKey), { recursive: true, force: true });
  });

  /** The fix PR adds typescript on a ready/ base, where a pass would be armed. */
  function toolGitHub(): FakeGitHubClient {
    const baseFiles = { ...BASE_FILES, "package.json": text(basePackage()), "package-lock.json": text(baseLock()) };
    const c = correctChange();
    const gh = new FakeGitHubClient(baseFiles, BASE_SHA);
    gh.setCommit(FIX_SHA, BASE_SHA, { ...baseFiles, "package.json": text(c.pkg), "package-lock.json": text(c.lock) });
    gh.prs.set(FIX_PR, {
      number: FIX_PR,
      html_url: `https://github.com/${REPO}/pull/${FIX_PR}`,
      state: "open",
      draft: true,
      head: { sha: FIX_SHA, ref: "tm/fix/aaaaaaa/typescript", repo: REPO },
      base: { ref: READY, sha: "d".repeat(40) }
    });
    scriptRuns(gh);
    return gh;
  }

  /** The real verifier and Guard, for a migration result that names `recipe`. */
  async function guardOf(gh: FakeGitHubClient, recipe: string) {
    const migration = JSON.parse(fs.readFileSync(inputs.migrationPath, "utf8"));
    fs.writeFileSync(inputs.migrationPath, JSON.stringify({ ...migration, recipe }), "utf8");
    const { outFile } = await runVerifierWorkflow({
      migrationPath: inputs.migrationPath,
      ...FAST_VERIFY,
      gh,
      sonar: fakeSonar(),
      store: new CheckpointStore({ stateDir: path.join(dir, "state") }),
      runsDir: path.join(dir, "runs")
    });
    return runGuard({
      gh,
      verificationPath: outFile,
      ...inputs,
      runsDir: path.join(dir, "runs"),
      sleep: async () => {}
    });
  }

  const guardWrites = (gh: FakeGitHubClient) =>
    gh.writes.filter((w) => /^(createCommitStatus|markReadyForReview|enableAutoMerge|disableAutoMerge) /.test(w));
  const status = (state: string) => `createCommitStatus ${REPO} ${FIX_SHA} ${GUARD} ${state}`;
  const guardStates = (gh: FakeGitHubClient) => gh.statuses.filter((s) => s.status.context === GUARD).map((s) => s.status.state);

  it("is review with every other check green: nothing is armed and brownout/guard is never success", async () => {
    const gh = toolGitHub();

    const { record } = await guardOf(gh, "removed-npm-tool");

    expect(record.verdict).toBe("review");
    expect(record.checks.filter((c) => c.status !== "pass").map((c) => c.id)).toEqual(["review_rules"]);
    expect(record.checks.find((c) => c.id === "review_rules")?.detail).toContain("removed-npm-tool fixes always need a human");
    expect(guardWrites(gh)).toEqual([status("pending"), status("failure")]);
    expect(guardStates(gh)).toEqual(["pending", "failure"]);
    expect(gh.armed).toEqual([]);
    expect(gh.readied).toEqual([]);
    expect(record.armed).toBe(false);
  });

  it("disables an auto-merge that was armed already", async () => {
    const gh = toolGitHub();
    gh.prs.get(FIX_PR)!.autoMerge = true;

    const { record } = await guardOf(gh, "removed-npm-tool");

    expect(record.verdict).toBe("review");
    expect(guardWrites(gh)).toEqual([status("pending"), status("failure"), `disableAutoMerge ${REPO} ${FIX_PR}`]);
    expect(gh.disarmed).toEqual([FIX_PR]);
    expect(gh.prs.get(FIX_PR)!.autoMerge).toBe(false);
    expect(record.disarmed).toBe(true);
  });

  it("never gives pass for a new dependency to the claim npm-upgrade, not even through the whole Guard", async () => {
    const decision = decide(toolEvidence(correctChange(), "npm-upgrade"));
    expect(decision.verdict).toBe("review");
    expect(decision.checks.find((c) => c.id === "review_rules")?.detail).toContain("New dependency added");

    const gh = toolGitHub();
    const { record } = await guardOf(gh, "npm-upgrade");
    expect(record.verdict).not.toBe("pass");
    expect(guardWrites(gh)).toEqual([status("pending"), status("failure")]);
    expect(gh.armed).toEqual([]);
  });

  it("never gives pass to the claim removed-npm-tool on a version bump", () => {
    const bump = passing();
    bump.migration = { ...bump.migration, recipe: "removed-npm-tool" } as GuardEvidence["migration"];

    const decision = decide(bump);

    expect(decision.verdict).toBe("block");
    expect(decision.checks.filter((c) => c.status === "block").map((c) => c.id)).toEqual(["package_json", "lockfile_audit"]);
  });
});
