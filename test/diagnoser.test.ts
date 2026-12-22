import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import type { ModelProvider } from "@future-agi/omega-core";
import { scriptedModel } from "@future-agi/omega-core/testing";
import { resumeDiagnoserWorkflow, runDiagnoserWorkflow } from "../src/crew/diagnoserWorkflow.js";
import { runMigratorWorkflow } from "../src/crew/migratorWorkflow.js";
import { MODEL_KEY_ENV } from "../src/config/model.js";
import type { SandboxRunner } from "../src/sandbox/runner.js";
import { findFixSurface, normalizeComponent } from "../src/diagnoser/fixSurface.js";
import { runLlmFallback } from "../src/diagnoser/llmFallback.js";
import { matchManifest } from "../src/diagnoser/matchManifest.js";
import { matchSignatures } from "../src/diagnoser/signatures.js";
import { FakeGitHubClient } from "./fakes/FakeGitHubClient.js";
import { ImageShiftManifest } from "../src/scout/scoreRisk.js";
import { CheckpointStore } from "../src/store/checkpointStore.js";
import { Ledger } from "../src/store/ledger.js";
import { CHILD_TEST_TIMEOUT_MS, waitForChild } from "./helpers/waitForChild.js";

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
    const excerpt = "conda: command not found\n##[error]Process completed with exit code 127.";
    const match = matchSignatures(excerpt, sampleManifest);

    expect(match).not.toBeNull();
    expect(match?.component).toBe("miniconda");
    expect(match?.kind).toBe("removed-tool");
  });

  describe("a command the new image no longer has", () => {
    const real = JSON.parse(fs.readFileSync("data/image-shifts/ubuntu-24.04_to_ubuntu-26.04.json", "utf8")) as ImageShiftManifest;
    const EXIT_127 = "##[error]Process completed with exit code 127.";
    const WARNING =
      "2026-12-22T06:41:54.8534073Z ##[warning]Node.js 20 is deprecated. The following actions target Node.js 20 but are being forced to run on Node.js 24: actions/checkout@v4";

    it("names typescript for the sh form, and never node", () => {
      const excerpt = ["2026-12-22T06:41:54.6020823Z sh: 1: tsc: not found", EXIT_127, WARNING].join("\n");
      const match = matchSignatures(excerpt, real);
      expect(match).toMatchObject({ component: "typescript", kind: "removed-tool", signatureId: "removed-tool-tsc" });
      expect(match?.evidence).toEqual(["2026-12-22T06:41:54.6020823Z sh: 1: tsc: not found"]);
      expect(matchManifest(excerpt, real)?.component).not.toBe("Node.js");
    });

    it("names typescript for the bash form", () => {
      const line = "/home/runner/work/_temp/0dc2b8e4.sh: line 1: tsc: command not found";
      expect(matchSignatures([line, EXIT_127].join("\n"), real)).toMatchObject({ component: "typescript", signatureId: "removed-tool-tsc" });
    });

    it.each([
      ["a probe followed by another failure", 'which gulp || echo "gulp: command not found"\ngulp: command not found\n##[error]Process completed with exit code 1.'],
      ["npm cache is not found", `npm cache is not found\n${EXIT_127}`],
      ["a command that is not removed", `sh: 1: eslint: not found\n${EXIT_127}`],
      ["only the Node.js 20 warning", `${WARNING}\nsomething else failed\n##[error]Process completed with exit code 1.`]
    ])("does not match %s", (_name, excerpt) => {
      expect(matchSignatures(excerpt, real)).toBeNull();
      expect(matchManifest(excerpt, real)).toBeNull();
    });

    it("does not take a tool the manifest does not name as removed", () => {
      expect(matchSignatures(`sh: 1: tsc: not found\n${EXIT_127}`, sampleManifest)).toBeNull();
    });
  });

  describe("the diagnoser workflow on a command the new image no longer has", () => {
    const BASE_SHA = "a".repeat(40);
    const EXIT_127 = "##[error]Process completed with exit code 127.";
    const EXIT_1 = "##[error]Process completed with exit code 1.";
    const NODE_20_WARNING =
      "##[warning]Node.js 20 is deprecated. The following actions target Node.js 20 but are being forced to run on Node.js 24: actions/checkout@v4";
    const REAL_MANIFEST = "data/image-shifts/ubuntu-24.04_to_ubuntu-26.04.json";

    const lineOf = (text: string, needle: string) => text.split("\n").findIndex((line) => line.includes(needle)) + 1;

    interface WorkflowRun {
      result: Awaited<ReturnType<typeof runDiagnoserWorkflow>>;
      generate: ReturnType<typeof vi.fn>;
      /** The registry fetch of the workflow; by default it fails the test's network rule when it is called. */
      registry: ReturnType<typeof vi.fn>;
      gh: FakeGitHubClient;
      testDir: string;
    }

    /** Runs the real diagnoser workflow on a log, with the repository's files given by FakeGitHubClient. */
    async function withDiagnosis(
      options: {
        repo: string;
        log: string[];
        files: Record<string, string>;
        to?: string;
        withProvider?: boolean;
        /** The same job on the old image, as the canary result has it, and the logs of the jobs by id. */
        control?: { conclusion: string; url: string };
        jobLogs?: Record<number, string>;
        registry?: () => Promise<Response>;
      },
      use: (run: WorkflowRun) => Promise<void>
    ): Promise<void> {
      const testDir = fs.mkdtempSync(path.join(os.tmpdir(), "brownout-removed-tool-"));
      vi.stubEnv("BROWNOUT_TARGETS", options.repo);
      const generate = vi.fn(async () => {
        throw new Error("the model provider must not be called");
      });
      const registry = vi.fn(
        options.registry ??
          (async () => {
            throw new Error("the network must not be used");
          })
      );
      const gh = new FakeGitHubClient(options.files, BASE_SHA);
      for (const [id, text] of Object.entries(options.jobLogs ?? {})) gh.setLog(Number(id), text);
      try {
        const logPath = path.join(testDir, "job.log");
        fs.writeFileSync(logPath, options.log.join("\n"));
        const canaryPath = path.join(testDir, "canary.json");
        fs.writeFileSync(
          canaryPath,
          JSON.stringify({
            repo: options.repo,
            baseSha: BASE_SHA,
            sha7: BASE_SHA.slice(0, 7),
            from: "ubuntu-24.04",
            to: options.to ?? "ubuntu-26.04",
            timestamp: "2026-12-22T00:00:00.000Z",
            jobs: [
              {
                workflowName: "CI",
                name: "build",
                verdict: "environment-regression",
                canary: {
                  workflowName: "CI",
                  name: "build",
                  conclusion: "failure",
                  durationS: 1,
                  url: "https://example.com",
                  failedStep: "Build",
                  logExcerptPath: logPath
                },
                ...(options.control ? { control: { workflowName: "CI", name: "build", durationS: 1, ...options.control } } : {})
              }
            ]
          })
        );
        const result = await runDiagnoserWorkflow({
          canaryPath,
          manifestPath: REAL_MANIFEST,
          method: "auto",
          gh,
          fetchFn: registry as unknown as typeof fetch,
          store: new CheckpointStore({ stateDir: path.join(testDir, "state") }),
          ...(options.withProvider === false ? {} : { provider: { generate } as unknown as ModelProvider }),
          runsDir: path.join(testDir, "runs")
        });
        await use({ result, generate, registry, gh, testDir });
      } finally {
        vi.unstubAllEnvs();
        fs.rmSync(testDir, { recursive: true, force: true });
      }
    }

    const SH_TSC_LOG = [
      "> tsc --noEmit",
      "sh: 1: tsc: not found",
      EXIT_127,
      NODE_20_WARNING
    ];
    const scriptsOnly = JSON.stringify(
      { name: "dba-master", keywords: ["typescript"], scripts: { build: "tsc", typecheck: "tsc --noEmit" } },
      null,
      2
    );
    const withTypescript = JSON.stringify(
      {
        name: "dba-master",
        scripts: { build: "tsc", typecheck: "tsc --noEmit" },
        devDependencies: { typescript: "^5.4.0" }
      },
      null,
      2
    );

    it("an npm script that calls tsc, with typescript only in keywords, gives typescript, removed-tool, needsHuman and only the two script lines", async () => {
      await withDiagnosis({ repo: "owner/dba-master", log: SH_TSC_LOG, files: { "package.json": scriptsOnly } }, async ({ result, generate, registry }) => {
        const diagnosis = result.diagnoses[0];

        expect(generate).not.toHaveBeenCalled();
        expect(registry).not.toHaveBeenCalled();
        expect(diagnosis).toMatchObject({ component: "typescript", kind: "removed-tool", needsHuman: true });
        expect(diagnosis.component).not.toMatch(/node/i);
        expect(diagnosis.fixSurface).toEqual([
          { path: "package.json", line: lineOf(scriptsOnly, '"build"'), declared: '"build": "tsc",', kind: "npm-script" },
          { path: "package.json", line: lineOf(scriptsOnly, '"typecheck"'), declared: '"typecheck": "tsc --noEmit"', kind: "npm-script" }
        ]);
        expect(diagnosis.candidateVersion).toBeUndefined();
        expect(diagnosis.reason).toBe(
          "An npm script calls `tsc`, which the ubuntu-26.04 image no longer installs globally, and package.json does not declare `typescript`, so a human must add it."
        );
      });
    });

    it("an npm script that calls tsc, with typescript in devDependencies, gives needsHuman, the script lines, no dependency item and the install-step reason", async () => {
      await withDiagnosis({ repo: "owner/dba-master", log: SH_TSC_LOG, files: { "package.json": withTypescript } }, async ({ result, generate, registry }) => {
        const diagnosis = result.diagnoses[0];

        expect(generate).not.toHaveBeenCalled();
        expect(registry).not.toHaveBeenCalled();
        expect(diagnosis).toMatchObject({ component: "typescript", kind: "removed-tool", needsHuman: true });
        expect(diagnosis.fixSurface.map((item) => item.kind)).toEqual(["npm-script", "npm-script"]);
        expect(diagnosis.fixSurface.some((item) => item.kind === "dependency")).toBe(false);
        expect(diagnosis.candidatePackage).toBeUndefined();
        expect(diagnosis.candidateVersion).toBeUndefined();
        expect(diagnosis.reason).toBe(
          "package.json declares `typescript`, but it was not installed when the script ran, so a human must look at the install step."
        );
      });
    });

    it("the reason names the canary's target image, with control characters replaced", async () => {
      await withDiagnosis(
        { repo: "owner/dba-master", log: SH_TSC_LOG, files: { "package.json": scriptsOnly }, to: "ubuntu-27.04\u001b[2J" },
        async ({ result }) => {
          expect(result.diagnoses[0].reason).toContain("which the ubuntu-27.04?[2J image no longer installs globally");
          expect(result.diagnoses[0].reason).not.toContain("ubuntu-26.04");
        }
      );
    });

    const KIWI_LOG = ["/home/runner/work/_temp/a.sh: line 1: tsc: command not found", EXIT_127];
    const KIWI_STEPS_HEAD = "name: CI\non: push\njobs:\n  build:\n    runs-on: ubuntu-26.04\n    steps:\n      - uses: actions/checkout@v4\n";

    /** Gives the diagnosis file to the real migrator workflow, with a Tirion runner that fails the test when called. */
    async function migrate(run: WorkflowRun) {
      const fail = async () => {
        throw new Error("the Tirion runner must not be called");
      };
      const sandboxRunner: SandboxRunner = { runAttempt: vi.fn(fail), cleanOrphans: vi.fn(fail) };
      const outcome = await runMigratorWorkflow({
        diagnosisPath: run.result.outFile!,
        gh: new FakeGitHubClient({}, BASE_SHA),
        store: new CheckpointStore({ stateDir: path.join(run.testDir, "migrator-state") }),
        runsDir: path.join(run.testDir, "migrator-runs"),
        sandboxRunner
      });
      return { outcome, sandboxRunner };
    }

    it("a step `run: tsc` that bash cannot find gives one run-step item, and the migrator refuses it without calling the Tirion runner", async () => {
      const workflow = `${KIWI_STEPS_HEAD}      - run: tsc\n`;
      await withDiagnosis(
        { repo: "owner/kiwi-js", log: KIWI_LOG, files: { ".github/workflows/ci.yml": workflow } },
        async (run) => {
          const diagnosis = run.result.diagnoses[0];

          expect(run.generate).not.toHaveBeenCalled();
          expect(diagnosis).toMatchObject({ component: "typescript", kind: "removed-tool" });
          expect(diagnosis.fixSurface).toEqual([
            { path: ".github/workflows/ci.yml", line: lineOf(workflow, "run: tsc"), declared: "- run: tsc", kind: "run-step" }
          ]);

          const { outcome, sandboxRunner } = await migrate(run);
          expect(outcome.status).toBe("succeeded");
          expect(outcome.result?.outcome).toBe("needs-human");
          expect(outcome.result?.reason).toContain("Only a workflow change could fix this");
          expect(sandboxRunner.runAttempt).not.toHaveBeenCalled();
          expect(sandboxRunner.cleanOrphans).not.toHaveBeenCalled();
        }
      );
    });

    it("a `tsc` line inside a `run: |` block gives that line as the run-step item, and no other line of the block", async () => {
      const workflow = `${KIWI_STEPS_HEAD}      - name: Build\n        run: |\n          npm ci\n          tsc\n`;
      await withDiagnosis(
        { repo: "owner/kiwi-js", log: KIWI_LOG, files: { ".github/workflows/ci.yml": workflow } },
        async ({ result }) => {
          expect(result.diagnoses[0].fixSurface).toEqual([
            { path: ".github/workflows/ci.yml", line: lineOf(workflow, "          tsc"), declared: "tsc", kind: "run-step" }
          ]);
        }
      );
    });

    describe("with the version of the old image", () => {
      const REPO = "owner/dba-master";
      const OLD_JOB = { conclusion: "success", url: `https://github.com/${REPO}/actions/runs/41/job/77` };
      const IMAGE_LOG = [
        "2026-12-22T06:41:27.8011287Z ##[group]Runner Image Provisioner",
        "2026-12-22T06:41:27.8011287Z Hosted Compute Agent",
        "2026-12-22T06:41:27.8011287Z Version: 20261111.635",
        "2026-12-22T06:41:27.8011287Z ##[group]Runner Image",
        "2026-12-22T06:41:27.8011287Z Image: ubuntu-24.04",
        "2026-12-22T06:41:27.8011287Z Version: 20261129.29.1",
        "2026-12-22T06:41:27.8011287Z Included Software: https://example.com"
      ].join("\n");
      const REGISTRY = {
        versions: { "6.0.3": {}, "7.0.2": {}, "7.1.2": {} },
        time: { "6.0.3": "2026-04-16T10:00:00.000Z", "7.0.2": "2026-07-08T10:00:00.000Z", "7.1.2": "2026-12-17T10:00:00.000Z" }
      };
      const answer = (body: unknown, status = 200) => async () => new Response(JSON.stringify(body), { status });
      const TODAY_REASON =
        "An npm script calls `tsc`, which the ubuntu-26.04 image no longer installs globally, and package.json does not declare `typescript`, so a human must add it.";
      const files = { "package.json": scriptsOnly, "package-lock.json": "{}" };

      it("dba-master gets 7.0.2, the two script lines and no needsHuman", async () => {
        await withDiagnosis(
          { repo: REPO, log: SH_TSC_LOG, files, control: OLD_JOB, jobLogs: { 77: IMAGE_LOG }, registry: answer(REGISTRY) },
          async ({ result, generate, registry }) => {
            const diagnosis = result.diagnoses[0];

            expect(generate).not.toHaveBeenCalled();
            expect(registry).toHaveBeenCalledTimes(1);
            expect(registry.mock.calls[0][0]).toBe("https://registry.npmjs.org/typescript");
            expect(diagnosis).toMatchObject({ component: "typescript", kind: "removed-tool", candidatePackage: "typescript", candidateVersion: "7.0.2" });
            expect(diagnosis.needsHuman).toBeUndefined();
            expect(diagnosis.fixSurface.map((item) => item.kind)).toEqual(["npm-script", "npm-script"]);
            expect(diagnosis.reason).toBe(
              "An npm script calls `tsc`, which the ubuntu-26.04 image no longer installs globally, and package.json does not declare `typescript`; `7.0.2` was the newest release when image 20261129.29.1 was built."
            );
          }
        );
      });

      it.each([
        ["there is no job on the old image", { control: undefined, jobLogs: { 77: IMAGE_LOG }, registry: answer(REGISTRY) }],
        ["the old job did not pass", { control: { ...OLD_JOB, conclusion: "failure" }, jobLogs: { 77: IMAGE_LOG }, registry: answer(REGISTRY) }],
        ["the old job's URL has no job id", { control: { ...OLD_JOB, url: "https://example.com" }, jobLogs: { 77: IMAGE_LOG }, registry: answer(REGISTRY) }],
        ["the old log has no image line", { control: OLD_JOB, jobLogs: { 77: "nothing here" }, registry: answer(REGISTRY) }],
        ["the old log names another image", { control: OLD_JOB, jobLogs: { 77: IMAGE_LOG.replace("ubuntu-24.04", "ubuntu-22.04") }, registry: answer(REGISTRY) }],
        ["the registry answers an error", { control: OLD_JOB, jobLogs: { 77: IMAGE_LOG }, registry: answer({}, 503) }],
        ["the registry answers no document", { control: OLD_JOB, jobLogs: { 77: IMAGE_LOG }, registry: answer("x") }],
        ["the registry fails", { control: OLD_JOB, jobLogs: { 77: IMAGE_LOG } }]
      ])("keeps needsHuman, with today's reason first, when %s", async (_name, extra) => {
        await withDiagnosis({ repo: REPO, log: SH_TSC_LOG, files, ...extra }, async ({ result }) => {
          const diagnosis = result.diagnoses[0];

          expect(diagnosis).toMatchObject({ component: "typescript", needsHuman: true });
          expect(diagnosis.candidateVersion).toBeUndefined();
          expect(diagnosis.candidatePackage).toBeUndefined();
          expect(diagnosis.reason).toContain(TODAY_REASON);
          expect(diagnosis.reason).toContain("No version");
          expect(diagnosis.fixSurface.map((item) => item.kind)).toEqual(["npm-script", "npm-script"]);
        });
      });

      it("without a package-lock.json keeps today's result and never asks the registry", async () => {
        await withDiagnosis(
          { repo: REPO, log: SH_TSC_LOG, files: { "package.json": scriptsOnly }, control: OLD_JOB, jobLogs: { 77: IMAGE_LOG }, registry: answer(REGISTRY) },
          async ({ result, registry }) => {
            expect(registry).not.toHaveBeenCalled();
            expect(result.diagnoses[0]).toMatchObject({ needsHuman: true, reason: TODAY_REASON });
            expect(result.diagnoses[0].candidateVersion).toBeUndefined();
          }
        );
      });

      it("gulp keeps needsHuman and never asks the registry", async () => {
        const gulpPackage = JSON.stringify({ name: "g", scripts: { build: "gulp" } }, null, 2);
        await withDiagnosis(
          { repo: REPO, log: ["sh: 1: gulp: not found", EXIT_127], files: { "package.json": gulpPackage, "package-lock.json": "{}" }, control: OLD_JOB, jobLogs: { 77: IMAGE_LOG }, registry: answer(REGISTRY) },
          async ({ result, registry }) => {
            expect(registry).not.toHaveBeenCalled();
            expect(result.diagnoses[0]).toMatchObject({ needsHuman: true });
            expect(result.diagnoses[0].candidateVersion).toBeUndefined();
          }
        );
      });

      it("kiwi-js, with a step `run: tsc`, keeps only the run-step item and never asks the registry", async () => {
        const workflow = `${KIWI_STEPS_HEAD}      - run: tsc\n`;
        await withDiagnosis(
          {
            repo: "owner/kiwi-js",
            log: KIWI_LOG,
            files: { ".github/workflows/ci.yml": workflow, "package-lock.json": "{}" },
            control: { conclusion: "success", url: "https://github.com/owner/kiwi-js/actions/runs/41/job/77" },
            jobLogs: { 77: IMAGE_LOG },
            registry: answer(REGISTRY)
          },
          async ({ result, registry }) => {
            expect(registry).not.toHaveBeenCalled();
            expect(result.diagnoses[0].fixSurface.map((item) => item.kind)).toEqual(["run-step"]);
            expect(result.diagnoses[0].candidateVersion).toBeUndefined();
          }
        );
      });
    });

    it("a subprocess-exited-with-error failure with exit code 1 and the Node.js 20 warning, without a model key, gives unknown and an empty fix surface, not node", async () => {
      const fetchStub = vi.fn();
      vi.stubGlobal("fetch", fetchStub);
      vi.stubEnv(MODEL_KEY_ENV, "");
      try {
        await withDiagnosis(
          {
            repo: "owner/EX-Installer",
            log: ["error: subprocess-exited-with-error", EXIT_1, NODE_20_WARNING],
            files: {},
            withProvider: false
          },
          async ({ result }) => {
            const diagnosis = result.diagnoses[0];

            expect(diagnosis).toMatchObject({ component: "unknown", kind: "unknown", fixSurface: [] });
            expect(diagnosis.component).not.toMatch(/node/i);
            expect(fetchStub).not.toHaveBeenCalled();
          }
        );
      } finally {
        vi.unstubAllGlobals();
        vi.unstubAllEnvs();
      }
    });

    it("the Playwright log of the axe job still gives playwright, os-support and confidence 0.95", async () => {
      const log = fs.readFileSync("test/fixtures/canary-CI-checks-axe.log", "utf8").split("\n");
      await withDiagnosis({ repo: "owner/playwright-repo", log, files: {} }, async ({ result, generate }) => {
        expect(generate).not.toHaveBeenCalled();
        expect(result.diagnoses[0]).toMatchObject({
          component: "playwright",
          kind: "os-support",
          confidence: 0.95,
          signatureId: "playwright-unsupported-os"
        });
      });
    });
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

  it.each([
    ["package.json in normalizeComponent", "package.json", "normalize"],
    ["package.json", "package.json", "surface"],
    ["package-lock.json", "package-lock.json", "surface"],
    ["the workflow files", "workflows", "surface"]
  ])("throws a GitHub error that is not a 404 from reading %s", async (_name, failing, caller) => {
    const gh = new FakeGitHubClient({ "package.json": "{}", "package-lock.json": "{}" }, "a".repeat(40));
    const readFile = gh.readFile.bind(gh);
    gh.readFile = async (repo, ref, filePath) => {
      if (filePath === failing) throw new Error("HTTP 502: Bad Gateway");
      return readFile(repo, ref, filePath);
    };
    if (failing === "workflows") {
      gh.listWorkflowFiles = async () => {
        throw new Error("HTTP 502: Bad Gateway");
      };
    }

    // An OS name makes normalizeComponent skip findFixSurface and reach its own read.
    const call =
      caller === "normalize"
        ? normalizeComponent("ubuntu", [], "owner/repo", "main", gh)
        : findFixSurface("owner/repo", "main", "ruby", gh);

    await expect(call).rejects.toThrow("HTTP 502");
  });

  it("gives an empty fix surface when the files and the workflow folder are a 404", async () => {
    const gh = new FakeGitHubClient({}, "a".repeat(40));
    gh.listWorkflowFiles = async () => {
      throw new Error("HTTP 404: https://api.github.com/repos/owner/repo/contents/.github/workflows");
    };

    const result = await findFixSurface("owner/repo", "main", "ruby", gh);

    expect(result.fixSurface).toEqual([]);
    await expect(normalizeComponent("ubuntu", [], "owner/repo", "main", gh)).resolves.toBe("ubuntu");
  });

  it.each(["auto", "llm"] as const)("does not use an old log when the job's own log is missing (%s)", async (method) => {
    const testDir = fs.mkdtempSync(path.join(os.tmpdir(), "brownout-nolog-"));
    const originalCwd = process.cwd();
    const generate = vi.fn();
    vi.stubEnv("BROWNOUT_TARGETS", "KaustubhUp025/keep-a-changelog");

    try {
      // The working directory is the temp folder, so this is the only state the workflow could search.
      process.chdir(testDir);
      fs.mkdirSync(path.join(".brownout-state", "old-run"), { recursive: true });
      fs.writeFileSync(
        path.join(".brownout-state", "old-run", "canary-CI-checks-axe.log"),
        "ERROR: Playwright does not support chromium on ubuntu26.04-x64"
      );
      fs.writeFileSync("manifest.json", JSON.stringify(sampleManifest));
      fs.writeFileSync(
        "canary.json",
        JSON.stringify({
          repo: "KaustubhUp025/keep-a-changelog",
          baseSha: "a".repeat(40),
          sha7: "aaaaaaa",
          jobs: [{ workflowName: "CI checks", name: "axe", verdict: "environment-regression", canary: null }]
        })
      );

      const result = await runDiagnoserWorkflow({
        canaryPath: "canary.json",
        manifestPath: "manifest.json",
        method,
        gh: new FakeGitHubClient({}, "a".repeat(40)),
        store: new CheckpointStore({ stateDir: path.join(testDir, "state") }),
        provider: { generate },
        runsDir: path.join(testDir, "runs")
      });

      expect(result.status).toBe("succeeded");
      expect(generate).not.toHaveBeenCalled();
      expect(result.diagnoses).toHaveLength(1);
      expect(result.diagnoses[0]).toMatchObject({
        component: "unknown",
        kind: "unknown",
        confidence: 0,
        evidence: [],
        needsBisect: true,
        needsHuman: true
      });
      expect(result.diagnoses[0].signatureId).toBeUndefined();

      const records = new Ledger({ runId: result.runKey, runsDir: path.join(testDir, "runs") }).read();
      expect(records.filter((r) => r.step === "log.missing").map((r) => r.data)).toEqual([
        { workflow: "CI checks", job: "axe" }
      ]);
    } finally {
      process.chdir(originalCwd);
      vi.unstubAllEnvs();
      fs.rmSync(testDir, { recursive: true, force: true });
    }
  });

  describe("a saved canary without a log excerpt", () => {
    const REPO = "KaustubhUp025/keep-a-changelog";
    const JOB_URL = `https://github.com/${REPO}/actions/runs/11/job/22`;
    const LOG = "##[group]Run Install\nERROR: Playwright does not support chromium on ubuntu26.04-x64";

    async function diagnose(url: string, gh: FakeGitHubClient, logExcerptPath?: string) {
      const testDir = fs.mkdtempSync(path.join(os.tmpdir(), "brownout-recover-"));
      vi.stubEnv("BROWNOUT_TARGETS", REPO);
      try {
        const canary = { url, failedStep: "Install", logExcerptPath };
        const job = { workflowName: "CI checks", name: "axe", verdict: "environment-regression", canary };
        const canaryPath = path.join(testDir, "canary.json");
        const manifestPath = path.join(testDir, "manifest.json");
        fs.writeFileSync(canaryPath, JSON.stringify({ repo: REPO, baseSha: "a".repeat(40), sha7: "aaaaaaa", jobs: [job] }));
        fs.writeFileSync(manifestPath, JSON.stringify(sampleManifest));
        const runsDir = path.join(testDir, "runs");
        const store = new CheckpointStore({ stateDir: path.join(testDir, "state") });
        const result = await runDiagnoserWorkflow({ canaryPath, manifestPath, gh, store, runsDir });
        const records = new Ledger({ runId: result.runKey, runsDir }).read();
        return { result, logRecords: records.filter((r) => r.step.startsWith("log.")) };
      } finally {
        vi.unstubAllEnvs();
        fs.rmSync(testDir, { recursive: true, force: true });
      }
    }

    function github(logs: Array<[number, string]> = []) {
      const gh = new FakeGitHubClient({}, "a".repeat(40));
      gh.logs = new Map(logs);
      return { gh, getJobLog: vi.spyOn(gh, "getJobLog") };
    }

    it.each([
      ["no excerpt path", undefined],
      ["an excerpt file that is gone", path.join(os.tmpdir(), "brownout-gone", "axe.log")]
    ])("reads the log of the same job when there is %s", async (_name, logExcerptPath) => {
      const { gh, getJobLog } = github([[22, LOG], [11, "conda: command not found"]]);

      const { result, logRecords } = await diagnose(JOB_URL, gh, logExcerptPath);

      expect(getJobLog.mock.calls).toEqual([[REPO, 22]]);
      expect(result.diagnoses[0]).toMatchObject({ component: "playwright", signatureId: "playwright-unsupported-os" });
      expect(result.diagnoses[0].needsHuman).toBeUndefined();
      expect(logRecords.map((r) => [r.step, r.data])).toEqual([
        ["log.recovered", { workflow: "CI checks", job: "axe", jobId: 22 }]
      ]);
    });

    it.each([
      "https://github.com/other/repo/actions/runs/11/job/22",
      `http://github.com/${REPO}/actions/runs/11/job/22`,
      `https://github.com.evil.example/${REPO}/actions/runs/11/job/22`,
      `https://github.com/${REPO}/actions/runs/11`,
      `${JOB_URL}/`,
      `${JOB_URL}?pr=1`,
      `${JOB_URL}\n`
    ])("reads no log for the URL %j", async (url) => {
      const { gh, getJobLog } = github([[22, LOG]]);

      const { result, logRecords } = await diagnose(url, gh);

      expect(getJobLog).not.toHaveBeenCalled();
      expect(result.diagnoses[0]).toMatchObject({ component: "unknown", needsHuman: true });
      expect(logRecords.map((r) => r.step)).toEqual(["log.missing"]);
    });

    it("stays log.missing when GitHub has no log for the job (404)", async () => {
      const { gh, getJobLog } = github();

      const { result, logRecords } = await diagnose(JOB_URL, gh);

      expect(getJobLog).toHaveBeenCalledTimes(1);
      expect(result.diagnoses[0]).toMatchObject({ component: "unknown", needsHuman: true });
      expect(logRecords.map((r) => r.step)).toEqual(["log.missing"]);
    });

    it("fails on another error instead of calling the log missing", async () => {
      const { gh, getJobLog } = github();
      getJobLog.mockRejectedValue(new Error("HTTP 502: Bad Gateway"));

      const { result, logRecords } = await diagnose(JOB_URL, gh);

      expect(result.status).toBe("failed");
      expect(result.diagnoses).toEqual([]);
      expect(logRecords).toEqual([]);
    });
  });

  it("keeps the summary's line breaks and lets no value add one", async () => {
    const testDir = fs.mkdtempSync(path.join(os.tmpdir(), "brownout-summary-"));
    const originalCwd = process.cwd();
    vi.stubEnv("BROWNOUT_TARGETS", "KaustubhUp025/keep-a-changelog");

    try {
      process.chdir(testDir);
      fs.writeFileSync("manifest.json", JSON.stringify(sampleManifest));
      fs.writeFileSync(
        "canary.json",
        JSON.stringify({
          repo: "KaustubhUp025/keep-a-changelog",
          baseSha: "a".repeat(40),
          sha7: "aaaaaaa",
          jobs: [
            { workflowName: "CI\n- **Injected**: yes", name: "axe\r\nsecond", verdict: "environment-regression", canary: null }
          ]
        })
      );

      const result = await runDiagnoserWorkflow({
        canaryPath: "canary.json",
        manifestPath: "manifest.json",
        method: "auto",
        gh: new FakeGitHubClient({}, "a".repeat(40)),
        store: new CheckpointStore({ stateDir: path.join(testDir, "state") }),
        runsDir: path.join(testDir, "runs")
      });

      const lines = result.diagnoses[0].markdownSummary!.split("\n");
      expect(lines[0]).toBe("### Diagnosis: CI?- **Injected**: yes / axe??second");
      expect(lines[1]).toBe("- **Verdict**: Environment Regression (ubuntu-24.04 -> ubuntu-26.04)");
      expect(lines.at(-1)).toBe("- **Needs a human**: no log excerpt for this job");
      expect(lines.some((line) => line.startsWith("- **Injected**"))).toBe(false);
    } finally {
      process.chdir(originalCwd);
      vi.unstubAllEnvs();
      fs.rmSync(testDir, { recursive: true, force: true });
    }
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

    await waitForChild(
      child,
      () => readEffects(testDir).some((e) => e.op === "match_manifest_started"),
      "match_manifest_started",
      () => childLogs
    );

    child.kill("SIGKILL");
    await new Promise((r) => setTimeout(r, 200));

    const store = new CheckpointStore({ stateDir });
    const runKey = "diagnoser-crash-run-1";
    const saved = store.load(runKey);

    expect(saved).not.toBeNull();
    expect(saved?.checkpoint?.completedNodeIds).toContain("load_canary_result");
    expect(saved?.checkpoint?.completedNodeIds).toContain("match_signatures");
    const ran = () => ["load_canary_result", "match_signatures"].map((op) => readEffects(testDir).filter((e) => e.op === op).length);
    expect(ran()).toEqual([1, 1]);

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
      runsDir: path.join(testDir, "runs"),
      onToolStart: (op) => fs.appendFileSync(path.join(testDir, "effects.jsonl"), `${JSON.stringify({ op, ts: Date.now() })}\n`, "utf8")
    });

    expect(ran()).toEqual([1, 1]);
    expect(resumeResult.status).toBe("succeeded");
    expect(resumeResult.diagnoses.length).toBeGreaterThan(0);

    const diag = resumeResult.diagnoses[0];
    expect(diag.job).toBe("axe");
    expect(diag.component).toBe("playwright");

    fs.rmSync(testDir, { recursive: true, force: true });
  }, CHILD_TEST_TIMEOUT_MS);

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

    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ version: "1.66.1" })));
    const result = await runDiagnoserWorkflow({
      canaryPath,
      manifestPath,
      method: "llm",
      gh,
      store,
      provider: mockModel,
      runsDir: path.join(testDir, "runs")
    });
    vi.unstubAllGlobals();

    expect(result.diagnoses.length).toBe(1);
    expect(result.diagnoses[0].component).toBe("playwright");
    const saved = JSON.parse(fs.readFileSync(result.outFile!, "utf8")).diagnoses[0];
    expect(saved.candidatePackage).toBe("@playwright/test");
    expect(saved.markdownSummary).toContain("**Candidate Version**: `1.66.1` of `@playwright/test`");
    expect(result.diagnoses[0].fixSurface.length).toBeGreaterThan(0);
    expect(result.outFile).toContain(".llm.json");
    const written = JSON.parse(fs.readFileSync(result.outFile!, "utf8")).canaryResultPath;
    expect(written).not.toContain("\\");
    expect(path.isAbsolute(written)).toBe(false);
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
