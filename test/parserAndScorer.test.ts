import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseWorkflowYaml } from "../src/scout/parseWorkflows.js";
import { ImageShiftManifest, scoreJobRisk } from "../src/scout/scoreRisk.js";

describe("Parser and Risk Scorer", () => {
  const fixturePath = path.join(__dirname, "fixtures/keep-a-changelog-ci.yml");
  const manifestPath = path.join(__dirname, "../data/image-shifts/ubuntu-24.04_to_ubuntu-26.04.json");

  const workflowYaml = fs.readFileSync(fixturePath, "utf8");
  const manifest: ImageShiftManifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));

  it("parses jobs, steps, uses, setupInputs and run commands correctly", () => {
    const parsed = parseWorkflowYaml(workflowYaml, ".github/workflows/ci.yml");
    expect(parsed.jobs).toHaveLength(2);

    const testJob = parsed.jobs.find((j) => j.id === "test");
    expect(testJob).toBeDefined();
    expect(testJob?.runsOn).toBe("ubuntu-latest");
    expect(testJob?.usesActions).toContain("ruby/setup-ruby@v1");
    expect(testJob?.setupInputs["ruby-version"]).toBe("3.3");

    const axeJob = parsed.jobs.find((j) => j.id === "axe");
    expect(axeJob).toBeDefined();
    expect(axeJob?.runsOn).toBe("ubuntu-latest");
    expect(axeJob?.usesActions).toContain("ruby/setup-ruby@v1");
    expect(axeJob?.usesActions).toContain("actions/setup-node@v4");
    expect(axeJob?.setupInputs["ruby-version"]).toBe("3.3");
    expect(axeJob?.setupInputs["node-version"]).toBe("20");
    expect(axeJob?.runCommands).toContain("npx playwright install --with-deps chromium");
  });

  it("scores axe job as high risk and test job as low risk", () => {
    const parsed = parseWorkflowYaml(workflowYaml, ".github/workflows/ci.yml");

    const testJob = parsed.jobs.find((j) => j.id === "test")!;
    const testScore = scoreJobRisk(testJob, manifest);
    expect(testScore.risk).toBe("low");
    expect(testScore.reasons.some((r) => r.includes("Explicitly pinned Ruby version"))).toBe(true);

    const axeJob = parsed.jobs.find((j) => j.id === "axe")!;
    const axeScore = scoreJobRisk(axeJob, manifest);
    expect(axeScore.risk).toBe("high");
    expect(axeScore.reasons.some((r) => r.includes("Playwright --with-deps"))).toBe(true);
  });
});
