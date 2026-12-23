// Command line handling of `brownout night` and `brownout report`.
import fs from "node:fs";
import path from "node:path";
import { configName, loadConfig } from "../config.js";
import type { GitHubClient } from "../github/gh.js";
import { requireSignedIn } from "../github/signIn.js";
import { createReport } from "../report/report.js";
import { removeContainersBeforeExit } from "../sandbox/containers.js";
import type { CheckpointStore } from "../store/checkpointStore.js";
import { hideLocalPaths } from "../util/localPaths.js";
import { safeText } from "../util/redact.js";
import { resolveInside } from "../util/safePath.js";
import { assertImageLabel } from "../verifier/inputs.js";
import { missingPrerequisites } from "./preflight.js";
import { DEFAULT_RECHECK_HOURS } from "./recheck.js";
import { NightSettings, runNight } from "./run.js";
import { workflowStages } from "./stages.js";

function positive(name: string, raw: string | undefined, fallback: number, allowZero = false): number {
  const value = Number(raw ?? fallback);
  if (!Number.isFinite(value) || value < 0 || (value === 0 && !allowZero)) {
    throw new Error(`--${name} must be a ${allowZero ? "number of zero or more" : "positive number"}.`);
  }
  return value;
}

export function nightSettings(options: Record<string, string>): NightSettings {
  const from = assertImageLabel(options.from || "ubuntu-24.04");
  const to = assertImageLabel(options.to || "ubuntu-26.04");
  const manifestPath = resolveInside(process.cwd(), `data/image-shifts/${from}_to_${to}.json`);
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`No image manifest for ${from} to ${to}.`);
  }
  return {
    from,
    to,
    manifestPath: path.relative(process.cwd(), manifestPath),
    hours: positive("hours", options.hours, 7),
    intervalMinutes: positive("interval-minutes", options["interval-minutes"], 30),
    maxUsd: positive("max-usd", options["max-usd"], 1, true),
    recheckHours: positive("recheck-hours", options["recheck-hours"], DEFAULT_RECHECK_HOURS)
  };
}

async function publish(runsDir: string, nightId: string, slack: boolean, gh?: GitHubClient): Promise<void> {
  const report = await createReport({ nightId, runsDir, slack, gh });
  console.log(hideLocalPaths(`Report written to ${report.markdownFile}, ${report.htmlFile} and ${report.morningFile}`));
  if (report.posted === false) console.error("The Slack post failed; the report says why.");
}

function reportError(label: string, err: unknown): void {
  console.error(`${label} failed: ${safeText(hideLocalPaths(String(err instanceof Error ? err.message : err)))}`);
  process.exitCode = 1;
}

export async function runNightCommand(
  options: Record<string, string>,
  deps: { gh: GitHubClient; store: CheckpointStore; runsDir: string; preflight?: () => Promise<string[]> }
): Promise<void> {
  const { gh, store, runsDir } = deps;
  const controller = new AbortController();
  const stop = (signal: string) => controller.abort(signal);
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);

  try {
    const { targets } = loadConfig();
    if (targets.length === 0) throw new Error(`${configName()} lists no targets.`);
    const result = await runNight({
      ...nightSettings(options),
      targets,
      store,
      runsDir,
      stages: workflowStages({ gh, store }),
      preflight: deps.preflight ?? (() => missingPrerequisites()),
      checkSignedIn: () => requireSignedIn(gh),
      say: (line) => console.log(hideLocalPaths(line)),
      forceNew: "new" in options,
      signal: controller.signal
    });
    console.log(`Night ${result.nightId} ${result.status}. Ledger: ${hideLocalPaths(result.ledgerFile)}`);
    if (result.status === "interrupted") {
      await removeContainersBeforeExit();
      // A stage may still be waiting, so end the process here.
      process.exit(130);
    }
    await publish(runsDir, result.nightId, "slack" in options, gh);
  } catch (err: unknown) {
    reportError("Night", err);
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}

export async function runReportCommand(options: Record<string, string>, runsDir: string, gh?: GitHubClient): Promise<void> {
  if (!options.night) {
    console.error("Error: --night <id> is required for report command.");
    process.exitCode = 1;
    return;
  }
  try {
    await publish(runsDir, options.night, "slack" in options, gh);
  } catch (err: unknown) {
    reportError("Report", err);
  }
}
