import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import {
  CommandSubagentRunner,
  createShellSubagentProfile,
  InMemoryTraceSink,
  LocalSandbox
} from "@future-agi/omega-core";
import { Ledger } from "../store/ledger.js";
import { cleanWorkCopy } from "./workCopy.js";

const execFileAsync = promisify(execFile);

export function slug(key: string): string {
  const clean = key.replace(/[^a-zA-Z0-9._-]/g, "_");
  if (clean.length > 40) {
    let hash = 0;
    for (let i = 0; i < key.length; i++) {
      hash = (hash << 5) - hash + key.charCodeAt(i);
      hash |= 0;
    }
    const hashStr = Math.abs(hash).toString(36);
    return `${clean.slice(0, 30)}_${hashStr}`;
  }
  return clean;
}

export interface BrownoutOutcome {
  brownout: "done" | "no-forward-fix";
  changed?: string[];
  summary?: string;
  reason?: string;
}

export interface TirionRunResult {
  status: "succeeded" | "failed" | "timed_out" | "cancelled";
  exitCode: number;
  exitClassification?: string;
  sessionId?: string;
  costMicros?: number;
  durationMs?: number;
  finalText?: string;
  stdout: string;
  stderr: string;
  outcome?: BrownoutOutcome;
  attempts: number;
}

export interface SandboxRunnerOptions {
  workDir: string;
  taskFilePath: string;
  runKey: string;
  snapshotDir?: string;
  provider?: string;
  model?: string;
  timeoutSecs?: number;
  maxAttempts?: number;
  ledger?: Ledger;
}

export interface SandboxRunner {
  runAttempt(options: SandboxRunnerOptions): Promise<TirionRunResult>;
  cleanOrphans(runKey: string, workDir: string, snapshotDir?: string, ledger?: Ledger): Promise<void>;
}

export class LocalProcessSandboxRunner implements SandboxRunner {
  async cleanOrphans(runKey: string, workDir: string, snapshotDir?: string, ledger?: Ledger): Promise<void> {
    if (snapshotDir && fs.existsSync(snapshotDir)) {
      cleanWorkCopy(snapshotDir, workDir, ledger);
    }
  }

  async runAttempt(options: SandboxRunnerOptions): Promise<TirionRunResult> {
    const {
      workDir,
      taskFilePath,
      runKey,
      snapshotDir,
      provider = "google",
      model = "gemini-3.5-flash",
      timeoutSecs = 1800,
      maxAttempts = 2,
      ledger
    } = options;

    await this.cleanOrphans(runKey, workDir, snapshotDir, ledger);

    const tirionBin = process.env.BROWNOUT_TIRION_BIN || "tirion";

    const isWin = process.platform === "win32";
    const passEnv: Record<string, string> = {};

    if (isWin) {
      for (const k of ["USERPROFILE", "APPDATA", "LOCALAPPDATA", "SystemRoot", "PATH"]) {
        if (process.env[k]) {
          passEnv[k] = process.env[k]!;
        }
      }
    } else {
      for (const k of ["HOME", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_RUNTIME_DIR", "PATH"]) {
        if (process.env[k]) {
          passEnv[k] = process.env[k]!;
        }
      }
    }

    if (process.env.TIRION_GOOGLE_KEY) {
      passEnv.TIRION_GOOGLE_KEY = process.env.TIRION_GOOGLE_KEY;
    }

    for (const [k, v] of Object.entries(process.env)) {
      if (k.startsWith("FAKE_TIRION_") && v !== undefined) {
        passEnv[k] = v;
      }
    }

    const forbiddenSecrets = [
      "BROWNOUT_WEBHOOK_URL",
      "GH_TOKEN",
      "GITHUB_TOKEN",
      "SONAR_TOKEN",
      "GEMINI_API_KEY"
    ];
    for (const sec of forbiddenSecrets) {
      delete passEnv[sec];
    }

    const args = [
      "--prompt",
      `@${taskFilePath}`,
      "--format",
      "result-json",
      "--mode",
      "build",
      "--access",
      "workspace",
      "--allow-network=registry.npmjs.org",
      "--prompt-permission-mode",
      "fail-on-ask",
      "--build-provider-profile",
      provider,
      "--build-base-model",
      model,
      "--timeout",
      String(timeoutSecs),
      "-C",
      workDir
    ];

    let command = tirionBin;
    let finalArgs = args;

    if (tirionBin.endsWith(".js") || tirionBin.endsWith(".ts")) {
      command = process.execPath;
      finalArgs = [tirionBin, ...args];
    }

    let attempt = 0;

    while (attempt <= maxAttempts) {
      attempt++;
      const startTime = Date.now();

      ledger?.append("tirion.started", "started", {
        attempt,
        workDir,
        provider,
        model,
        timeoutSecs
      });

      const profile = createShellSubagentProfile({
        id: "tirion-migrator",
        name: "Tirion Subagent",
        command,
        args: finalArgs,
        env: passEnv,
        timeoutMs: timeoutSecs * 1000
      });

      const trace = new InMemoryTraceSink();
      const runner = new CommandSubagentRunner();
      const sandbox = new LocalSandbox({ mode: "local", root: workDir, inheritEnv: false });
      const runnerRes = await runner.run({
        task: fs.readFileSync(taskFilePath, "utf8"),
        profile,
        sandbox,
        trace,
        parent: { agentId: "brownout-migrator" }
      });

      const durationMs = Date.now() - startTime;

      let parsedJson: Record<string, unknown> | null = null;
      try {
        parsedJson = JSON.parse(runnerRes.stdout);
      } catch {
        const match = /\{[\s\S]*"exit_code"[\s\S]*\}/.exec(runnerRes.stdout);
        if (match) {
          try {
            parsedJson = JSON.parse(match[0]);
          } catch {
            // ignore
          }
        }
      }

      const exitCode = parsedJson?.exit_code !== undefined ? Number(parsedJson.exit_code) : runnerRes.exitCode;
      const exitClassification =
        typeof parsedJson?.exit_classification === "string"
          ? parsedJson.exit_classification
          : exitCode === 143
          ? "timeout"
          : exitCode === 0
          ? "succeeded"
          : "failed";
      const sessionId = typeof parsedJson?.session_id === "string" ? parsedJson.session_id : `session-${Date.now()}`;
      const costMicros =
        typeof parsedJson?.usage === "object" && parsedJson?.usage !== null
          ? (parsedJson.usage as Record<string, Record<string, number>>)?.turn?.estimated_usd_micros ?? 0
          : 0;
      const finalText = typeof parsedJson?.final_text === "string" ? parsedJson.final_text : runnerRes.stdout;

      let outcome: BrownoutOutcome | undefined;
      const brownoutMatch =
        /\{"brownout"\s*:\s*"(?:done|no-forward-fix)"[^\}]*\}/.exec(finalText) ??
        /\{"brownout"\s*:\s*"(?:done|no-forward-fix)"[^\}]*\}/.exec(runnerRes.stdout);

      if (brownoutMatch) {
        try {
          outcome = JSON.parse(brownoutMatch[0]);
        } catch {
          // ignore
        }
      }

      ledger?.append("tirion.finished", "completed", {
        attempt,
        sessionId,
        exitCode,
        exitClassification,
        costMicros,
        durationMs,
        outcome
      });

      const runResult: TirionRunResult = {
        status: runnerRes.status as TirionRunResult["status"],
        exitCode,
        exitClassification,
        sessionId,
        costMicros,
        durationMs,
        finalText,
        stdout: runnerRes.stdout,
        stderr: runnerRes.stderr,
        outcome,
        attempts: attempt
      };

      if (exitCode === 75 && attempt <= maxAttempts) {
        await new Promise((resolve) => setTimeout(resolve, attempt * 1000));
        continue;
      }

      return runResult;
    }

    throw new Error("Tirion subagent execution failed after maximum retries");
  }
}

export interface BuildDockerArgsOptions {
  mode?: "tirion" | "lockfile" | "custom";
  workDir?: string;
  taskFilePath?: string;
  runKey?: string;
  provider?: string;
  model?: string;
  timeoutSecs?: number;
  network?: string;
  imageName?: string;
  env?: Record<string, string>;
  command?: string[];
  noSecrets?: boolean;
}

export async function isDockerAvailable(): Promise<boolean> {
  try {
    const { stdout } = await execFileAsync("docker", ["info"]);
    return Boolean(stdout);
  } catch (err: unknown) {
    return false;
  }
}

export class DockerSandboxRunner implements SandboxRunner {
  private imageName: string;
  private memoryLimit: string;

  constructor(imageName = "brownout-sandbox:latest", memoryLimit = "2g") {
    this.imageName = imageName;
    this.memoryLimit = memoryLimit;
  }

  buildDockerArgs(options: BuildDockerArgsOptions = {}): string[] {
    const {
      mode = "tirion",
      workDir,
      taskFilePath,
      runKey = "default",
      provider = "google",
      model = "gemini-3.5-flash",
      timeoutSecs = 1800,
      network = "brownout-egress",
      imageName = this.imageName,
      env = {},
      command,
      noSecrets = mode === "lockfile"
    } = options;

    const runSlug = slug(runKey);

    const dockerArgs: string[] = [
      "run",
      "--rm",
      "--read-only",
      "--tmpfs",
      "/tmp:rw,noexec,nosuid,size=64m",
      "-e",
      "HOME=/tmp",
      "-e",
      "npm_config_ignore_scripts=true",
      "--user",
      "65534:65534",
      "--cap-drop=ALL",
      "--security-opt",
      "no-new-privileges",
      "--pids-limit",
      "256",
      "--memory",
      this.memoryLimit,
      "--cpus",
      "2",
      "--label",
      `brownout.run=${runSlug}`,
      "--network",
      network
    ];

    if (workDir) {
      dockerArgs.push("-v", `${path.resolve(workDir)}:/workspace:rw`, "-w", "/workspace");
    }

    if (taskFilePath) {
      dockerArgs.push("-v", `${path.resolve(taskFilePath)}:/task.md:ro`);
    }

    if (!noSecrets && process.env.TIRION_GOOGLE_KEY) {
      dockerArgs.push("-e", "TIRION_GOOGLE_KEY");
    }

    const httpsProxy = env.HTTPS_PROXY ?? process.env.HTTPS_PROXY;
    if (httpsProxy) {
      dockerArgs.push("-e", `HTTPS_PROXY=${httpsProxy}`);
    }

    for (const [k, v] of Object.entries(env)) {
      if (k !== "HTTPS_PROXY" && v !== undefined) {
        dockerArgs.push("-e", `${k}=${v}`);
      }
    }

    dockerArgs.push(imageName);

    if (command && command.length > 0) {
      dockerArgs.push(...command);
    } else if (mode === "lockfile") {
      dockerArgs.push("npm", "install", "--package-lock-only", "--ignore-scripts");
    } else {
      dockerArgs.push(
        "tirion",
        "--prompt",
        "/task.md",
        "--format",
        "result-json",
        "--mode",
        "build",
        "--access",
        "workspace",
        "--allow-network=registry.npmjs.org",
        "--prompt-permission-mode",
        "fail-on-ask",
        "--build-provider-profile",
        provider,
        "--build-base-model",
        model,
        "--timeout",
        String(timeoutSecs),
        "-C",
        "/workspace"
      );
    }

    return dockerArgs;
  }

  async cleanOrphans(runKey: string, workDir: string, snapshotDir?: string, ledger?: Ledger): Promise<void> {
    const runSlug = slug(runKey);
    try {
      const { stdout } = await execFileAsync("docker", [
        "ps",
        "-aq",
        "--filter",
        `label=brownout.run=${runSlug}`
      ]);
      const containerIds = stdout.trim().split(/\s+/).filter(Boolean);
      if (containerIds.length > 0) {
        await execFileAsync("docker", ["rm", "-f", ...containerIds]);
      }
    } catch (err: unknown) {
      // ignore docker cleanup error if docker isn't running
    }

    if (snapshotDir && fs.existsSync(snapshotDir)) {
      cleanWorkCopy(snapshotDir, workDir, ledger);
    }
  }

  async runAttempt(options: SandboxRunnerOptions): Promise<TirionRunResult> {
    const {
      workDir,
      taskFilePath,
      runKey,
      snapshotDir,
      provider = "google",
      model = "gemini-3.5-flash",
      timeoutSecs = 1800,
      maxAttempts = 2,
      ledger
    } = options;

    await this.cleanOrphans(runKey, workDir, snapshotDir, ledger);

    const dockerArgs = this.buildDockerArgs({
      mode: "tirion",
      workDir,
      taskFilePath,
      runKey,
      provider,
      model,
      timeoutSecs
    });

    let attempt = 0;

    while (attempt <= maxAttempts) {
      attempt++;
      const startTime = Date.now();

      ledger?.append("tirion.started", "started", {
        attempt,
        workDir,
        provider,
        model,
        timeoutSecs
      });

      const minimalEnv: Record<string, string> = {
        PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
        HOME: process.env.HOME ?? process.env.USERPROFILE ?? "/tmp"
      };
      if (process.env.TIRION_GOOGLE_KEY) {
        minimalEnv.TIRION_GOOGLE_KEY = process.env.TIRION_GOOGLE_KEY;
      }

      const profile = createShellSubagentProfile({
        id: "tirion-docker-migrator",
        name: "Tirion Docker Subagent",
        command: "docker",
        args: dockerArgs,
        env: minimalEnv,
        timeoutMs: timeoutSecs * 1000
      });

      const trace = new InMemoryTraceSink();
      const runner = new CommandSubagentRunner();
      const sandbox = new LocalSandbox({ mode: "local", root: workDir, inheritEnv: false });
      const runnerRes = await runner.run({
        task: fs.readFileSync(taskFilePath, "utf8"),
        profile,
        sandbox,
        trace,
        parent: { agentId: "brownout-migrator" }
      });

      const durationMs = Date.now() - startTime;

      let parsedJson: Record<string, unknown> | null = null;
      try {
        parsedJson = JSON.parse(runnerRes.stdout);
      } catch {
        const match = /\{[\s\S]*"exit_code"[\s\S]*\}/.exec(runnerRes.stdout);
        if (match) {
          try {
            parsedJson = JSON.parse(match[0]);
          } catch {
            // ignore
          }
        }
      }

      const exitCode = parsedJson?.exit_code !== undefined ? Number(parsedJson.exit_code) : runnerRes.exitCode;
      const exitClassification =
        typeof parsedJson?.exit_classification === "string"
          ? parsedJson.exit_classification
          : exitCode === 143
          ? "timeout"
          : exitCode === 0
          ? "succeeded"
          : "failed";
      const sessionId = typeof parsedJson?.session_id === "string" ? parsedJson.session_id : `session-${Date.now()}`;
      const costMicros =
        typeof parsedJson?.usage === "object" && parsedJson?.usage !== null
          ? (parsedJson.usage as Record<string, Record<string, number>>)?.turn?.estimated_usd_micros ?? 0
          : 0;
      const finalText = typeof parsedJson?.final_text === "string" ? parsedJson.final_text : runnerRes.stdout;

      let outcome: BrownoutOutcome | undefined;
      const brownoutMatch =
        /\{"brownout"\s*:\s*"(?:done|no-forward-fix)"[^\}]*\}/.exec(finalText) ??
        /\{"brownout"\s*:\s*"(?:done|no-forward-fix)"[^\}]*\}/.exec(runnerRes.stdout);

      if (brownoutMatch) {
        try {
          outcome = JSON.parse(brownoutMatch[0]);
        } catch {
          // ignore
        }
      }

      ledger?.append("tirion.finished", "completed", {
        attempt,
        sessionId,
        exitCode,
        exitClassification,
        costMicros,
        durationMs,
        outcome
      });

      const runResult: TirionRunResult = {
        status: runnerRes.status as TirionRunResult["status"],
        exitCode,
        exitClassification,
        sessionId,
        costMicros,
        durationMs,
        finalText,
        stdout: runnerRes.stdout,
        stderr: runnerRes.stderr,
        outcome,
        attempts: attempt
      };

      if (exitCode === 75 && attempt <= maxAttempts) {
        await new Promise((resolve) => setTimeout(resolve, attempt * 1000));
        continue;
      }

      return runResult;
    }

    throw new Error("Tirion subagent execution failed after maximum retries");
  }
}
