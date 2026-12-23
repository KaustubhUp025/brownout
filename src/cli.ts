#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { assertRepoAllowed, resolveBaseRef } from "./config.js";
import { renderDoctor, runDoctor } from "./doctor.js";
import { RUN_LIMIT_SECS } from "./sandbox/agentWatch.js";
import { DEFAULT_MAX_ATTEMPTS } from "./migrator/agentRuns.js";

import { CanaryResult } from "./canary/canary.js";
import { resumeCanaryWorkflow, runCanaryWorkflow } from "./crew/canaryWorkflow.js";
import { Diagnosis, resumeDiagnoserWorkflow, runDiagnoserWorkflow } from "./crew/diagnoserWorkflow.js";
import { VerifierOutcome, resumeVerifierWorkflow, runVerifierWorkflow } from "./crew/verifierWorkflow.js";
import { EXIT_CODES, postReceipt, renderTable, runGuard } from "./guard/run.js";
import { SonarCloudClient } from "./verifier/sonar.js";
import { MigrationResult, resumeMigratorWorkflow, runMigratorWorkflow } from "./crew/migratorWorkflow.js";
import { DockerSandboxRunner } from "./sandbox/runner.js";
import { DockerLockfileRegenerator } from "./boundary/lockfileRules.js";
import { runPin } from "./crew/pinPr.js";
import { runDrill } from "./replay/drill.js";
import { runReadySetup } from "./crew/readySetup.js";
import { runRemediation } from "./crew/remediate.js";
import { resumeScoutWorkflow, runScoutWorkflow, writeScoutResult } from "./crew/scoutWorkflow.js";
import { GhCliClient, GitHubClient, isNotFound } from "./github/gh.js";
import { Ledger } from "./store/ledger.js";
import { ScoredJob } from "./scout/scoreRisk.js";
import { CheckpointStore } from "./store/checkpointStore.js";
import { runNightCommand, runReportCommand } from "./night/commands.js";
import { parseKillPoint, renderResult, runReplay } from "./replay/run.js";
import { runProvenanceCommand } from "./guard/provenance.js";
import { runEvidenceCommand } from "./evidence/command.js";
import { resolveInside } from "./util/safePath.js";
import { sanitizeLines, sanitizeTerminalOutput } from "./util/sanitize.js";

function parseArgs(args: string[]) {
  const command = args[0];
  const options: Record<string, string> = {};

  for (let i = 1; i < args.length; i++) {
    if (args[i].startsWith("--")) {
      const key = args[i].slice(2);
      const value = args[i + 1] && !args[i + 1].startsWith("--") ? args[++i] : "true";
      options[key] = value;
    }
  }

  return { command, options };
}

function printScoutTable(jobs: ScoredJob[]) {
  console.log("\n=== Scout Risk Assessment ===");
  if (!jobs || jobs.length === 0) {
    console.log("No jobs found.");
    return;
  }

  const headers = ["JOB", "RISK", "WORKFLOW", "REASONS"];
  console.log(
    `${headers[0].padEnd(15)} | ${headers[1].padEnd(8)} | ${headers[2].padEnd(30)} | ${headers[3]}`
  );
  console.log("-".repeat(90));

  for (const job of jobs) {
    const safeJob = sanitizeTerminalOutput(job.job);
    const safeRisk = sanitizeTerminalOutput(job.risk.toUpperCase());
    const safeWorkflowPath = sanitizeTerminalOutput(job.workflowPath);
    const safeReasons = job.reasons.map((r) => sanitizeTerminalOutput(r)).join("; ");
    console.log(
      `${safeJob.padEnd(15)} | ${safeRisk.padEnd(8)} | ${safeWorkflowPath.padEnd(30)} | ${safeReasons}`
    );
  }
  console.log("==============================\n");
}

function printCanaryTable(result: CanaryResult) {
  console.log("\n=== Canary Execution Results ===");
  console.log(`Repo: ${sanitizeTerminalOutput(result.repo)} (base: ${sanitizeTerminalOutput(result.sha7)})`);
  console.log(`From: ${sanitizeTerminalOutput(result.from)} -> To: ${sanitizeTerminalOutput(result.to)}\n`);

  if (!result.jobs || result.jobs.length === 0) {
    console.log("No jobs found.");
    return;
  }

  const safeFrom = sanitizeTerminalOutput(result.from);
  const safeTo = sanitizeTerminalOutput(result.to);
  const headers = ["WORKFLOW", "JOB", "VERDICT", `CONTROL (${safeFrom})`, `CANARY (${safeTo})`];
  console.log(
    `${headers[0].padEnd(15)} | ${headers[1].padEnd(15)} | ${headers[2].padEnd(23)} | ${headers[3].padEnd(24)} | ${headers[4]}`
  );
  console.log("-".repeat(110));

  for (const jobComp of result.jobs) {
    const safeWf = sanitizeTerminalOutput(jobComp.workflowName ?? "Workflow");
    const safeJob = sanitizeTerminalOutput(jobComp.name);
    const verdictStr = sanitizeTerminalOutput(jobComp.verdict.toUpperCase());

    const ctrlConcl = jobComp.control ? sanitizeTerminalOutput(jobComp.control.conclusion ?? "null") : "none";
    const ctrlDur = jobComp.control ? `${jobComp.control.durationS}s` : "";
    const ctrlStr = jobComp.control ? `${ctrlConcl} (${ctrlDur})` : "none";

    const canConcl = jobComp.canary ? sanitizeTerminalOutput(jobComp.canary.conclusion ?? "null") : "none";
    const canDur = jobComp.canary ? `${jobComp.canary.durationS}s` : "";
    const canStr = jobComp.canary ? `${canConcl} (${canDur})` : "none";

    console.log(
      `${safeWf.padEnd(15)} | ${safeJob.padEnd(15)} | ${verdictStr.padEnd(23)} | ${sanitizeTerminalOutput(ctrlStr).padEnd(24)} | ${sanitizeTerminalOutput(canStr)}`
    );
  }
  console.log("================================\n");
}

function printDiagnoserTable(diagnoses: Diagnosis[]) {
  console.log("\n=== Diagnoser Execution Results ===");
  if (!diagnoses || diagnoses.length === 0) {
    console.log("No environment regression diagnoses.");
    return;
  }

  const headers = ["JOB", "COMPONENT", "KIND", "METHOD", "CONFIDENCE", "FIX SURFACE"];
  console.log(
    `${headers[0].padEnd(15)} | ${headers[1].padEnd(15)} | ${headers[2].padEnd(15)} | ${headers[3].padEnd(10)} | ${headers[4].padEnd(10)} | ${headers[5]}`
  );
  console.log("-".repeat(110));

  for (const diag of diagnoses) {
    const safeJob = sanitizeTerminalOutput(diag.job);
    const safeComp = sanitizeTerminalOutput(diag.component);
    const safeKind = sanitizeTerminalOutput(diag.kind);
    const safeMethod = sanitizeTerminalOutput(diag.method);
    const numConf = Number(diag.confidence);
    const clampedConf = Number.isNaN(numConf) || !Number.isFinite(numConf) ? 0 : Math.min(1, Math.max(0, numConf));
    const confStr = sanitizeTerminalOutput(`${clampedConf}`);
    const fixCount = sanitizeTerminalOutput(`${diag.fixSurface ? diag.fixSurface.length : 0} refs`);

    console.log(
      `${safeJob.padEnd(15)} | ${safeComp.padEnd(15)} | ${safeKind.padEnd(15)} | ${safeMethod.padEnd(10)} | ${confStr.padEnd(10)} | ${fixCount}`
    );
  }
  console.log("===================================\n");

  for (const diag of diagnoses) {
    if (diag.markdownSummary) {
      console.log(sanitizeLines(diag.markdownSummary));
      console.log();
    }
  }
}

function printMigratorTable(result: MigrationResult | undefined) {
  console.log("\n=== Migrator Execution Results ===");
  if (!result) {
    console.log("No migration result available.");
    return;
  }

  console.log(`Repo: ${sanitizeTerminalOutput(result.repo)} (base: ${sanitizeTerminalOutput(result.sha7)})`);
  console.log(`Branch: ${sanitizeTerminalOutput(result.branchName)}`);
  console.log(`Draft PR: ${sanitizeTerminalOutput(result.prUrl ?? "None")}`);
  console.log(`Component: ${sanitizeTerminalOutput(result.component)} -> Target: ${sanitizeTerminalOutput(result.to)}`);
  console.log(`Tirion Session: ${sanitizeTerminalOutput(result.tirionSessionId ?? "N/A")} (Cost: $${(((result.tirionCostUsdMicros ?? 0) / 1e6)).toFixed(4)})`);
  console.log(`Changed Files: ${result.changedFiles.map((f) => sanitizeTerminalOutput(f)).join(", ")}`);
  console.log(`Outcome: ${sanitizeTerminalOutput(result.outcome ?? "done")}`);
  console.log(`Summary: ${sanitizeTerminalOutput(result.summary)}`);
  if (result.reason) {
    console.log(`Reason: ${sanitizeTerminalOutput(result.reason)}`);
  }
  if (result.tirionSummary && result.tirionSummary !== result.summary) {
    console.log(`Tirion Summary: ${sanitizeTerminalOutput(result.tirionSummary)}`);
  }
  if (result.violations && result.violations.length > 0) {
    console.log("Violations:");
    for (const violation of result.violations) {
      console.log(`  - ${sanitizeTerminalOutput(violation)}`);
    }
  }
  console.log("===================================\n");
}

export function migratorExitCode(status: string, result: MigrationResult | undefined): number {
  // Every outcome of a succeeded run is a valid answer, including no-change and needs-human.
  return status === "succeeded" && result ? 0 : 1;
}

function reportMigratorExit(
  label: string,
  run: { status: string; result?: MigrationResult; error?: string }
) {
  const code = migratorExitCode(run.status, run.result);
  if (code !== 0) {
    const reason = run.error ?? `workflow ${run.status} with no result`;
    console.error(`${label} failed: ${sanitizeTerminalOutput(reason)}`);
    process.exitCode = code;
  }
}

function printPinResult(result: MigrationResult, outFile: string, reused: boolean) {
  const file = sanitizeTerminalOutput(outFile);
  console.log(reused ? "Reused the branch and pull request of an earlier run." : "Opened a pin-only draft pull request.");
  console.log(`Draft PR: ${sanitizeTerminalOutput(result.prUrl)}`);
  console.log(`Migration file: ${file}`);
  console.log("Next:");
  console.log(`  brownout verify --migration ${file}`);
  console.log(`  brownout guard --verification <verification file> --migration ${file} --canary <canary file>`);
}

/** Every value of an option that may be given more than once. */
function repeatedOption(args: string[], key: string): string[] {
  return args.flatMap((arg, i) => (arg === `--${key}` && args[i + 1] && !args[i + 1].startsWith("--") ? [args[i + 1]] : []));
}

async function runReadySetupCommand(options: Record<string, string>, require: string[], gh: GitHubClient, runsDir: string) {
  const { repo, to } = options;
  if (!repo || !to) {
    console.error("Error: --repo <owner/name> and --to <label> are required for ready-setup command.");
    process.exit(1);
  }
  try {
    const result = await runReadySetup({ repo, to, require, ref: explicitRef(options), gh, runsDir });
    const changes = result.changes.length > 0 ? result.changes : ["nothing: already set up"];
    for (const change of changes) console.log(`Changed: ${sanitizeTerminalOutput(change)}`);
    console.log(`Rules: ${result.rulesUrl}`);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`Ready-setup failed: ${sanitizeTerminalOutput(msg)}`);
    process.exit(1);
  }
}

/** `brownout drill`: without --yes it only prints what it would open. */
async function runDrillCommand(options: Record<string, string>, gh: GitHubClient, store: CheckpointStore, runsDir: string) {
  const { repo, to, canary, migration, verification } = options;
  if (!repo || !to || !canary || !migration || !verification) {
    console.error("Error: --repo <owner/name>, --to <label>, --canary <file>, --migration <file> and --verification <file> are required for drill command.");
    process.exit(1);
  }
  requireFiles(options, ["canary", "migration", "verification"]);
  try {
    if (options.only === "true") throw new Error("--only needs an attack id, or a comma-separated list of them.");
    const ref = explicitRef(options);
    const outcome = await runDrill({
      repo,
      to,
      from: options.from,
      canaryPath: canary,
      migrationPath: migration,
      verificationPath: verification,
      gh,
      runsDir,
      ref,
      yes: "yes" in options,
      keep: "keep" in options,
      only: options.only?.split(",").map((id) => id.trim()).filter(Boolean),
      verify: (migrationPath, from) =>
        runVerifierWorkflow({
          migrationPath,
          from,
          pollIntervalMs: Number.parseInt(options["poll-seconds"] || "30", 10) * 1000,
          timeoutMs: Number.parseInt(options["timeout-minutes"] || "90", 10) * 60 * 1000,
          gateTimeoutMs: Number.parseInt(options["gate-timeout-minutes"] || "20", 10) * 60 * 1000,
          gh,
          sonar: new SonarCloudClient(process.env.SONAR_TOKEN),
          store,
          runsDir,
          ref
        })
    });
    if (outcome.file) console.log(`Drill record written to ${sanitizeTerminalOutput(outcome.file)}`);
    process.exitCode = outcome.exitCode;
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`Drill failed: ${sanitizeTerminalOutput(msg)}`);
    process.exit(1);
  }
}

/** The branch given with `--ref`, if any. */
function explicitRef(options: Record<string, string>, key = "ref"): string | undefined {
  const value = options[key];
  if (value === "true") throw new Error(`--${key} needs a branch name.`);
  return value;
}

/**
 * The text of a failure of `scout` or `canary`. A 404 from GitHub (`HTTP 404: <url>` anywhere in the text, e.g. after
 * `workflow failed: step ...:`) or a `gh` 422 `No commit found for SHA` says what is missing: the repository, the branch or
 * commit, or the workflows folder. Extra reads happen only after such a failure; any other error keeps its text.
 */
async function explainFailure(gh: GitHubClient, repo: string, ref: string | undefined, err: unknown): Promise<string> {
  const text = err instanceof Error ? err.message : String(err);
  const url = /HTTP 404: (https?:\/\/\S+)/i.exec(text)?.[1];
  const unknownCommit = /No commit found for SHA/i.test(text) && /HTTP 422/i.test(text);
  if (!url && !unknownCommit) return text;
  try {
    await gh.api(`repos/${repo}`);
  } catch (probe: unknown) {
    return isNotFound(probe) ? `${repo} was not found, or your gh account cannot read it.` : text;
  }
  if (ref === undefined) return text;
  try {
    await gh.api(`repos/${repo}/commits/${ref}`);
  } catch (probe: unknown) {
    return isNotFound(probe) || /HTTP 422/i.test(String(probe)) ? `${repo} has no branch or commit '${ref}'.` : text;
  }
  return url?.includes("/contents/.github/workflows") ? `${repo} has no GitHub Actions workflows on '${ref}'.` : text;
}

/** Exits 1, naming the option and the path as it was given, when a file option points at nothing. */
function requireFiles(options: Record<string, string>, keys: string[]): void {
  for (const key of keys) {
    const given = options[key];
    if (given !== undefined && !fs.existsSync(path.resolve(process.cwd(), given))) {
      console.error(`Error: --${key} file not found: ${sanitizeTerminalOutput(given)}`);
      process.exit(1);
    }
  }
}

export function usageLines(): string[] {
  return [
    "Usage:",
    "  brownout doctor [--repo <owner/name>]",
    "  brownout scout --repo <owner/name> [--ref <branch>] [--manifest <file>]",
    "  brownout canary --repo <owner/name> --to <label> [--from <label>] [--ref <branch>] [--poll-seconds 30] [--timeout-minutes 90]",
    "  brownout diagnose --canary <path-to-canary-result.json> [--method auto|llm]",
    `  brownout migrate --diagnosis <file> [--ref <branch>] [--tirion-timeout ${RUN_LIMIT_SECS}] [--max-attempts ${DEFAULT_MAX_ATTEMPTS}] [--fresh]`,
    "  brownout pin --canary <path-to-canary-result.json> [--image <label>] [--ref <branch>]",
    "  brownout ready-setup --repo <owner/name> --to <label> [--ref <branch>] [--require <context>]...",
    "  brownout verify --migration <file> [--from <label>] [--ref <branch>] [--poll-seconds 30] [--timeout-minutes 90] [--gate-timeout-minutes 20]",
    "  brownout remediate --verification <file> --migration <file>",
    "  brownout guard --verification <file> --migration <file> --canary <file> [--comment]",
    "  brownout drill --repo <owner/name> --to <label> --canary <file> --migration <file> --verification <file> [--from <label>] [--only <id>[,<id>]] [--yes] [--keep] [--ref <branch>] [--poll-seconds 30] [--timeout-minutes 90] [--gate-timeout-minutes 20]",
    "  brownout provenance --guard <guard-file.json>",
    "  brownout evidence [--runs <dir>] [--out <dir>] [--offline]",
    "  brownout resume --run <runId>",
    "  brownout night [--hours 7] [--interval-minutes 30] [--max-usd 1.00] [--recheck-hours 3] [--from <label>] [--to ubuntu-26.04] [--new] [--slack]",
    "  brownout report --night <id> [--slack]",
    "  brownout replay [--kill-at scout|canary|diagnose|agent|migrate|verify|guard|none]",
    "  brownout help",
    "  BROWNOUT_CONFIG=<file> uses another target list."
  ];
}

function printVerification({ result, outFile }: VerifierOutcome) {
  console.log("\n=== Verification Results ===");
  console.log(`Repo: ${sanitizeTerminalOutput(result.repo)} (fix: ${sanitizeTerminalOutput(result.fixSha)})`);
  for (const [lane, label] of [["old", result.from], ["new", result.to]] as const) {
    for (const job of result.jobs[lane]) {
      const name = `${job.workflowName} / ${job.name}`;
      console.log(sanitizeTerminalOutput(`${label.padEnd(15)} | ${name.padEnd(40)} | ${job.conclusion ?? "none"}`));
    }
  }
  console.log(`SonarQube gate: ${sanitizeTerminalOutput(result.gate.status)}`);
  console.log(`Verification written to ${sanitizeTerminalOutput(outFile)}`);
}

export async function main(args: string[] = process.argv.slice(2), deps: { gh?: GitHubClient } = {}) {
  const { command, options } = parseArgs(args);

  if (command === "help" || command === "--help" || command === "-h") {
    for (const line of usageLines()) console.log(line);
    return;
  }

  // `brownout <command> --help` prints that command's lines only, before anything is created.
  if (command && args.slice(1).some((arg) => arg === "--help" || arg === "-h")) {
    const all = usageLines();
    const own = all.filter((line) => line === `  brownout ${command}` || line.startsWith(`  brownout ${command} `));
    for (const line of own.length > 0 ? own : all) console.log(line);
    return;
  }

  const rawStateDir = options["state-dir"] || ".brownout-state";
  const rawRunsDir = options["runs-dir"] || "runs";
  const stateDir = resolveInside(process.cwd(), rawStateDir);
  const runsDir = resolveInside(process.cwd(), rawRunsDir);
  const store = new CheckpointStore({ stateDir });
  // A night records a lost connection in its own ledger: its stages run inside the night's ledger file.
  const gh: GitHubClient = deps.gh ?? new GhCliClient(command === "night" ? new Ledger({ runId: "gh_client", runsDir }) : undefined);

  if (command === "doctor") {
    const report = await runDoctor({ repo: options.repo }, { gh });
    for (const line of renderDoctor(report)) console.log(sanitizeTerminalOutput(line));
    process.exitCode = report.ok ? 0 : 1;
  } else if (command === "scout") {
    const repo = options.repo;
    if (!repo) {
      console.error("Error: --repo <owner/name> is required for scout command.");
      process.exit(1);
    }
    requireFiles(options, ["manifest"]);
    const rawManifest = options.manifest || "data/image-shifts/ubuntu-24.04_to_ubuntu-26.04.json";
    const manifestPath = resolveInside(process.cwd(), rawManifest);

    let ref: string | undefined;
    try {
      ref = await resolveBaseRef(repo, explicitRef(options), () => gh.getDefaultBranch(repo));
      console.log(`Running scout workflow for ${sanitizeTerminalOutput(repo)} (${sanitizeTerminalOutput(ref)})...`);
      const result = await runScoutWorkflow({
        repo,
        ref,
        manifestPath,
        gh,
        store,
        runsDir
      });

      printScoutTable(result.scoredJobs);

      const outFile = writeScoutResult(runsDir, { repo, ref, manifestPath, runId: result.runId, jobs: result.scoredJobs });
      console.log(`Scout results written to ${outFile}`);
    } catch (err: unknown) {
      const msg = await explainFailure(gh, repo, ref, err);
      console.error(`Scout failed: ${sanitizeTerminalOutput(msg)}`);
      process.exit(1);
    }
  } else if (command === "canary") {
    const repo = options.repo;
    const to = options.to;
    if (!repo || !to) {
      console.error("Error: --repo <owner/name> and --to <label> are required for canary command.");
      process.exit(1);
    }
    const from = options.from || "ubuntu-24.04";
    const pollIntervalMs = (parseInt(options["poll-seconds"] || "30", 10)) * 1000;
    const timeoutMs = (parseInt(options["timeout-minutes"] || "90", 10)) * 60 * 1000;

    let baseRef: string | undefined;
    try {
      const given = explicitRef(options) ?? explicitRef(options, "base-ref");
      // Before the first GitHub call: Brownout pushes branches to the repository.
      assertRepoAllowed(repo, undefined, undefined, given);
      baseRef = await resolveBaseRef(repo, given, () => gh.getDefaultBranch(repo));
      console.log(`Running canary workflow for ${sanitizeTerminalOutput(repo)} (${sanitizeTerminalOutput(from)} -> ${sanitizeTerminalOutput(to)})...`);
      const baseSha = await gh.resolveRef(repo, baseRef);
      const sha7 = baseSha.slice(0, 7);
      const runKey = `canary:v2:${repo}:${sha7}:${from}->${to}`;

      const savedData = store.load(runKey);
      let canaryRes: CanaryResult;

      if (savedData && savedData.checkpoint) {
        console.log(`Resuming existing canary run: ${runKey}`);
        const outcome = await resumeCanaryWorkflow({
          runKey,
          gh,
          store,
          runsDir
        });
        canaryRes = outcome.result;
      } else {
        const outcome = await runCanaryWorkflow({
          repo,
          to,
          from,
          baseRef,
          pollIntervalMs,
          timeoutMs,
          gh,
          store,
          runKey,
          runsDir
        });
        canaryRes = outcome.result;
      }

      printCanaryTable(canaryRes);
    } catch (err: unknown) {
      const msg = await explainFailure(gh, repo, baseRef, err);
      console.error(`Canary failed: ${sanitizeTerminalOutput(msg)}`);
      process.exit(1);
    }
  } else if (command === "resume") {
    const runId = options.run;
    if (!runId) {
      console.error("Error: --run <runId> is required for resume command.");
      process.exit(1);
    }

    console.log(`Resuming workflow run ${sanitizeTerminalOutput(runId)}...`);

    try {
      const savedData = store.load(runId);
      if (!savedData) {
        throw new Error(`No saved checkpoint found for runId '${runId}'`);
      }

      const inputState = savedData.checkpoint?.state?.input as Record<string, unknown> | undefined;

      if (runId.startsWith("verify:")) {
        const sonar = new SonarCloudClient(process.env.SONAR_TOKEN);
        printVerification(await resumeVerifierWorkflow({ runKey: runId, gh, sonar, store, runsDir }));
      } else if (runId.startsWith("canary:") || (inputState && typeof inputState.to === "string")) {
        const result = await resumeCanaryWorkflow({
          runKey: runId,
          gh,
          store,
          runsDir
        });
        printCanaryTable(result.result);
        console.log(`Resumed canary run ${sanitizeTerminalOutput(runId)} completed with status: ${result.status}`);
      } else if (runId.startsWith("diagnoser:") || (inputState && typeof inputState.canaryPath === "string")) {
        const result = await resumeDiagnoserWorkflow({
          runKey: runId,
          gh,
          store,
          runsDir
        });
        printDiagnoserTable(result.diagnoses);
        console.log(`Resumed diagnoser run ${sanitizeTerminalOutput(runId)} completed with status: ${result.status}`);
      } else if (runId.startsWith("migrator:") || (inputState && typeof inputState.diagnosisPath === "string")) {
        const sandboxRunner = new DockerSandboxRunner();
        const lockfileRegenerator = new DockerLockfileRegenerator(sandboxRunner);
        const result = await resumeMigratorWorkflow({
          runKey: runId,
          gh,
          store,
          runsDir,
          sandboxRunner,
          lockfileRegenerator
        });
        printMigratorTable(result.result);
        console.log(`Resumed migrator run ${sanitizeTerminalOutput(runId)} completed with status: ${result.status}`);
        reportMigratorExit("Resume", result);
      } else {
        const result = await resumeScoutWorkflow({
          runId,
          gh,
          store,
          runsDir
        });
        printScoutTable(result.scoredJobs);
        console.log(`Resumed scout run ${sanitizeTerminalOutput(runId)} completed with status: ${result.status}`);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`Resume failed: ${sanitizeTerminalOutput(msg)}`);
      process.exit(1);
    }
  } else if (command === "diagnose") {
    const canaryPath = options.canary;
    if (!canaryPath) {
      console.error("Error: --canary <path-to-canary-result.json> is required for diagnose command.");
      process.exit(1);
    }
    requireFiles(options, ["canary", "manifest"]);
    const method = (options.method === "llm" ? "llm" : "auto") as "auto" | "llm";
    const manifestPath = options.manifest || "data/image-shifts/ubuntu-24.04_to_ubuntu-26.04.json";

    console.log(`Running diagnoser workflow for ${sanitizeTerminalOutput(canaryPath)} (method: ${method})...`);

    try {
      const outcome = await runDiagnoserWorkflow({
        canaryPath,
        method,
        manifestPath,
        gh,
        store,
        runsDir
      });

      printDiagnoserTable(outcome.diagnoses);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`Diagnose failed: ${sanitizeTerminalOutput(msg)}`);
      process.exit(1);
    }
  } else if (command === "migrate") {
    const diagnosisPath = options.diagnosis;
    if (!diagnosisPath) {
      console.error("Error: --diagnosis <file> is required for migrate command.");
      process.exit(1);
    }
    requireFiles(options, ["diagnosis"]);
    const tirionTimeoutSecs = Number.parseInt(options["tirion-timeout"] || String(RUN_LIMIT_SECS), 10);
    const maxAttempts = Number.parseInt(options["max-attempts"] || String(DEFAULT_MAX_ATTEMPTS), 10);

    console.log(`Running migrator workflow for ${sanitizeTerminalOutput(diagnosisPath)}...`);

    try {
      const sandboxRunner = new DockerSandboxRunner();
      const lockfileRegenerator = new DockerLockfileRegenerator(sandboxRunner);
      const outcome = await runMigratorWorkflow({
        diagnosisPath,
        tirionTimeoutSecs,
        maxAttempts,
        gh,
        store,
        runsDir,
        sandboxRunner,
        lockfileRegenerator,
        baseRef: explicitRef(options),
        fresh: "fresh" in options
      });

      if (outcome.reused) {
        console.log("Reusing the saved result for this run. Pass --fresh to run again.");
      }
      printMigratorTable(outcome.result);
      reportMigratorExit("Migrate", outcome);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`Migrate failed: ${sanitizeTerminalOutput(msg)}`);
      process.exit(1);
    }
  } else if (command === "pin") {
    const canaryPath = options.canary;
    if (!canaryPath) {
      console.error("Error: --canary <path-to-canary-result.json> is required for pin command.");
      process.exit(1);
    }
    requireFiles(options, ["canary"]);

    try {
      const outcome = await runPin({ canaryPath, image: options.image, ref: explicitRef(options), gh, runsDir });
      printPinResult(outcome.result, outcome.outFile, outcome.reused);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`Pin failed: ${sanitizeTerminalOutput(msg)}`);
      process.exit(1);
    }
  } else if (command === "drill") {
    await runDrillCommand(options, gh, store, runsDir);
  } else if (command === "ready-setup") {
    await runReadySetupCommand(options, repeatedOption(args, "require"), gh, runsDir);
  } else if (command === "verify") {
    const migrationPath = options.migration;
    if (!migrationPath) {
      console.error("Error: --migration <file> is required for verify command.");
      process.exit(1);
    }
    requireFiles(options, ["migration"]);

    console.log(`Running verifier workflow for ${sanitizeTerminalOutput(migrationPath)}...`);

    try {
      const outcome = await runVerifierWorkflow({
        migrationPath,
        from: options.from || "ubuntu-24.04",
        pollIntervalMs: Number.parseInt(options["poll-seconds"] || "30", 10) * 1000,
        timeoutMs: Number.parseInt(options["timeout-minutes"] || "90", 10) * 60 * 1000,
        gateTimeoutMs: Number.parseInt(options["gate-timeout-minutes"] || "20", 10) * 60 * 1000,
        gh,
        sonar: new SonarCloudClient(process.env.SONAR_TOKEN),
        store,
        runsDir,
        ref: explicitRef(options)
      });
      printVerification(outcome);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`Verify failed: ${sanitizeTerminalOutput(msg)}`);
      process.exit(1);
    }
  } else if (command === "remediate") {
    const { verification, migration } = options;
    if (!verification || !migration) {
      console.error("Error: --verification <file> and --migration <file> are required for remediate command.");
      process.exit(1);
    }
    requireFiles(options, ["verification", "migration"]);
    try {
      const sandboxRunner = new DockerSandboxRunner();
      const outcome = await runRemediation({
        verificationPath: verification,
        migrationPath: migration,
        gh,
        store,
        runsDir,
        sandboxRunner,
        lockfileRegenerator: new DockerLockfileRegenerator(sandboxRunner)
      });
      console.log(`Remediation: ${outcome.outcome} (${outcome.issueCount} issues, fix head ${outcome.oldHeadSha.slice(0, 7)})`);
      if (outcome.newHeadSha) console.log(`New fix head: ${outcome.newHeadSha}\nNext: brownout verify --migration ${sanitizeTerminalOutput(migration)}`);
      if (outcome.reason) console.log(`Reason: ${sanitizeTerminalOutput(outcome.reason)}`);
      if (outcome.outcome === "needs-human") process.exitCode = 2;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`Remediate failed: ${sanitizeTerminalOutput(msg)}`);
      process.exit(1);
    }
  } else if (command === "guard") {
    const { verification, migration, canary } = options;
    if (!verification || !migration || !canary) {
      console.error("Error: --verification <file>, --migration <file> and --canary <file> are required for guard command.");
      process.exit(1);
    }
    requireFiles(options, ["verification", "migration", "canary"]);

    try {
      const { record, outFile } = await runGuard({
        gh,
        verificationPath: verification,
        migrationPath: migration,
        canaryPath: canary,
        runsDir
      });
      console.log(renderTable(record));
      console.log(`Guard decision written to ${sanitizeTerminalOutput(outFile)}`);
      // On a merged or closed PR the Guard posts nothing, the receipt comment included.
      if ("comment" in options && record.status && !record.alreadyMerged) {
        await postReceipt(gh, record);
      }
      process.exitCode = EXIT_CODES[record.verdict];
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`Guard failed: ${sanitizeTerminalOutput(msg)}`);
      process.exit(1);
    }
  } else if (command === "provenance") {
    requireFiles(options, ["guard"]);
    await runProvenanceCommand(options.guard, gh, runsDir);
  } else if (command === "evidence") {
    await runEvidenceCommand(options, gh);
  } else if (command === "night") {
    await runNightCommand(options, { gh, store, runsDir });
  } else if (command === "report") {
    await runReportCommand(options, runsDir, gh);
  } else if (command === "replay") {
    try {
      const result = await runReplay({ killAt: parseKillPoint(options["kill-at"]) });
      console.log(renderResult(result));
      process.exitCode = result.passed ? 0 : 1;
    } catch (err: unknown) {
      console.error(`Replay failed: ${sanitizeTerminalOutput(err instanceof Error ? err.message : String(err))}`);
      process.exitCode = 1;
    }
  } else {
    if (command) console.error(`Unknown command: ${sanitizeTerminalOutput(command)}`);
    for (const line of usageLines()) console.log(line);
    process.exit(command ? 1 : 0);
  }
}

if (process.argv[1] && (process.argv[1].endsWith("cli.js") || process.argv[1].endsWith("cli.ts"))) {
  await main().catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`Unhandled error: ${sanitizeTerminalOutput(msg)}`);
    process.exit(1);
  });
}
