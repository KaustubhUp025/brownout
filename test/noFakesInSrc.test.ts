import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

function getAllTsFiles(dir: string): string[] {
  const results: string[] = [];
  const list = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of list) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...getAllTsFiles(fullPath));
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      results.push(fullPath);
    }
  }
  return results;
}

describe("src/ no test environment variables check", () => {
  it("src/ never inspects test environment variables or test fakes (VITEST, NODE_ENV, BROWNOUT_DOCKER_TESTS, BROWNOUT_SANDBOX_RUNNER, BROWNOUT_TIRION_BIN, LocalProcessSandboxRunner, FAKE_*)", () => {
    const srcDir = path.resolve("src");
    const tsFiles = getAllTsFiles(srcDir);

    const testEnvRegex = /process\.env\.(VITEST|NODE_ENV|BROWNOUT_DOCKER_TESTS|BROWNOUT_SANDBOX_RUNNER|BROWNOUT_TIRION_BIN|FAKE_\w+)|["'](VITEST|NODE_ENV|BROWNOUT_DOCKER_TESTS|BROWNOUT_SANDBOX_RUNNER|BROWNOUT_TIRION_BIN|LocalProcessSandboxRunner|FAKE_\w+)["']|LocalProcessSandboxRunner/g;
    const matches: Array<{ file: string; line: number; match: string }> = [];

    for (const file of tsFiles) {
      const content = fs.readFileSync(file, "utf8");
      const lines = content.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        let m: RegExpExecArray | null;
        testEnvRegex.lastIndex = 0;
        while ((m = testEnvRegex.exec(line)) !== null) {
          matches.push({
            file: path.relative(process.cwd(), file),
            line: i + 1,
            match: m[0]
          });
        }
      }
    }

    expect(matches).toEqual([]);
  });

  it("src/ never writes to git internals (writeFileSync or cpSync lines mentioning refs or objects)", () => {
    const srcDir = path.resolve("src");
    const tsFiles = getAllTsFiles(srcDir);
    const matches: Array<{ file: string; line: number; match: string }> = [];

    for (const file of tsFiles) {
      const relPath = path.relative(process.cwd(), file).replace(/\\/g, "/");
      const content = fs.readFileSync(file, "utf8");
      const lines = content.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (
          (line.includes("writeFileSync") || line.includes("cpSync")) &&
          (line.includes("refs") || line.includes("objects"))
        ) {
          matches.push({
            file: relPath,
            line: i + 1,
            match: line.trim()
          });
        }
      }
    }

    expect(matches).toEqual([]);
  });
});
