#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { resumeScoutWorkflow, runScoutWorkflow } from "./crew/scoutWorkflow.js";
import { GhCliClient } from "./github/gh.js";
import { ScoredJob } from "./scout/scoreRisk.js";
import { CheckpointStore } from "./store/checkpointStore.js";
import { sanitizeTerminalOutput } from "./util/sanitize.js";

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

function printTable(jobs: ScoredJob[]) {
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
    const safeWorkflowPath = sanitizeTerminalOutput(job.workflowPath);
    const safeReasons = job.reasons.map((r) => sanitizeTerminalOutput(r)).join("; ");
    console.log(
      `${safeJob.padEnd(15)} | ${job.risk.toUpperCase().padEnd(8)} | ${safeWorkflowPath.padEnd(30)} | ${safeReasons}`
    );
  }
  console.log("==============================\n");
}

export async function main() {
  const args = process.argv.slice(2);
  const { command, options } = parseArgs(args);

  const stateDir = options["state-dir"] || ".brownout-state";
  const runsDir = options["runs-dir"] || "runs";
  const store = new CheckpointStore({ stateDir });
  const gh = new GhCliClient();

  if (command === "scout") {
    const repo = options.repo;
    if (!repo) {
      console.error("Error: --repo <owner/name> is required for scout command.");
      process.exit(1);
    }
    const ref = options.ref || "main";
    const manifestPath = options.manifest || "data/image-shifts/ubuntu-24.04_to_ubuntu-26.04.json";

    console.log(`Running scout workflow for ${sanitizeTerminalOutput(repo)} (${sanitizeTerminalOutput(ref)})...`);

    try {
      const result = await runScoutWorkflow({
        repo,
        ref,
        manifestPath,
        gh,
        store,
        runsDir
      });

      printTable(result.scoredJobs);

      // Write runs/<date>/scout-<repo>.json
      const dateStr = new Date().toISOString().slice(0, 10);
      const sanitizedRepo = repo.replace(/[^a-zA-Z0-9_-]/g, "-");
      const outDir = path.join(runsDir, dateStr);
      fs.mkdirSync(outDir, { recursive: true });
      const outFile = path.join(outDir, `scout-${sanitizedRepo}.json`);

      const outData = {
        repo,
        ref,
        manifestPath,
        runId: result.runId,
        scoutedAt: new Date().toISOString(),
        jobs: result.scoredJobs
      };

      fs.writeFileSync(outFile, JSON.stringify(outData, null, 2), "utf8");
      console.log(`Scout results written to ${outFile}`);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`Scout failed: ${sanitizeTerminalOutput(msg)}`);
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
      const result = await resumeScoutWorkflow({
        runId,
        gh,
        store,
        runsDir
      });

      printTable(result.scoredJobs);
      console.log(`Resumed run ${sanitizeTerminalOutput(runId)} completed with status: ${result.status}`);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`Resume failed: ${sanitizeTerminalOutput(msg)}`);
      process.exit(1);
    }
  } else {
    console.log("Usage:");
    console.log("  brownout scout --repo <owner/name> [--ref main] [--manifest <file>]");
    console.log("  brownout resume --run <runId>");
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
