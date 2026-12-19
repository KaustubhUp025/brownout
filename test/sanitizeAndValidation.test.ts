import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { checkSecretRules } from "../src/boundary/secretRules.js";
import { parseWorkflowYaml } from "../src/scout/parseWorkflows.js";
import { Ledger } from "../src/store/ledger.js";
import { sanitizeTerminalOutput, validateComponent } from "../src/util/sanitize.js";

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

  it("redacts Anthropic keys, and the secret scan reports them", () => {
    // Low entropy on purpose, so only the sk-ant- pattern can catch it.
    const fakeKey = `sk-ant-api03-${"a".repeat(40)}`;

    expect(sanitizeTerminalOutput(`auth failed for ${fakeKey}`)).toBe("auth failed for [REDACTED]");

    const changeSet = { added: { "config.js": `const key = "${fakeKey}";` }, modified: {}, deleted: [] };
    expect(checkSecretRules(changeSet, os.tmpdir()).violations).toHaveLength(1);
  });

  it("handles empty or invalid type inputs safely", () => {
    expect(sanitizeTerminalOutput("")).toBe("");
    expect(sanitizeTerminalOutput(123 as any)).toBe("");
  });

  it("ensures LLM output containing ESC sequences prints with no ESC byte", () => {
    const hostileLlmOutput = {
      component: "playwright\u001b[31m",
      confidence: 0.9,
      markdownSummary: "### Diagnosis: \u001b[2JJob / Task\n- **Verdict**: Regression\u001b[0m"
    };

    const sanitizedSummary = sanitizeTerminalOutput(hostileLlmOutput.markdownSummary);
    const sanitizedComp = sanitizeTerminalOutput(hostileLlmOutput.component);

    expect(sanitizedSummary).not.toContain("\u001b");
    expect(sanitizedSummary).not.toContain("\x1b");
    expect(sanitizedComp).not.toContain("\u001b");
    expect(sanitizedComp).not.toContain("\x1b");
  });
});

describe("Component Validation", () => {
  it("accepts valid package names", () => {
    expect(validateComponent("playwright")).toBe("playwright");
    expect(validateComponent("@playwright/test")).toBe("@playwright/test");
    expect(validateComponent("@axe-core/playwright")).toBe("@axe-core/playwright");
    expect(validateComponent("@types/node")).toBe("@types/node");
    expect(validateComponent("ruby")).toBe("ruby");
  });

  it("rejects hostile components and logs rejections to ledger", () => {
    const tmpDir = path.join(os.tmpdir(), `brownout-comp-val-test-${Date.now()}`);
    const ledger = new Ledger({ runId: "comp-val-run-1", runsDir: tmpDir });

    const hostileInputs = ["a.*.*.*.*b", "../x", "x\u001b[2J", "<script>alert(1)</script>", "foo/bar/baz"];

    for (const hostile of hostileInputs) {
      expect(validateComponent(hostile, ledger)).toBe("unknown");
    }

    const records = ledger.read();
    const rejections = records.filter((r) => r.step === "component_validation" && r.event === "rejected");
    expect(rejections.length).toBe(hostileInputs.length);

    fs.rmSync(tmpDir, { recursive: true, force: true });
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
