import { describe, it, expect, vi } from "vitest";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { DockerSandboxRunner } from "../src/sandbox/runner.js";
import * as tirionResultModule from "../src/sandbox/tirionResult.js";

vi.mock("../src/sandbox/tirionResult.js", async (importOriginal) => {
  const actual = await importOriginal<typeof tirionResultModule>();
  return {
    ...actual,
    executeTirionSubagentAttempt: vi.fn().mockImplementation(async (options) => {
      if (options.command === process.execPath) {
        return actual.executeTirionSubagentAttempt(options);
      }
      return {
        exitCode: 0,
        stdout: "",
        stderr: "",
        durationMs: 100
      };
    })
  };
});

describe("DockerSandboxRunner.runAttempt arguments", () => {
  it("captures args used in runAttempt containing prompt, proxy, work folder mount and never the secret key value", async () => {
    process.env.BROWNOUT_ANTHROPIC_KEY = "secret_key_12345";
    process.env.SOME_OTHER_SECRET = "other_secret_999";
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
      expect(args).toContain("--allow-network");
      expect(args).not.toContain("--allow-network=registry.npmjs.org");
      expect(args).toContain("TIRION_HOME=/tmp/.tirion");

      const permIndex = args.indexOf("--prompt-permission-mode");
      expect(permIndex).toBeGreaterThan(-1);
      expect(args[permIndex + 1]).toBe("fail-on-ask");

      const netIndex = args.indexOf("--network");
      expect(netIndex).toBeGreaterThan(-1);
      expect(args[netIndex + 1]).toBe("brownout-egress");

      expect(args).toContain("--max-model-requests");
      expect(args).toContain("40");
      expect(args[args.indexOf("--build-provider-profile") + 1]).toBe("anthropic");
      expect(args[args.indexOf("--build-base-model") + 1]).toBe("claude-haiku-5-5");
      expect(args.join(" ")).toContain("--reasoning-effort high");
      expect(args.join(" ")).toContain("-e BROWNOUT_ANTHROPIC_KEY");
      expect(args.join(" ")).not.toContain("ANTHROPIC_API_KEY=");
      expect(args).not.toContain("ANTHROPIC_API_KEY");
      expect(lastCall.env).toHaveProperty("BROWNOUT_ANTHROPIC_KEY");
      expect(lastCall.env).not.toHaveProperty("ANTHROPIC_API_KEY");

      const resolvedWorkDir = path.resolve(workDir);
      expect(args.some((a) => a.includes(resolvedWorkDir))).toBe(true);
      expect(args.join(" ")).not.toContain("secret_key_12345");
      // The model key has to be in docker's environment for `-e NAME`; no other parent secret may be.
      expect(args.join(" ")).not.toContain("other_secret_999");
      expect(Object.values(lastCall.env)).not.toContain("other_secret_999");
    } finally {
      delete process.env.SOME_OTHER_SECRET;
      delete process.env.BROWNOUT_ANTHROPIC_KEY;
    }
  });

  it("reports cost from usage.session when a failed run has no usage.turn", async () => {
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "brownout-test-cost-"));
    const taskFilePath = path.join(workDir, "task.md");
    fs.writeFileSync(taskFilePath, "# Task", "utf8");

    try {
      const event = JSON.stringify({ type: "session_usage", data: { cost: { estimated_usd_micros: 20000 } } });
      const code = `console.log(${JSON.stringify(event)}); process.exitCode = 1;`;

      const res = await tirionResultModule.executeTirionSubagentAttempt({
        command: process.execPath,
        args: ["-e", code],
        env: {},
        workDir,
        taskFilePath,
        provider: "anthropic",
        model: "claude-haiku-5-5",
        timeoutSecs: 10,
        subagentId: "test-failed-cost",
        subagentName: "Test Failed Cost"
      });

      expect(res.costMicros).toBe(20000);
      expect(res.exitCode).toBe(1);
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });
});
