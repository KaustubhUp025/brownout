// What a new user sees when something is missing: honest failures, the base branch, doctor, refusals and usage.
// Fake GitHub client, no network, no real wait.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { main, usageLines } from "../src/cli.js";
import { resolveBaseRef, assertRepoAllowed } from "../src/config.js";
import { runCanaryWorkflow } from "../src/crew/canaryWorkflow.js";
import { runReadySetup } from "../src/crew/readySetup.js";
import { runScoutWorkflow } from "../src/crew/scoutWorkflow.js";
import { runDoctor, renderDoctor } from "../src/doctor.js";
import { GhCliClient, GhExec } from "../src/github/gh.js";
import { checkSignedIn } from "../src/github/signIn.js";
import { runNightCommand } from "../src/night/commands.js";
import { readLedgerFile } from "../src/night/journal.js";
import { runNight } from "../src/night/run.js";
import { workflowStages } from "../src/night/stages.js";
import type { StageContext } from "../src/night/types.js";
import { CheckpointStore } from "../src/store/checkpointStore.js";
import { FakeGitHubClient } from "./fakes/FakeGitHubClient.js";
import { FakeClock, MINUTE, START, newWorld, nightOptions, scriptedStages } from "./fakes/nightScenario.js";

const BASE = "a".repeat(40);
const REPO_A = "o/alpha";
const REPO_B = "o/beta";
const MANIFEST = "data/image-shifts/ubuntu-24.04_to_ubuntu-26.04.json";

let dir: string;
let before: string;

function writeConfig(targets: unknown, raw?: string): void {
  fs.writeFileSync(path.join(dir, "brownout.config.json"), raw ?? JSON.stringify({ targets }), "utf8");
}

beforeEach(() => {
  before = process.cwd();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "brownout-first-"));
  process.chdir(dir);
  // These tests write their own list in the temporary folder (afterEach restores the variable).
  vi.stubEnv("BROWNOUT_CONFIG", "brownout.config.json");
  fs.mkdirSync(path.join(dir, "data", "image-shifts"), { recursive: true });
  fs.writeFileSync(path.join(dir, MANIFEST), JSON.stringify({ from: "ubuntu-24.04", to: "ubuntu-26.04", sourceUrl: "x", changes: [] }), "utf8");
  writeConfig([
    { repo: REPO_A, baseRef: "develop" },
    { repo: REPO_B, baseRef: "main" }
  ]);
});

afterEach(() => {
  process.chdir(before);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

class Exit extends Error {
  constructor(public code: number) {
    super(`exit ${code}`);
  }
}

/** Runs the CLI with a fake client; returns what it printed and its exit code. */
async function cli(args: string[], gh: FakeGitHubClient = new FakeGitHubClient(BASE, {})) {
  const out: string[] = [];
  const err: string[] = [];
  vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => void out.push(a.join(" ")));
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void err.push(a.join(" ")));
  vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
    throw new Exit(code ?? 0);
  }) as never);
  const saved = process.exitCode;
  process.exitCode = undefined;
  let code = 0;
  try {
    await main(args, { gh });
    code = Number(process.exitCode ?? 0);
  } catch (e: unknown) {
    if (!(e instanceof Exit)) throw e;
    code = e.code;
  } finally {
    process.exitCode = saved;
  }
  return { out: out.join("\n"), err: err.join("\n"), code, gh };
}

const scoutFiles = () => {
  const runs = path.join(dir, "runs");
  if (!fs.existsSync(runs)) return [];
  return fs.readdirSync(runs, { recursive: true }).map(String).filter((f) => path.basename(f).startsWith("scout-"));
};

describe("1. scout reports a failure as a failure", () => {
  it("throws the reason, prints Scout failed, writes no file and exits 1", async () => {
    const gh = new FakeGitHubClient(BASE, {});
    gh.listWorkflowFiles = async () => {
      throw new Error("HTTP 404: no such repository");
    };
    const store = new CheckpointStore({ stateDir: path.join(dir, "state") });
    await expect(runScoutWorkflow({ repo: REPO_B, ref: "main", manifestPath: MANIFEST, gh, store, runsDir: "runs" })).rejects.toThrow(/HTTP 404/);

    const result = await cli(["scout", "--repo", REPO_B], gh);
    expect(result.code).toBe(1);
    expect(result.err).toContain("Scout failed:");
    expect(result.err).toContain("HTTP 404");
    expect(scoutFiles()).toEqual([]);
  });

  describe("a 404 from GitHub", () => {
    const notFound = (what: string) => new Error(`HTTP 404: https://api.github.com/${what}`);
    const noWorkflows = () => {
      const gh = new FakeGitHubClient(BASE, {});
      gh.listWorkflowFiles = async () => {
        throw notFound("repos/o/beta/contents/.github/workflows?ref=main");
      };
      return gh;
    };

    it("says the repository was not found, or cannot be read", async () => {
      const gh = noWorkflows();
      gh.apiResponses.set(`repos/${REPO_B}`, notFound(`repos/${REPO_B}`));
      const result = await cli(["scout", "--repo", REPO_B], gh);
      expect(result.code).toBe(1);
      expect(result.err).toContain(`Scout failed: ${REPO_B} was not found, or your gh account cannot read it.`);
      expect(result.err).not.toContain("HTTP 404");
    });

    it("says the branch or commit is missing when the repository can be read", async () => {
      const gh = noWorkflows();
      gh.apiResponses.set(`repos/${REPO_B}/commits/main`, notFound(`repos/${REPO_B}/commits/main`));
      const result = await cli(["scout", "--repo", REPO_B], gh);
      expect(result.code).toBe(1);
      expect(result.err).toContain(`${REPO_B} has no branch or commit 'main'.`);
    });

    it("says there are no workflows on an existing branch", async () => {
      const result = await cli(["scout", "--repo", REPO_B], noWorkflows());
      expect(result.code).toBe(1);
      expect(result.err).toContain(`${REPO_B} has no GitHub Actions workflows on 'main'.`);
    });

    it("keeps the text of any other error, without extra reads", async () => {
      const gh = new FakeGitHubClient(BASE, {});
      gh.listWorkflowFiles = async () => {
        throw new Error("HTTP 500: boom");
      };
      const result = await cli(["scout", "--repo", REPO_B], gh);
      expect(result.err).toContain("HTTP 500: boom");
      expect(gh.apiCalls).toEqual([]);
    });

    it("finds the 404 inside the text of a failed scout workflow step, for a missing branch", async () => {
      const gh = new FakeGitHubClient(BASE, {});
      gh.listWorkflowFiles = async () => {
        throw notFound("repos/o/beta/contents/.github/workflows?ref=nope");
      };
      gh.apiResponses.set(`repos/${REPO_B}/commits/nope`, notFound(`repos/${REPO_B}/commits/nope`));
      const result = await cli(["scout", "--repo", REPO_B, "--ref", "nope"], gh);
      expect(result.code).toBe(1);
      expect(result.err).not.toContain("HTTP 404");
      expect(result.err).toContain(`Scout failed: ${REPO_B} has no branch or commit 'nope'.`);
    });

    it("finds the 404 inside the text of a failed scout workflow step, for a repository without workflows", async () => {
      const result = await cli(["scout", "--repo", REPO_B, "--ref", "main"], noWorkflows());
      expect(result.code).toBe(1);
      expect(result.err).toContain(`Scout failed: ${REPO_B} has no GitHub Actions workflows on 'main'.`);
    });

    it.each(["gh.exe", "gh"])("treats %s 'No commit found for SHA' with HTTP 422 as a missing branch or commit", async (program) => {
      const gh = new FakeGitHubClient(BASE, {});
      gh.resolveRef = async () => {
        throw new Error(`Command failed: ${program} api https://api.github.com/repos/${REPO_A}/commits/nope -i\ngh: No commit found for SHA: nope (HTTP 422)\n`);
      };
      gh.apiResponses.set(`repos/${REPO_A}/commits/nope`, notFound(`repos/${REPO_A}/commits/nope`));
      const result = await cli(["canary", "--repo", REPO_A, "--to", "ubuntu-26.04", "--ref", "nope"], gh);
      expect(result.code).toBe(1);
      expect(result.err).toContain(`Canary failed: ${REPO_A} has no branch or commit 'nope'.`);
    });

    it("is the same for canary", async () => {
      const gh = new FakeGitHubClient(BASE, {});
      gh.resolveRef = async () => {
        throw notFound(`repos/${REPO_A}/commits/develop`);
      };
      gh.apiResponses.set(`repos/${REPO_A}/commits/develop`, notFound(`repos/${REPO_A}/commits/develop`));
      const result = await cli(["canary", "--repo", REPO_A, "--to", "ubuntu-26.04"], gh);
      expect(result.code).toBe(1);
      expect(result.err).toContain(`Canary failed: ${REPO_A} has no branch or commit 'develop'.`);
    });
  });

  it("keeps 'No jobs found.' and exit 0 for a repository with no jobs", async () => {
    const result = await cli(["scout", "--repo", REPO_B]);
    expect(result.code).toBe(0);
    expect(result.out).toContain("No jobs found.");
    expect(scoutFiles()).toHaveLength(1);
  });

  it("records a night's scout stage as a failed stage", async () => {
    const gh = new FakeGitHubClient(BASE, {});
    gh.listWorkflowFiles = async () => {
      throw new Error("HTTP 404: gone");
    };
    const store = new CheckpointStore({ stateDir: path.join(dir, "state") });
    const stages = scriptedStages(newWorld(), dir);
    stages.run.scout = workflowStages({ gh, store }).run.scout;
    const result = await runNight(nightOptions(dir, newWorld(), { stages, hours: 0.4, store }));
    const failed = readLedgerFile(result.ledgerFile).records.filter((r) => r.event === "stage.failed");
    expect(failed.length).toBeGreaterThan(0);
    expect(failed[0].data).toMatchObject({ stage: "scout" });
    expect(String(failed[0].data.reason)).toContain("HTTP 404");
    void ({} as StageContext);
  });
});

describe("2. the base branch", () => {
  it("takes --ref, then the configured baseRef, then the default branch", async () => {
    const asked: string[] = [];
    const def = async () => {
      asked.push("default");
      return "trunk";
    };
    expect(await resolveBaseRef(REPO_A, "feature", def)).toBe("feature");
    expect(await resolveBaseRef(REPO_A, undefined, def)).toBe("develop");
    expect(asked).toEqual([]);
    expect(await resolveBaseRef("o/other", undefined, def)).toBe("trunk");
  });

  it("scout reads the configured branch, or the default branch of an unlisted repository", async () => {
    vi.stubEnv("BROWNOUT_TARGETS", "o/other");
    const gh = new FakeGitHubClient(BASE, {});
    gh.getDefaultBranch = async () => "trunk";
    const seen: string[] = [];
    gh.listWorkflowFiles = async (_repo, ref) => {
      seen.push(String(ref));
      return [];
    };
    const store = new CheckpointStore({ stateDir: path.join(dir, "state") });
    for (const repo of [REPO_A, "o/other"]) await runScoutWorkflow({ repo, manifestPath: MANIFEST, gh, store, runsDir: "runs", runId: `s-${repo.replace("/", "-")}` });
    expect(seen).toEqual(["develop", "trunk"]);
  });

  it("canary resolves the configured branch, and ready-setup branches from it", async () => {
    const gh = new FakeGitHubClient(BASE, {});
    const asked: string[] = [];
    gh.resolveRef = async (_repo, ref) => {
      asked.push(ref);
      throw new Error("stop");
    };
    const store = new CheckpointStore({ stateDir: path.join(dir, "state") });
    await expect(runCanaryWorkflow({ repo: REPO_A, to: "ubuntu-26.04", gh, store, runsDir: "runs" })).rejects.toThrow("stop");
    expect(asked).toEqual(["develop"]);

    const ready = new FakeGitHubClient(BASE, {});
    ready.refs.set("refs/heads/develop", { ref: "refs/heads/develop", object: { sha: "d".repeat(40), type: "commit" } });
    const result = await runReadySetup({ repo: REPO_A, to: "ubuntu-26.04", gh: ready, runsDir: "runs" });
    expect(result.changes[0]).toContain("at develop");
    expect(ready.refs.get("refs/heads/ready/ubuntu-26.04")?.object.sha).toBe("d".repeat(40));
  });
});

describe("3. the night checks the sign-in", () => {
  const signedOut = () => {
    const gh = new FakeGitHubClient(BASE, {});
    gh.getViewerLogin = async () => {
      throw Object.assign(new Error("Command failed: gh api"), { stderr: "To get started with GitHub CLI, please run:  gh auth login" });
    };
    return gh;
  };

  it("fails with Night failed, exit 1, no ledger and no lock, also with a budget of 0", async () => {
    for (const options of [{} as Record<string, string>, { "max-usd": "0" }]) {
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      const saved = process.exitCode;
      process.exitCode = undefined;
      const store = new CheckpointStore({ stateDir: path.join(dir, "state") });
      await runNightCommand(options, { gh: signedOut(), store, runsDir: path.join(dir, "runs"), preflight: async () => [] });
      expect(process.exitCode).toBe(1);
      expect(errors.mock.calls.join("\n")).toContain("Night failed:");
      expect(errors.mock.calls.join("\n")).toContain("gh auth login");
      process.exitCode = saved;
      errors.mockRestore();
      expect(fs.readdirSync(dir).sort((a, b) => a.localeCompare(b))).toEqual(["brownout.config.json", "data"]);
    }
  });

  it("asks again when a night resumes", async () => {
    const controller = new AbortController();
    const world = newWorld();
    world.during = async () => controller.abort("SIGINT");
    await runNight(nightOptions(dir, world, { signal: controller.signal, maxUsd: 0 }));
    const resume = runNight(nightOptions(dir, newWorld(), { maxUsd: 0, clock: new FakeClock(START + MINUTE), checkSignedIn: async () => { throw new Error("gh is not signed in"); } }));
    await expect(resume).rejects.toThrow("not signed in");
  });

  it("retries a lost connection without waiting, then names the error instead of 'not signed in'", async () => {
    const waits: number[] = [];
    const exec: GhExec = async () => {
      throw Object.assign(new Error("Command failed: gh api"), { stderr: "error connecting to api.github.com", stdout: "" });
    };
    const client = new GhCliClient(undefined, exec, async (ms) => void waits.push(ms));
    const result = await checkSignedIn(client);
    expect(result.state).toBe("unreachable");
    expect(result.message).toContain("error connecting to api.github.com");
    expect(result.message).not.toContain("not signed in");
    expect(waits.reduce((a, b) => a + b, 0)).toBe(5 * 60_000);
  });
});

describe("4. the night says what it does", () => {
  it("prints the start, one line per cycle and one per failed stage", async () => {
    const lines: string[] = [];
    const world = newWorld();
    world.failing.scout = "boom";
    const result = await runNight(nightOptions(dir, world, { hours: 1, say: (line) => void lines.push(line) }));
    const records = readLedgerFile(result.ledgerFile).records;
    const started = records.find((r) => r.event === "night.started")!;
    expect(lines[0]).toContain(String(started.data.id));
    expect(lines[0]).toContain(String(started.data.deadline));
    expect(lines[0]).toContain("targets: 1");
    expect(lines[0]).toContain("$1.00");
    expect(lines[0]).toContain(path.basename(result.ledgerFile));
    expect(lines.filter((l) => l.startsWith("Cycle ")).length).toBe(records.filter((r) => r.event === "cycle.finished").length);
    expect(lines.filter((l) => l.startsWith("Failed: ")).length).toBe(records.filter((r) => r.event === "stage.failed").length);
    expect(lines.some((l) => l.includes("boom"))).toBe(true);
  });
});

describe("5. brownout doctor", () => {
  const KEY = "MARKER_KEY_0123456789_abcdefghijklmnopqrstuvwxyz_0123456789"; // 60 characters
  const SONAR = "MARKER_SONAR_0123456789_abcdefghijklmnopqrstuvwxyz_01234567";
  const HOOK = "https://hooks.slack.com/services/MARKER_HOOK_0123456789abcdefghij";
  const deps = (gh: FakeGitHubClient, env: NodeJS.ProcessEnv = {}) => ({ gh, env, nodeVersion: "22.20.0", engine: ">=22.18", dockerWorks: async () => true, configPath: "brownout.config.json" });

  function remote(push: boolean, branch = "develop") {
    const gh = new FakeGitHubClient(BASE, {});
    for (const repo of [REPO_A, REPO_B]) gh.apiResponses.set(`repos/${repo}`, { default_branch: branch, permissions: { push } });
    for (const name of ["develop", "main"]) gh.refs.set(`refs/heads/${name}`, { ref: `refs/heads/${name}`, object: { sha: BASE, type: "commit" } });
    return gh;
  }

  it("prints no value, part of one or its length, and writes no file", async () => {
    const env = { BROWNOUT_ANTHROPIC_KEY: KEY, SONAR_TOKEN: SONAR, BROWNOUT_WEBHOOK_URL: HOOK };
    const files = fs.readdirSync(dir);
    const report = await runDoctor({}, deps(remote(true), env));
    const text = renderDoctor(report).join("\n");
    for (const value of [KEY, SONAR, HOOK]) {
      expect(text).not.toContain(value);
      expect(text).not.toContain(value.slice(0, 12));
      expect(text).not.toMatch(new RegExp(`\\b${value.length}\\b`));
    }
    expect(text).not.toContain("MARKER");
    expect(report.ok).toBe(true);
    expect(report.lines.every((l) => ["ok", "missing", "optional"].includes(l.status))).toBe(true);
    expect(fs.readdirSync(dir)).toEqual(files);
  });

  it("is ok without keys: scout and canary work, the rest is named", async () => {
    const report = await runDoctor({}, deps(remote(true)));
    expect(report.ok).toBe(true);
    expect(report.works).toEqual(expect.arrayContaining(["scout", "canary"]));
    expect(report.blocked.map((b) => b.command)).toContain("migrate");
    expect(report.works).toContain("night --max-usd 0");
    expect(report.blocked.map((b) => b.command)).toContain("night (with a budget)");
    expect(report.works).not.toContain("night (with a budget)");
    expect(report.lines.find((l) => l.text.includes("BROWNOUT_WEBHOOK_URL"))?.status).toBe("optional");
  });

  it("fails when gh is signed out, there is no write access, the branch is missing or the config is broken", async () => {
    const out = remote(true);
    out.getViewerLogin = async () => {
      throw new Error("gh auth login");
    };
    const signedOut = await runDoctor({}, deps(out));
    expect(signedOut.ok).toBe(false);
    expect(renderDoctor(signedOut).join("\n")).toContain("gh auth login");

    expect((await runDoctor({}, deps(remote(false)))).ok).toBe(false);

    const noBranch = remote(true);
    noBranch.refs.delete("refs/heads/develop");
    const missing = await runDoctor({ repo: REPO_A }, deps(noBranch));
    expect(missing.ok).toBe(false);
    expect(missing.lines.some((l) => l.status === "missing" && l.text.includes("develop"))).toBe(true);

    writeConfig(undefined, "{ not json");
    const broken = await runDoctor({}, deps(remote(true)));
    expect(broken.ok).toBe(false);
    expect(broken.lines[broken.lines.length - 1].text + broken.lines.map((l) => l.text).join()).toContain("not valid JSON");
  });
});

describe("6. clear refusals", () => {
  it("names the JSON line to add, and refuses canary before any GitHub call", async () => {
    expect(() => assertRepoAllowed("o/new", undefined, undefined, "main")).toThrow(/\{ "repo": "o\/new", "baseRef": "main" \}/);
    expect(() => assertRepoAllowed("o/new")).toThrow(/draft pull requests/);

    const gh = new FakeGitHubClient(BASE, {});
    const result = await cli(["canary", "--repo", "o/new", "--to", "ubuntu-26.04"], gh);
    expect(result.code).toBe(1);
    expect(result.err).toContain("brownout.config.json");
    expect(result.err).toContain('"repo": "o/new"');
    expect(gh.apiCalls).toEqual([]);
  });

  it("names the option and the path as given for a missing file", async () => {
    const result = await cli(["diagnose", "--canary", "nope/canary.json"]);
    expect(result.code).toBe(1);
    expect(result.err).toContain("--canary");
    expect(result.err).toContain("nope/canary.json");
    expect(result.err).not.toContain(dir);
  });

  it("says that brownout.config.json is not valid JSON", async () => {
    writeConfig(undefined, "{ not json");
    const result = await cli(["canary", "--repo", REPO_A, "--to", "ubuntu-26.04"]);
    expect(result.code).toBe(1);
    expect(result.err).toContain("not valid JSON");
  });
});

describe("7. help and unknown commands", () => {
  it.each(["--help", "-h", "help"])("%s prints the usage and exits 0", async (word) => {
    const result = await cli([word]);
    expect(result.code).toBe(0);
    for (const name of ["doctor", "evidence", "provenance"]) expect(result.out).toContain(`brownout ${name}`);
    expect(result.out).toContain(usageLines()[0]);
  });

  it("names an unknown command, prints the usage and exits 1", async () => {
    const result = await cli(["frobnicate"]);
    expect(result.code).toBe(1);
    expect(result.err).toContain("frobnicate");
    expect(result.out).toContain("brownout doctor");
  });
});
