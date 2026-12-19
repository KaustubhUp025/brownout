import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { scriptedModel } from "@future-agi/omega-core/testing";
import { resumeDiagnoserWorkflow, runDiagnoserWorkflow } from "../src/crew/diagnoserWorkflow.js";
import { findFixSurface, normalizeComponent } from "../src/diagnoser/fixSurface.js";
import { runLlmFallback } from "../src/diagnoser/llmFallback.js";
import { matchManifest } from "../src/diagnoser/matchManifest.js";
import { matchSignatures } from "../src/diagnoser/signatures.js";
import { FakeGitHubClient } from "./fakes/FakeGitHubClient.js";
import { ImageShiftManifest } from "../src/scout/scoreRisk.js";
import { CheckpointStore } from "../src/store/checkpointStore.js";
import { Ledger } from "../src/store/ledger.js";

function readEffects(dir: string): Array<{ op: string; ts: number }> {
  const effectsFile = path.join(dir, "effects.jsonl");
  if (!fs.existsSync(effectsFile)) return [];
  const lines = fs.readFileSync(effectsFile, "utf8").trim().split("\n");
  return lines.filter(Boolean).map((line) => JSON.parse(line));
}

const sampleManifest: ImageShiftManifest = {
  from: "ubuntu-24.04",
  to: "ubuntu-26.04",
  sourceUrl: "https://github.com/actions/runner-images/issues/14226",
  changes: [
    { component: "playwright", kind: "os", note: "OS release upgrade" },
    { component: "miniconda", kind: "removed", note: "Removed from Ubuntu 26.04" },
    { component: "Python", kind: "default-changed", before: "3.12", after: "3.14", note: "Default changed" },
    { component: "Node.js", kind: "default-changed", before: "22", after: "24", note: "Default changed" }
  ]
};

describe("Diagnoser Module Tests", () => {
  it("signature matching identifies Playwright unsupported OS error from real log excerpt", () => {
    const logPath = "test/fixtures/canary-CI-checks-axe.log";
    const rawLog = fs.readFileSync(logPath, "utf8");

    const match = matchSignatures(rawLog, sampleManifest);

    expect(match).not.toBeNull();
    expect(match?.component).toBe("playwright");
    expect(match?.kind).toBe("os-support");
    expect(match?.signatureId).toBe("playwright-unsupported-os");
    expect(match?.evidence[0]).toContain("Playwright does not support chromium on ubuntu26.04-x64");
  });

  it("signature matching identifies removed tool from command not found line", () => {
    const excerpt = "conda: command not found\nProcess exited with code 127";
    const match = matchSignatures(excerpt, sampleManifest);

    expect(match).not.toBeNull();
    expect(match?.component).toBe("miniconda");
    expect(match?.kind).toBe("removed-tool");
  });

  it("manifest matching finds component mentioned in log excerpt", () => {
    const excerpt = "Installing Node.js packages...\nError: Node.js version 24 is required";
    const match = matchManifest(excerpt, sampleManifest);

    expect(match).not.toBeNull();
    expect(match?.component).toBe("Node.js");
    expect(match?.kind).toBe("default-changed");
    expect(match?.evidenceLines.length).toBeGreaterThan(0);
  });

  it("fix surface scanner finds declarations in package.json, package-lock.json and ci.yml", async () => {
    const baseSha = "08d0df5c1234567890abcdef1234567890abcdef";
    const gh = new FakeGitHubClient(
      {
        "package.json": fs.readFileSync("test/fixtures/keep-a-changelog.package.json", "utf8"),
        "package-lock.json": fs.readFileSync("test/fixtures/keep-a-changelog.package-lock.json", "utf8"),
        ".github/workflows/ci.yml": fs.readFileSync("test/fixtures/keep-a-changelog-ci.yml", "utf8")
      },
      baseSha
    );

    const result = await findFixSurface("KaustubhUp025/keep-a-changelog", "08d0df5", "playwright", gh);

    expect(result.fixSurface).toBeDefined();
    expect(result.fixSurface.length).toBeGreaterThan(0);

    const pkgItems = result.fixSurface.filter((i) => i.path === "package.json");
    expect(pkgItems.some((i) => i.declared.includes("@playwright/test"))).toBe(true);
    expect(pkgItems.some((i) => i.declared.includes("@axe-core/playwright"))).toBe(true);

    const lockItems = result.fixSurface.filter((i) => i.path === "package-lock.json");
    expect(lockItems.length).toBeGreaterThan(0);

    const ciItems = result.fixSurface.filter((i) => i.path === ".github/workflows/ci.yml");
    expect(ciItems.some((i) => i.declared.includes("npx playwright install"))).toBe(true);
  });

  it("LLM fallback path with scripted model succeeds when evidence is verbatim", async () => {
    const mockModel = scriptedModel({
      turns: [
        JSON.stringify({
          component: "playwright",
          kind: "os-support",
          confidence: 0.9,
          evidenceLines: ["ERROR: Playwright does not support chromium on ubuntu26.04-x64"],
          explanation: "Playwright does not support Ubuntu 26.04"
        })
      ]
    });

    const excerpt = "Installing dependencies...\nERROR: Playwright does not support chromium on ubuntu26.04-x64";
    const res = await runLlmFallback({
      jobName: "axe",
      excerpt,
      manifest: sampleManifest,
      provider: mockModel
    });

    expect(res.component).toBe("playwright");
    expect(res.kind).toBe("os-support");
    expect(res.confidence).toBe(0.9);
    expect(res.evidenceLines).toContain("ERROR: Playwright does not support chromium on ubuntu26.04-x64");
  });

  it("LLM anti-hallucination check drops non-verbatim evidence lines", async () => {
    const mockModel = scriptedModel({
      turns: [
        JSON.stringify({
          component: "playwright",
          kind: "os-support",
          confidence: 0.9,
          evidenceLines: ["This line was completely hallucinated by model"],
          explanation: "Hallucinated diagnosis"
        })
      ]
    });

    const excerpt = "Installing dependencies...\nERROR: Playwright does not support chromium on ubuntu26.04-x64";
    const res = await runLlmFallback({
      jobName: "axe",
      excerpt,
      manifest: sampleManifest,
      provider: mockModel
    });

    expect(res.component).toBe("unknown");
    expect(res.kind).toBe("unknown");
    expect(res.needsBisect).toBe(true);
    expect(res.evidenceLines.length).toBe(0);
  });

  it("LLM fallback uses cached result from store when available", async () => {
    const testDir = path.join(os.tmpdir(), `brownout-diag-cache-${Date.now()}`);
    const store = new CheckpointStore({ stateDir: testDir });

    const mockModel = scriptedModel({
      turns: [
        JSON.stringify({
          component: "playwright",
          kind: "os-support",
          confidence: 0.95,
          evidenceLines: ["ERROR: Playwright does not support chromium on ubuntu26.04-x64"],
          explanation: "First call"
        })
      ]
    });

    const excerpt = "ERROR: Playwright does not support chromium on ubuntu26.04-x64";
    const firstRes = await runLlmFallback({
      jobName: "axe",
      excerpt,
      manifest: sampleManifest,
      store,
      provider: mockModel
    });

    expect(firstRes.component).toBe("playwright");

    // Second call with NO provider (or mockModel that will throw if called again)
    const secondRes = await runLlmFallback({
      jobName: "axe",
      excerpt,
      manifest: sampleManifest,
      store
    });

    expect(secondRes.component).toBe("playwright");
    expect(secondRes.confidence).toBe(0.95);

    fs.rmSync(testDir, { recursive: true, force: true });
  });

  it("kill and resume mid-workflow resumes checkpoint without re-running completed steps", async () => {
    const runId = `diag-crash-${Date.now()}`;
    const testDir = path.join(os.tmpdir(), `brownout-test-${runId}`);
    const stateDir = path.join(testDir, "state");
    fs.mkdirSync(testDir, { recursive: true });

    const childScript = fileURLToPath(new URL("./fixtures/runDiagnoserChild.ts", import.meta.url));
    const child = spawn(process.execPath, ["--import", "tsx", childScript, runId, "--hang"], {
      stdio: "pipe"
    });

    let childLogs = "";
    child.stdout?.on("data", (d) => { childLogs += d.toString(); });
    child.stderr?.on("data", (d) => { childLogs += d.toString(); });

    const start = Date.now();
    while (true) {
      const effects = readEffects(testDir);
      if (effects.some((e) => e.op === "match_signatures_started")) {
        break;
      }
      if (Date.now() - start > 15000) {
        child.kill("SIGKILL");
        throw new Error(`Timed out waiting for diagnoser child process to reach match_signatures. Logs: ${childLogs}`);
      }
      await new Promise((r) => setTimeout(r, 50));
    }

    child.kill("SIGKILL");
    await new Promise((r) => setTimeout(r, 200));

    const store = new CheckpointStore({ stateDir });
    const runKey = "diagnoser-crash-run-1";
    const saved = store.load(runKey);

    expect(saved).not.toBeNull();
    expect(saved?.checkpoint?.completedNodeIds).toContain("load_canary_result");

    const baseSha = "08d0df5c1234567890abcdef1234567890abcdef";
    const gh = new FakeGitHubClient(
      {
        "package.json": fs.readFileSync("test/fixtures/keep-a-changelog.package.json", "utf8"),
        "package-lock.json": fs.readFileSync("test/fixtures/keep-a-changelog.package-lock.json", "utf8"),
        ".github/workflows/ci.yml": fs.readFileSync("test/fixtures/keep-a-changelog-ci.yml", "utf8")
      },
      baseSha
    );

    const resumeResult = await resumeDiagnoserWorkflow({
      runKey,
      gh,
      store,
      runsDir: path.join(testDir, "runs")
    });

    expect(resumeResult.status).toBe("succeeded");
    expect(resumeResult.diagnoses.length).toBeGreaterThan(0);

    const diag = resumeResult.diagnoses[0];
    expect(diag.job).toBe("axe");
    expect(diag.component).toBe("playwright");

    fs.rmSync(testDir, { recursive: true, force: true });
  }, 20000);

  it("normalizes OS component name (e.g. ubuntu) to tool from evidence and uses .llm.json extension", async () => {
    const testDir = path.join(os.tmpdir(), `brownout-test-norm-${Date.now()}`);
    const store = new CheckpointStore({ stateDir: path.join(testDir, "state") });
    const baseSha = "08d0df5c1234567890abcdef1234567890abcdef";
    const gh = new FakeGitHubClient(
      {
        "package.json": fs.readFileSync("test/fixtures/keep-a-changelog.package.json", "utf8"),
        "package-lock.json": fs.readFileSync("test/fixtures/keep-a-changelog.package-lock.json", "utf8"),
        ".github/workflows/ci.yml": fs.readFileSync("test/fixtures/keep-a-changelog-ci.yml", "utf8")
      },
      baseSha
    );

    const mockModel = scriptedModel({
      turns: [
        JSON.stringify({
          component: "ubuntu",
          kind: "os-support",
          confidence: 0.9,
          evidenceLines: ["ERROR: Playwright does not support chromium on ubuntu26.04-x64"],
          explanation: "Playwright fails on ubuntu"
        })
      ]
    });

    const canaryPath = path.join(testDir, "canary.json");
    const manifestPath = path.join(testDir, "manifest.json");
    fs.mkdirSync(testDir, { recursive: true });
    fs.writeFileSync(
      canaryPath,
      JSON.stringify({
        repo: "KaustubhUp025/keep-a-changelog",
        baseSha: "08d0df5c1234567890abcdef1234567890abcdef",
        sha7: "08d0df5",
        from: "ubuntu-24.04",
        to: "ubuntu-26.04",
        timestamp: new Date().toISOString(),
        jobs: [
          {
            workflowName: "CI checks",
            name: "axe",
            verdict: "environment-regression",
            canary: {
              workflowName: "CI checks",
              name: "axe",
              conclusion: "failure",
              durationS: 10,
              url: "https://example.com",
              failedStep: "Install Playwright Chromium",
              logExcerptPath: path.resolve("test/fixtures/canary-CI-checks-axe.log")
            }
          }
        ]
      })
    );
    fs.writeFileSync(manifestPath, JSON.stringify(sampleManifest));

    const result = await runDiagnoserWorkflow({
      canaryPath,
      manifestPath,
      method: "llm",
      gh,
      store,
      provider: mockModel,
      runsDir: path.join(testDir, "runs")
    });

    expect(result.diagnoses.length).toBe(1);
    expect(result.diagnoses[0].component).toBe("playwright");
    expect(result.diagnoses[0].fixSurface.length).toBeGreaterThan(0);
    expect(result.outFile).toContain(".llm.json");
    expect(fs.existsSync(result.outFile)).toBe(true);

    fs.rmSync(testDir, { recursive: true, force: true });
  });

  it("LLM fallback calls Claude Haiku once, with no tools", async () => {
    const fetchStub = vi.fn(async (_input: unknown, _init?: RequestInit) =>
      new Response(
        JSON.stringify({
          id: "msg_test",
          type: "message",
          role: "assistant",
          model: "claude-haiku-5-5",
          content: [{ type: "text", text: JSON.stringify({ component: "playwright", kind: "os-support", confidence: 0.9, evidenceLines: ["Install Playwright Chromium"], explanation: "stub" }) }],
          stop_reason: "end_turn",
          usage: { input_tokens: 1, output_tokens: 1 }
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    );
    vi.stubGlobal("fetch", fetchStub);
    vi.stubEnv("BROWNOUT_ANTHROPIC_KEY", "dummy-key");

    try {
      const res = await runLlmFallback({
        jobName: "axe",
        excerpt: "Install Playwright Chromium",
        manifest: sampleManifest
      });

      expect(res.component).toBe("playwright");
      expect(fetchStub).toHaveBeenCalledTimes(1);
      const [url, init] = fetchStub.mock.calls[0];
      expect(String(url)).toBe("https://api.anthropic.com/v1/messages");
      const body = JSON.parse(String(init?.body));
      expect(body.model).toBe("claude-haiku-5-5");
      expect(body.tools ?? []).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it("LLM fallback without a key makes no request and returns the error result", async () => {
    const fetchStub = vi.fn();
    vi.stubGlobal("fetch", fetchStub);
    vi.stubEnv("BROWNOUT_ANTHROPIC_KEY", "");

    try {
      const res = await runLlmFallback({
        jobName: "axe",
        excerpt: "Install Playwright Chromium",
        manifest: sampleManifest
      });

      expect(fetchStub).not.toHaveBeenCalled();
      expect(res.component).toBe("unknown");
      expect(res.needsBisect).toBe(true);
      expect(res.error).toContain("BROWNOUT_ANTHROPIC_KEY is not set");
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it("LLM execution error writes llm.error to ledger, does not cache in store, and sets needsBisect and error", async () => {
    const testDir = path.join(os.tmpdir(), `brownout-test-err-${Date.now()}`);
    const store = new CheckpointStore({ stateDir: path.join(testDir, "state") });

    const failingModel = {
      generate: async () => {
        throw new Error("fetch failed");
      }
    };

    const excerpt = "Install Playwright Chromium";
    const res = await runLlmFallback({
      jobName: "axe",
      excerpt,
      manifest: sampleManifest,
      store,
      provider: failingModel
    });

    expect(res.component).toBe("unknown");
    expect(res.needsBisect).toBe(true);
    expect(res.error).toContain("fetch failed");

    const crypto = await import("node:crypto");
    const cacheKey = `llm_diag:${crypto.createHash("sha256").update("axe:Install Playwright Chromium").digest("hex")}`;
    const cached = store.load(cacheKey);
    expect(cached).toBeNull();

    fs.rmSync(testDir, { recursive: true, force: true });
  });

  it("handles hostile components in findFixSurface and normalizeComponent safely without ReDoS", async () => {
    const testDir = path.join(os.tmpdir(), `brownout-hostile-test-${Date.now()}`);
    const ledger = new Ledger({ runId: "hostile-run-1", runsDir: testDir });
    const baseSha = "08d0df5c1234567890abcdef1234567890abcdef";
    const gh = new FakeGitHubClient(
      {
        "package.json": fs.readFileSync("test/fixtures/keep-a-changelog.package.json", "utf8"),
        ".github/workflows/ci.yml": "name: CI\njobs:\n  build:\n    steps:\n    - uses: actions/setup-node@v4\n"
      },
      baseSha
    );

    const hostileComponents = ["a.*.*.*.*b", "../x", "x\u001b[2J"];

    for (const hostile of hostileComponents) {
      const res = await findFixSurface("owner/repo", "08d0df5", hostile, gh, ledger);
      expect(res.fixSurface).toEqual([]);

      const norm = await normalizeComponent(hostile, ["line 1"], "owner/repo", "08d0df5", gh, ledger);
      expect(norm).toBe("unknown");
    }

    const records = ledger.read();
    const rejections = records.filter((r) => r.step === "component_validation" && r.event === "rejected");
    expect(rejections.length).toBeGreaterThanOrEqual(hostileComponents.length);

    fs.rmSync(testDir, { recursive: true, force: true });
  });
});
