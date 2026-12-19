import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { checkBoundary } from "../src/boundary/index.js";
import { checkSecretRules } from "../src/boundary/secretRules.js";
import { migratorExitCode } from "../src/cli.js";
import { MigrationResult } from "../src/crew/migratorWorkflow.js";
import { FakeLockfileRegenerator } from "./fakes/FakeLockfileRegenerator.js";

const FIXTURES = "test/fixtures/playwright-upgrade";
const readFixture = (name: string) => fs.readFileSync(path.join(FIXTURES, name), "utf8");

// Joined at run time so that secret scanners do not flag this file.
const TOKEN = ["aB3dE5gH7j", "K9mN1pQ3sT", "5vW7yZ2bC4", "fG6hJ8kL0n"].join("");
const BASE64 = [
  "ABCDEFGHIJKLM", "NOPQRSTUVWXYZ", "abcdefghijklm", "nopqrstuvwxyz", "0123456789+/"
].join("").repeat(2);

const integrityLine = (hash: string) => `      "integrity": "${["sha512", hash].join("-")}==",`;

function scan(file: string, line: string): string[] {
  const changeSet = { added: { [file]: line }, modified: {}, deleted: [] };
  return checkSecretRules(changeSet, os.tmpdir()).violations;
}

describe("npm lockfile checksums", () => {
  it("accepts the real Playwright upgrade", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "brownout-checksums-"));
    try {
      const snapshotDir = path.join(tmpDir, "snapshot");
      const workDir = path.join(tmpDir, "work");
      for (const [dir, prefix] of [[snapshotDir, "base"], [workDir, "upgraded"]]) {
        fs.mkdirSync(dir);
        fs.writeFileSync(path.join(dir, "package.json"), readFixture(`${prefix}-package.json`));
        fs.writeFileSync(path.join(dir, "package-lock.json"), readFixture(`${prefix}-package-lock.json`));
      }

      const res = await checkBoundary({
        snapshotDir,
        workDir,
        lockfileRegenerator: new FakeLockfileRegenerator(readFixture("upgraded-package-lock.json"))
      });

      expect(res.violations).toEqual([]);
      expect(res.ok).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("skips the entropy check for an exact integrity line in the root lockfile", () => {
    expect(scan("package-lock.json", integrityLine(BASE64.slice(0, 86)))).toEqual([]);
  });

  it.each([
    ["a token in another lockfile field", "package-lock.json", `      "resolved": "${TOKEN}",`],
    ["a token in package.json", "package.json", `  "description": "${TOKEN}",`],
    ["a short integrity line", "package-lock.json", integrityLine(BASE64.slice(0, 85))],
    ["a long integrity line", "package-lock.json", integrityLine(BASE64.slice(0, 87))],
    ["text after an integrity line", "package-lock.json", `${integrityLine(BASE64.slice(0, 86))} "x": 1`],
    ["an integrity line in a nested lockfile", "sub/package-lock.json", integrityLine(BASE64.slice(0, 86))],
    ["an integrity line in another file", "notes.json", integrityLine(BASE64.slice(0, 86))]
  ])("still rejects %s", (_name, file, line) => {
    expect(scan(file, line)).toEqual([`High-entropy secret candidate detected in line 1 of '${file}'.`]);
  });

  it("still runs the secret patterns on an integrity line", () => {
    const fakeKey = ["AK", "IA", "Q".repeat(16)].join("");
    const line = integrityLine(fakeKey + BASE64.slice(0, 86 - fakeKey.length));

    expect(scan("package-lock.json", line)).toEqual([
      "Secret pattern detected in line 1 of 'package-lock.json'."
    ]);
  });
});

describe("migrator exit code", () => {
  const result = (outcome: MigrationResult["outcome"], reason?: string) =>
    ({ outcome, reason }) as MigrationResult;

  it("is 1 when the workflow failed", () => {
    expect(migratorExitCode("failed", undefined)).toBe(1);
    expect(migratorExitCode("failed", result("done"))).toBe(1);
  });

  it("is 1 when there is no result", () => {
    expect(migratorExitCode("succeeded", undefined)).toBe(1);
  });

  it("is 0 for every valid result", () => {
    expect(migratorExitCode("succeeded", result("done"))).toBe(0);
    expect(migratorExitCode("succeeded", result("needs-human"))).toBe(0);
    // Tirion's no-forward-fix report reaches the result as a no-change outcome with its reason.
    expect(migratorExitCode("succeeded", result("no-change", "no-forward-fix"))).toBe(0);
  });
});
