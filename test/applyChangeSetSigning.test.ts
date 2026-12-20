import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { applyChangeSet } from "../src/migrator/applyChangeSet.js";

it("commits without signing, also when the user's git signs every commit", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "brownout-sign-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: "pipe" }).trim();
  try {
    git("init");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-m", "base");
    git("config", "commit.gpgsign", "true");
    git("config", "gpg.program", "no-such-gpg");
    const baseSha = git("rev-parse", "HEAD");

    const result = await applyChangeSet({
      cleanDir: dir, baseSha, sha7: baseSha.slice(0, 7), component: "c", to: "t", runKey: "sign",
      changeSet: { added: { "a.txt": "a\n" }, modified: {}, deleted: [] }
    });

    expect(result.outcome).toBe("done");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
