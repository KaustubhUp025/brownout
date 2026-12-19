import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

function getAllFiles(dir: string, suffix = ".ts"): string[] {
  const results: string[] = [];
  const list = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of list) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...getAllFiles(fullPath, suffix));
    } else if (entry.isFile() && entry.name.endsWith(suffix)) {
      results.push(fullPath);
    }
  }
  return results;
}

describe("src/ no test environment variables check", () => {
  it("src/ never inspects test environment variables or test fakes (VITEST, NODE_ENV, BROWNOUT_DOCKER_TESTS, BROWNOUT_SANDBOX_RUNNER, BROWNOUT_TIRION_BIN, LocalProcessSandboxRunner, FAKE_*)", () => {
    const srcDir = path.resolve("src");
    const tsFiles = getAllFiles(srcDir);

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

  it("src/ never refers to test/ or its fixtures and fakes", () => {
    // `test/` on its own is a path rule about target repositories; these are references to this repo's tests.
    const testReference = /\bfixtures\b|\bfakes\b|\bFake[A-Z]\w*|\.\.[\\/]test[\\/]/;
    const matches = getAllFiles(path.resolve("src"), "")
      .filter((file) => testReference.test(fs.readFileSync(file, "utf8")))
      .map((file) => path.relative(process.cwd(), file));

    expect(matches).toEqual([]);
  });

  it("no verifier or guard code can merge, approve or ready a PR, or calls a model", () => {
    const files = [
      ...getAllFiles(path.resolve("src/guard")),
      ...getAllFiles(path.resolve("src/verifier")),
      path.resolve("src/crew/verifierWorkflow.ts"),
      path.resolve("src/crew/laneRuns.ts")
    ];
    const merging = /\/merges?\b|\/reviews\b|mergePullRequest|AutoMerge|ReadyForReview|ready_for_review|APPROVE|\.api\(/;
    const model = /llmFallback|config\/model|anthropic|gemini|ModelProvider|\.generate\(/i;
    const matches = files
      .filter((file) => {
        const content = fs.readFileSync(file, "utf8");
        return merging.test(content) || model.test(content);
      })
      .map((file) => path.relative(process.cwd(), file));

    expect(matches).toEqual([]);
    expect(fs.readFileSync(path.resolve("src/github/gh.ts"), "utf8")).not.toMatch(/\/merges?\b|\/reviews\b|ready_for_review/);
  });

  it("src/ never writes to git internals (writeFileSync or cpSync lines mentioning refs or objects)", () => {
    const srcDir = path.resolve("src");
    const tsFiles = getAllFiles(srcDir);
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

  it("src/ and sandbox/ never mention allow_unsafe_endpoint", () => {
    const files = ["src", "sandbox"].flatMap((dir) => getAllFiles(path.resolve(dir), ""));
    const matches = files
      .filter((file) => fs.readFileSync(file, "utf8").includes("allow_unsafe_endpoint"))
      .map((file) => path.relative(process.cwd(), file));

    expect(matches).toEqual([]);
  });
});
