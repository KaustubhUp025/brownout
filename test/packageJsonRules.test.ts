import { describe, expect, it } from "vitest";
import { checkPackageJsonRules } from "../src/boundary/packageJsonRules.js";

const pkg = (spec: string) => JSON.stringify({ devDependencies: { "@modelcontextprotocol/server": spec, vitest: "^2.0.0" } });

const prereleaseViolations = (base: string, head: string) =>
  checkPackageJsonRules(base, head).violations.filter((v) => v.includes("Prerelease"));

const removalViolations = (base: string, head: string) =>
  checkPackageJsonRules(base, head).violations.filter((v) => v.startsWith("Removing dependency"));

describe("checkPackageJsonRules: removed dependencies", () => {
  it("reports a dependency that the changed file no longer lists", () => {
    const base = JSON.stringify({ devDependencies: { vitest: "^2.0.0", "left-pad": "^1.3.0" } });
    const head = JSON.stringify({ devDependencies: { vitest: "^2.0.0" } });
    expect(checkPackageJsonRules(base, head).violations).toEqual(["Removing dependency 'left-pad' from package.json is forbidden."]);
  });

  it("reports a name listed in two sections once", () => {
    const base = JSON.stringify({ dependencies: { "left-pad": "^1.3.0" }, devDependencies: { "left-pad": "^1.3.0" } });
    expect(removalViolations(base, JSON.stringify({}))).toEqual(["Removing dependency 'left-pad' from package.json is forbidden."]);
  });
});

describe("checkPackageJsonRules: prereleases", () => {
  it("does not report a prerelease that the change leaves as it was", () => {
    expect(prereleaseViolations(pkg("^2.0.0-beta.1"), pkg("^2.0.0-beta.1"))).toEqual([]);
  });

  it("still reports a raised prerelease", () => {
    expect(prereleaseViolations(pkg("^2.0.0-beta.1"), pkg("^2.0.0-beta.2"))).not.toEqual([]);
  });

  it("still reports a release that becomes a prerelease", () => {
    expect(prereleaseViolations(pkg("1.0.0"), pkg("1.1.0-rc.1"))).not.toEqual([]);
  });
});
