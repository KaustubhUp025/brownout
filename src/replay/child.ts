// The replayed night's process. It runs the real night loop and the real workflows; only the outside world is
// replayed: `gh` and SonarQube answers come from the local server, and so does the agent's model call.
// Settings come from `replay-settings.json` in the working directory; `--new` starts a night even if one is saved.
import "./noNetwork.js";
import fs from "node:fs";
import path from "node:path";
import type { LockfileRegenerator } from "../boundary/lockfileRules.js";
import { MODEL_NAME, MODEL_PROVIDER } from "../config/model.js";
import { loadConfig } from "../config.js";
import { GhCliClient, type GhExec } from "../github/gh.js";
import { runNight } from "../night/run.js";
import { DEFAULT_RECHECK_HOURS } from "../night/recheck.js";
import { workflowStages } from "../night/stages.js";
import type { SandboxRunner, SandboxRunnerOptions, TirionRunResult } from "../sandbox/runner.js";
import { cleanWorkCopy } from "../sandbox/workCopy.js";
import { CheckpointStore } from "../store/checkpointStore.js";
import type { Ledger } from "../store/ledger.js";
import { safeData } from "../util/redact.js";
import { SonarCloudClient } from "../verifier/sonar.js";
import { ReplayClock } from "./clock.js";
import { SETTINGS_FILE, loadRecording } from "./remote.js";

interface ChildSettings {
  /** The local server, `http://127.0.0.1:<port>`. */
  url: string;
  /** The recording's folder, `data/replay/<name>`, as an absolute path. */
  dataDir: string;
}

/** The longest wait for one answer of the local server. */
const REQUEST_TIMEOUT_MS = 30_000;

class GhError extends Error {
  constructor(
    message: string,
    readonly stderr: string
  ) {
    super(message);
  }
}

function parseGhArgs(args: string[]): { url: string; include: boolean; method?: string; headers: Record<string, string>; input: boolean } {
  const [, url, ...rest] = args;
  const parsed = { url, include: false, method: undefined as string | undefined, headers: {} as Record<string, string>, input: false };
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i];
    if (flag === "-i") parsed.include = true;
    else if (flag === "-X") parsed.method = rest[++i];
    else if (flag === "-H") {
      const header = rest[++i] ?? "";
      const colon = header.indexOf(":");
      if (colon > 0) parsed.headers[header.slice(0, colon).trim()] = header.slice(colon + 1).trim();
    } else if (flag === "--input") {
      parsed.input = true;
      i++;
    }
  }
  return parsed;
}

/** What `gh api` does, sent to the local server instead of api.github.com. */
function localGh(serverUrl: string): GhExec {
  return async (_ghBin, args, inputStr) => {
    const { url, include, method, headers, input } = parseGhArgs(args);
    const target = new URL(url);
    const verb = (method ?? (input ? "POST" : "GET")).toUpperCase();
    const res = await fetch(`${serverUrl}${target.pathname}${target.search}`, {
      method: verb,
      headers: { ...headers, ...(input ? { "content-type": "application/json" } : {}) },
      body: input && verb !== "GET" ? inputStr : undefined,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
    const body = await res.text();
    if (res.status === 404) throw new GhError("gh: Not Found (HTTP 404)", "gh: Not Found (HTTP 404)");
    if (!res.ok) {
      const message = `gh: ${res.statusText || "Error"} (HTTP ${res.status})`;
      throw new GhError(message, `${message}\n${body}`);
    }
    if (!include) return { stdout: body, stderr: "" };
    const head = [`HTTP/2.0 ${res.status} ${res.statusText || "OK"}`];
    res.headers.forEach((value, name) => head.push(`${name}: ${value}`));
    return { stdout: `${head.join("\r\n")}\r\n\r\n${body}`, stderr: "" };
  };
}

function insideOrThrow(root: string, file: string): string {
  const full = path.resolve(root, file);
  if (path.relative(root, full).startsWith("..") || path.isAbsolute(path.relative(root, full))) {
    throw new Error(`The recording names a file outside its folder: ${file}`);
  }
  return full;
}

/** The agent's run, replayed: one paid model call to the local server, then the recorded fix in the work copy. */
class ReplayedSandboxRunner implements SandboxRunner {
  constructor(
    private readonly serverUrl: string,
    private readonly dataDir: string
  ) {}

  async cleanOrphans(_runKey: string, workDir: string, snapshotDir?: string, ledger?: Ledger): Promise<void> {
    if (snapshotDir && fs.existsSync(snapshotDir)) cleanWorkCopy(snapshotDir, workDir, ledger);
  }

  async runAttempt(options: SandboxRunnerOptions): Promise<TirionRunResult> {
    const { workDir, runKey, snapshotDir, provider = MODEL_PROVIDER, model = MODEL_NAME, timeoutSecs = 600, attempt = 1, ledger } = options;
    await this.cleanOrphans(runKey, workDir, snapshotDir, ledger);
    const recording = loadRecording(this.dataDir);
    const started = Date.now();

    ledger?.append("tirion.started", "started", { attempt, workDir, provider, model, timeoutSecs });

    const res = await fetch(`${this.serverUrl}/model`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider, model, runKey }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
    if (!res.ok) throw new Error(`The replayed model endpoint answered HTTP ${res.status}.`);

    const fixedDir = path.join(this.dataDir, "fixed");
    for (const file of recording.fix.changedFiles) {
      const target = insideOrThrow(workDir, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, fs.readFileSync(insideOrThrow(fixedDir, file)));
    }

    const costMicros = recording.agent.costMicros;
    const result: TirionRunResult = {
      status: "succeeded",
      exitCode: 0,
      exitClassification: "succeeded",
      sessionId: "replayed-session",
      costMicros,
      durationMs: Date.now() - started,
      finalText: "Replayed run.",
      stdout: "",
      stderr: "",
      outcome: {
        brownout: "done",
        changed: recording.fix.changedFiles,
        summary: "The recorded fix, written into the work copy."
      },
      attempts: 1,
      requests: 1,
      lastEvents: []
    };
    const { status, stdout, stderr, finalText, attempts, ...recorded } = result;
    ledger?.append("tirion.finished", "completed", safeData({ attempt, ...recorded, stderr: "" }));
    return result;
  }
}

class RecordedLockfile implements LockfileRegenerator {
  constructor(private readonly lockfile: string) {}

  async regenerate(): Promise<string> {
    return this.lockfile;
  }
}

async function main(): Promise<number> {
  const settings = JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf8")) as ChildSettings;
  const recording = loadRecording(settings.dataDir);
  const { targets } = loadConfig();
  if (targets.length !== 1) throw new Error("The replay's brownout.config.json must name exactly one repository.");

  const gh = new GhCliClient(undefined, localGh(settings.url));
  const store = new CheckpointStore({ stateDir: "state" });
  const stages = workflowStages({
    gh,
    store,
    sandboxRunner: new ReplayedSandboxRunner(settings.url, settings.dataDir),
    lockfileRegenerator: new RecordedLockfile(fs.readFileSync(insideOrThrow(path.join(settings.dataDir, "fixed"), "package-lock.json"), "utf8")),
    sonar: new SonarCloudClient("replay", settings.url),
    verifierSettings: { pollIntervalMs: 10, settleWindowMs: 20, timeoutMs: 10_000, gateTimeoutMs: 5000 }
  });

  const { from, to } = recording;
  const result = await runNight({
    targets,
    stages,
    store,
    runsDir: path.resolve("runs"),
    from,
    to,
    manifestPath: `data/image-shifts/${from}_to_${to}.json`,
    hours: 1,
    intervalMinutes: 30,
    maxUsd: 1,
    recheckHours: DEFAULT_RECHECK_HOURS,
    forceNew: process.argv.includes("--new"),
    clock: new ReplayClock(Date.now())
  });
  console.log(`Night ${result.nightId} ${result.status}. Ledger: ${result.ledgerFile}`);
  return result.status === "finished" ? 0 : 1;
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(`Replay child failed: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
    process.exit(1);
  }
);
