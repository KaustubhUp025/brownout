import { describe, it, expect, vi } from "vitest";
import os from "node:os";
import path from "node:path";
import { DockerSandboxRunner } from "../src/sandbox/runner.js";
import * as tirionResultModule from "../src/sandbox/tirionResult.js";

vi.mock("../src/sandbox/tirionResult.js", async (importOriginal) => {
  const actual = await importOriginal<typeof tirionResultModule>();
  return {
    ...actual,
    executeTirionSubagentAttempt: vi.fn().mockResolvedValue({
      exitCode: 0,
      stdout: "",
      stderr: "",
      durationMs: 100
    })
  };
});

describe("DockerSandboxRunner.runAttempt arguments", () => {
  it("captures args used in runAttempt containing prompt, proxy, work folder mount and never the secret key value", async () => {
    process.env.TIRION_GOOGLE_KEY = "secret_key_12345";
    try {
      const runner = new DockerSandboxRunner("brownout-sandbox:test");
      const workDir = os.tmpdir();
      const taskFilePath = path.join(workDir, "task.md");
      await runner.runAttempt({
        workDir,
        taskFilePath,
        runKey: "test-run"
      });

      const mockedFn = tirionResultModule.executeTirionSubagentAttempt as any;
      expect(mockedFn).toHaveBeenCalled();
      const lastCall = mockedFn.mock.calls[mockedFn.mock.calls.length - 1][0];
      const args: string[] = lastCall.args;

      expect(args).toContain("@/task.md");
      expect(args).toContain("HTTPS_PROXY=http://brownout-proxy:8888");
      expect(args).toContain("--max-model-requests");
      expect(args).toContain("40");
      const resolvedWorkDir = path.resolve(workDir);
      expect(args.some((a) => a.includes(resolvedWorkDir))).toBe(true);
      expect(args.join(" ")).not.toContain("secret_key_12345");
    } finally {
      delete process.env.TIRION_GOOGLE_KEY;
    }
  });
});
