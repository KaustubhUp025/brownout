import { describe, it, expect, vi, beforeEach } from "vitest";
import { ensureSandboxInfra } from "../src/sandbox/infra.js";
import { execFile } from "node:child_process";

vi.mock("node:child_process", () => ({
  execFile: vi.fn()
}));

describe("ensureSandboxInfra internal network check", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it("throws and never starts proxy when network inspect reports false", async () => {
    const mockedExecFile = execFile as unknown as ReturnType<typeof vi.fn>;
    mockedExecFile.mockImplementation((cmd, args, _options, cb) => {
      if (args && args.includes("inspect") && args.includes("--format")) {
        cb(null, { stdout: "false\n", stderr: "" });
        return;
      }
      cb(null, { stdout: "", stderr: "" });
    });

    await expect(ensureSandboxInfra()).rejects.toThrow("Docker network brownout-egress is not internal");

    const proxyRunCall = mockedExecFile.mock.calls.find(
      (call) => Array.isArray(call[1]) && call[1].includes("run") && call[1].includes("brownout-proxy:latest")
    );
    expect(proxyRunCall).toBeUndefined();
  });

  it("starts proxy when network inspect reports true", async () => {
    const mockedExecFile = execFile as unknown as ReturnType<typeof vi.fn>;
    mockedExecFile.mockImplementation((cmd, args, _options, cb) => {
      if (args && args.includes("inspect") && args.includes("--format")) {
        cb(null, { stdout: "true\n", stderr: "" });
        return;
      }
      cb(null, { stdout: "", stderr: "" });
    });

    await expect(ensureSandboxInfra()).resolves.toBeUndefined();

    const proxyRunCall = mockedExecFile.mock.calls.find(
      (call) => Array.isArray(call[1]) && call[1].includes("run") && call[1].includes("brownout-proxy:latest")
    );
    expect(proxyRunCall).toBeDefined();
  });
});
