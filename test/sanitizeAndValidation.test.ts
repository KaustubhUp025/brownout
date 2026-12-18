import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseWorkflowYaml } from "../src/scout/parseWorkflows.js";
import { Ledger } from "../src/store/ledger.js";
import { sanitizeTerminalOutput } from "../src/util/sanitize.js";

describe("Sanitize Terminal Output", () => {
  it("leaves normal strings unchanged", () => {
    expect(sanitizeTerminalOutput("axe")).toBe("axe");
    expect(sanitizeTerminalOutput("job_123-abc")).toBe("job_123-abc");
    expect(sanitizeTerminalOutput("Playwright --with-deps")).toBe("Playwright --with-deps");
  });

  it("replaces C0 and C1 control characters with ?", () => {
    // ESC (\u001b), NUL (\u0000), LF (\u000a), CR (\u000d), DEL (\u007f), C1 (\u009f)
    const dangerous = "bad\u001b[31mstring\u0000with\ncontrol\r\u007fchars\u009f";
    const sanitized = sanitizeTerminalOutput(dangerous);
    expect(sanitized).toBe("bad?[31mstring?with?control??chars?");
    expect(/[\u0000-\u001f\u007f-\u009f]/.test(sanitized)).toBe(false);
  });

  it("handles empty or invalid type inputs safely", () => {
    expect(sanitizeTerminalOutput("")).toBe("");
    expect(sanitizeTerminalOutput(123 as any)).toBe("");
  });
});

describe("Job ID Validation in Parser", () => {
  it("accepts valid job IDs matching ^[A-Za-z_][A-Za-z0-9_-]*$", () => {
    const yaml = `
name: Valid Jobs Workflow
jobs:
  build:
    runs-on: ubuntu-latest
  _test-job_123:
    runs-on: ubuntu-latest
`;
    const parsed = parseWorkflowYaml(yaml, ".github/workflows/test.yml");
    expect(parsed.jobs).toHaveLength(2);
    expect(parsed.jobs.map((j) => j.id)).toEqual(["build", "_test-job_123"]);
  });

  it("skips invalid job IDs and logs a ledger warning when ledger is provided", () => {
    const tmpDir = path.join(os.tmpdir(), `brownout-val-test-${Date.now()}`);
    const ledger = new Ledger({ runId: "val-run-1", runsDir: tmpDir });

    const yaml = `
name: Invalid Jobs Workflow
jobs:
  123startWithDigit:
    runs-on: ubuntu-latest
  validJob:
    runs-on: ubuntu-latest
  job with spaces:
    runs-on: ubuntu-latest
  job.with.dot:
    runs-on: ubuntu-latest
`;
    const parsed = parseWorkflowYaml(yaml, ".github/workflows/test.yml", ledger);
    expect(parsed.jobs).toHaveLength(1);
    expect(parsed.jobs[0].id).toBe("validJob");

    const records = ledger.read();
    const warnings = records.filter((r) => r.step === "parser" && r.event === "warning");
    expect(warnings.length).toBe(3);
    expect(warnings[0].data.jobId).toBe("123startWithDigit");
    expect(warnings[1].data.jobId).toBe("job with spaces");
    expect(warnings[2].data.jobId).toBe("job.with.dot");

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
