// BROWNOUT_CONFIG: the target list the tests use, and the rule behind it.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usageLines } from "../src/cli.js";
import { CONFIG_ENV, assertRepoAllowed, isRepoAllowed, loadConfig, resolveBaseRef, sonarProjectKeyFor } from "../src/config.js";

let dir: string;
let before: string;

const writeList = (file: string, targets: unknown): string => {
  const full = path.join(dir, file);
  fs.writeFileSync(full, JSON.stringify({ targets }), "utf8");
  return full;
};

beforeEach(() => {
  before = process.cwd();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "brownout-config-"));
});

afterEach(() => {
  process.chdir(before);
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("the target list of the tests", () => {
  it("is the fixture, by an absolute path, whatever the working directory", () => {
    const named = process.env[CONFIG_ENV] ?? "";
    expect(path.isAbsolute(named)).toBe(true);
    expect(path.basename(named)).toBe("targets.config.json");
    process.chdir(dir);
    const { targets } = loadConfig();
    expect(targets).toHaveLength(9);
    expect(targets[0]).toEqual({ repo: "KaustubhUp025/keep-a-changelog", baseRef: "main" });
    expect(targets.find((t) => t.repo === "KaustubhUp025/kiwi-js")?.baseRef).toBe("pre-fix");
  });
});

describe("BROWNOUT_CONFIG", () => {
  it("is honoured by loadConfig and by every function that takes a config path", async () => {
    const file = writeList("other.json", [{ repo: "o/one", baseRef: "dev", sonarProjectKey: "key-one" }]);
    vi.stubEnv(CONFIG_ENV, file);
    expect(loadConfig().targets).toEqual([{ repo: "o/one", baseRef: "dev", sonarProjectKey: "key-one" }]);
    expect(isRepoAllowed("o/one")).toBe(true);
    expect(isRepoAllowed("KaustubhUp025/keep-a-changelog")).toBe(false);
    expect(sonarProjectKeyFor("o/one")).toBe("key-one");
    expect(await resolveBaseRef("o/one", undefined, async () => "trunk")).toBe("dev");
    expect(() => assertRepoAllowed("o/one")).not.toThrow();
  });

  it("can name a list with no targets", () => {
    vi.stubEnv(CONFIG_ENV, writeList("empty.json", []));
    expect(loadConfig().targets).toEqual([]);
    expect(isRepoAllowed("KaustubhUp025/keep-a-changelog")).toBe(false);
  });

  it("is read at the time of the call, not once", () => {
    const first = writeList("first.json", [{ repo: "o/first", baseRef: "main" }]);
    const second = writeList("second.json", [{ repo: "o/second", baseRef: "main" }]);
    vi.stubEnv(CONFIG_ENV, first);
    expect(isRepoAllowed("o/first")).toBe(true);
    expect(isRepoAllowed("o/second")).toBe(false);
    vi.stubEnv(CONFIG_ENV, second);
    expect(isRepoAllowed("o/first")).toBe(false);
    expect(isRepoAllowed("o/second")).toBe(true);
    fs.writeFileSync(second, JSON.stringify({ targets: [{ repo: "o/third", baseRef: "main" }] }), "utf8");
    expect(isRepoAllowed("o/second")).toBe(false);
    expect(isRepoAllowed("o/third")).toBe(true);
  });

  it("gives way to a path that the caller passes", () => {
    vi.stubEnv(CONFIG_ENV, writeList("env.json", [{ repo: "o/env", baseRef: "main" }]));
    const given = writeList("given.json", [{ repo: "o/given", baseRef: "main" }]);
    expect(isRepoAllowed("o/given", given)).toBe(true);
    expect(isRepoAllowed("o/env", given)).toBe(false);
  });

  it("is an error that names the path when the file is not there, never an empty list", () => {
    const missing = path.join(dir, "nope", "targets.json");
    vi.stubEnv(CONFIG_ENV, missing);
    expect(() => loadConfig()).toThrow(missing);
    expect(() => isRepoAllowed("o/one")).toThrow(missing);
    expect(() => assertRepoAllowed("o/one")).toThrow(missing);
    expect(() => sonarProjectKeyFor("o/one")).toThrow(missing);
  });

  it("names the file that was read when it is not valid JSON, or when a repository is refused", () => {
    const broken = path.join(dir, "broken.json");
    fs.writeFileSync(broken, "{ not json", "utf8");
    vi.stubEnv(CONFIG_ENV, broken);
    expect(() => loadConfig()).toThrow(`${broken} is not valid JSON`);

    const list = writeList("list.json", [{ repo: "o/one", baseRef: "main" }]);
    vi.stubEnv(CONFIG_ENV, list);
    expect(() => assertRepoAllowed("o/new")).toThrow(`Add this line to "targets" in ${list}:`);
  });

  it("is treated as not set when it is empty", () => {
    process.chdir(dir);
    writeList("brownout.config.json", [{ repo: "o/root", baseRef: "main" }]);
    vi.stubEnv(CONFIG_ENV, "");
    expect(isRepoAllowed("o/root")).toBe(true);
  });

  it("is named in one line of the usage text", () => {
    expect(usageLines()).toContain("  BROWNOUT_CONFIG=<file> uses another target list.");
  });
});

describe("without BROWNOUT_CONFIG", () => {
  beforeEach(() => {
    vi.stubEnv(CONFIG_ENV, undefined as unknown as string);
    delete process.env[CONFIG_ENV];
    process.chdir(dir);
  });

  it("the file brownout.config.json in the working directory is used", async () => {
    writeList("brownout.config.json", [{ repo: "o/root", baseRef: "trunk" }]);
    expect(loadConfig().targets).toEqual([{ repo: "o/root", baseRef: "trunk" }]);
    expect(isRepoAllowed("o/root")).toBe(true);
    expect(await resolveBaseRef("o/root", undefined, async () => "main")).toBe("trunk");
  });

  it("a missing default file is an empty list, and its errors keep their text", () => {
    expect(loadConfig().targets).toEqual([]);
    expect(() => assertRepoAllowed("o/new")).toThrow('Add this line to "targets" in brownout.config.json:');
    fs.writeFileSync(path.join(dir, "brownout.config.json"), "{ not json", "utf8");
    expect(() => loadConfig()).toThrow("brownout.config.json is not valid JSON");
  });
});
