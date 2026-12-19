import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

type Decision = { allow: true; args: string[] } | { allow: false; reason: string };

const require = createRequire(import.meta.url);
const { decide } = require("../sandbox/npm-guard.cjs") as { decide: (argv: string[]) => Decision };

describe("sandbox npm guard", () => {
  it.each<[string[], string[]]>([
    [["install"], ["install", "--ignore-scripts"]],
    // The lockfile regeneration command from src/sandbox/runner.ts.
    [
      ["install", "--package-lock-only", "--ignore-scripts"],
      ["install", "--package-lock-only", "--ignore-scripts", "--ignore-scripts"]
    ],
    [["ci"], ["ci", "--ignore-scripts"]],
    [["clean-install"], ["ci", "--ignore-scripts"]],
    [["ic"], ["ci", "--ignore-scripts"]],
    [["install-clean"], ["ci", "--ignore-scripts"]],
    [["isntall-clean"], ["ci", "--ignore-scripts"]],
    [["i", "is-number"], ["install", "is-number", "--ignore-scripts"]],
    [["add", "-D", "-E", "is-number@7.0.0"], ["install", "-D", "-E", "is-number@7.0.0", "--ignore-scripts"]],
    [["isntall", "--save-dev", "@playwright/test@^1.61.0"], ["install", "--save-dev", "@playwright/test@^1.61.0", "--ignore-scripts"]],
    [["in", "playwright@latest", "express@>=4 <6"], ["install", "playwright@latest", "express@>=4 <6", "--ignore-scripts"]],
    [["install", "--save-exact=true", "foo@~1.2"], ["install", "--save-exact=true", "foo@~1.2", "--ignore-scripts"]],
    [["install", "--save-prefix=~", "foo"], ["install", "--save-prefix=~", "foo", "--ignore-scripts"]],
    [["install", "--save-prefix", "^", "foo"], ["install", "--save-prefix", "^", "foo", "--ignore-scripts"]],
    [
      ["install", "--no-save", "--save-prod", "--save-optional", "--save-peer", "--save-bundle", "--save", "foo"],
      ["install", "--no-save", "--save-prod", "--save-optional", "--save-peer", "--save-bundle", "--save", "foo", "--ignore-scripts"]
    ],
    // "--" is dropped so that the appended flag is still a flag.
    [["install", "--", "foo"], ["install", "foo", "--ignore-scripts"]],
    [["view", "playwright", "version"], ["view", "playwright", "version"]],
    [["info", "@playwright/test@1.61.0", "dist-tags.latest", "--json"], ["info", "@playwright/test@1.61.0", "dist-tags.latest", "--json"]],
    [["v", "foo"], ["v", "foo"]],
    [["show", "foo"], ["show", "foo"]],
    [["test"], ["test"]],
    [["run", "build", "--", "--watch=false"], ["run", "build", "--", "--watch=false"]],
    [["ls", "--depth=0"], ["ls", "--depth=0"]],
    [["config", "get", "registry"], ["config", "get", "registry"]],
    [["--version"], ["--version"]],
    [[], []]
  ])("accepts npm %j", (argv, args) => {
    expect(decide(argv)).toEqual({ allow: true, args });
  });

  it.each<string[]>([
    ["install", "--ignore-scripts=false", "is-number@7.0.0"],
    ["install", "--ignore-scripts", "false"],
    ["install", "--no-ignore-scripts"],
    ["install", "--registry=https://registry.example.com", "foo"],
    ["install", "--registry", "https://registry.example.com", "foo"],
    ["install", "--prefix=/tmp/x", "foo"],
    ["install", "--prefix", "/tmp/x", "foo"],
    ["install", "-g", "foo"],
    ["install", "-DE", "foo"],
    ["install", "--save-d", "foo"],
    ["install", "--save-dev", "false"],
    ["install", "--save-prefix=>=", "foo"],
    ["install", "--save-prefix"],
    ["add", "--script-shell=/tmp/x"],
    ["i", "--git", "/workspace/x"],
    ["ci", "--ignore-scripts=false"],
    ["clean-install", "--registry=https://registry.example.com"],
    ["ci", "foo"],
    ["install", "--", "--ignore-scripts=false"],
    ["install", "https://example.com/foo.tgz"],
    ["install", "git+https://github.com/a/b.git"],
    ["install", "git+ssh://git@github.com/a/b.git"],
    ["install", "git@github.com:a/b.git"],
    ["install", "github:a/b"],
    ["install", "a/b"],
    ["install", "foo@https://example.com/foo.tgz"],
    ["install", "foo@github:a/b"],
    ["install", "foo@a/b"],
    ["install", "foo@npm:bar@1.0.0"],
    ["install", "foo@file:../bar"],
    ["install", "file:../bar"],
    ["install", "."],
    ["install", ".."],
    ["install", "./foo"],
    ["install", "/tmp/foo"],
    ["install", "~/foo"],
    ["install", "C:\\foo"],
    ["install", "foo.tgz"],
    ["install", "foo.tar.gz"],
    ["install", "foo@bar.tar"],
    ["install", "foo@."],
    ["install", "foo@"],
    ["install", ""],
    ["view"],
    ["view", ".", "version"],
    ["view", "https://example.com/foo.tgz"],
    ["view", "a/b"],
    ["view", "foo", "--registry=https://registry.example.com"],
    ["--ignore-scripts=false", "install", "foo"],
    ["--prefix", "/tmp/x", "install"],
    ["-g", "install", "foo"],
    ["install-test"],
    ["it"],
    ["cit"],
    ["install-cl"],
    ["installTest"],
    ["update"],
    ["audit", "fix"],
    ["exec", "foo"],
    ["x", "foo"],
    ["init", "foo"],
    ["create", "foo"],
    ["publish"],
    ["login"],
    ["adduser"],
    ["pack", "foo"],
    ["cache", "add", "foo"],
    ["config", "set", "ignore-scripts", "false"],
    ["c", "set", "registry=https://registry.example.com"],
    ["set", "ignore-scripts=false"],
    ["config"]
  ])("refuses npm %j %j %j", (...argv) => {
    const decision = decide(argv);
    expect(decision.allow).toBe(false);
    expect((decision as { reason: string }).reason).not.toBe("");
  });

  it("exits 1 with a clear message, without starting npm, when it refuses", () => {
    const child = spawnSync(process.execPath, [path.resolve("sandbox/npm-guard.cjs"), "publish"], { encoding: "utf8" });
    expect(child.status).toBe(1);
    expect(child.stderr).toBe('brownout npm guard: refused: npm "publish" is not allowed in the sandbox\n');
    expect(child.stdout).toBe("");
  });
});
