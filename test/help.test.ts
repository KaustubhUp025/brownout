// `brownout <command> --help` prints the usage of that command and nothing else: no client, ledger or folder is made.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { main, usageLines } from "../src/cli.js";

let dir: string;
let before: string;

beforeEach(() => {
  before = process.cwd();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "brownout-help-"));
  process.chdir(dir);
});

afterEach(() => {
  process.chdir(before);
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Runs the CLI without a client of the test's own, so that nothing but the arguments decides what it does. */
async function printed(args: string[]): Promise<string[]> {
  const out: string[] = [];
  vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => void out.push(a.join(" ")));
  vi.spyOn(console, "error").mockImplementation(() => {});
  await main(args);
  return out;
}

describe("brownout <command> --help", () => {
  for (const flag of ["--help", "-h"]) {
    it(`prints the usage of night for \`night ${flag}\`, no other command, and creates nothing`, async () => {
      const out = await printed(["night", flag]);

      const night = usageLines().filter((line) => line.startsWith("  brownout night"));
      expect(night).toHaveLength(1);
      expect(out).toEqual(night);
      expect(out.some((line) => line.startsWith("  brownout ") && !line.startsWith("  brownout night"))).toBe(false);
      expect(fs.readdirSync(dir)).toEqual([]);
    });
  }

  it("prints only the lines of the command it follows, however many options come before it", async () => {
    const out = await printed(["report", "--night", "n1", "--help"]);

    expect(out).toEqual(usageLines().filter((line) => line.startsWith("  brownout report")));
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("prints every line when no line belongs to the command", async () => {
    const out = await printed(["nonsense", "--help"]);

    expect(out).toEqual(usageLines());
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("leaves `brownout help` printing every line", async () => {
    expect(await printed(["help"])).toEqual(usageLines());
  });
});
