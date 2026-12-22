import { describe, expect, it } from "vitest";
import { addedToolProblems, addedToolProblemsByFile } from "../src/recipes/addedTool.js";
import { recipeFor, recipeById } from "../src/recipes/recipes.js";
import type { Diagnosis } from "../src/crew/diagnoserWorkflow.js";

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
