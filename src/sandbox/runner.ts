import fs from "node:fs";
import path from "node:path";
import { Ledger } from "../store/ledger.js";
import { cleanWorkCopy } from "./workCopy.js";
import { slug } from "../util/slug.js";
import { NOBODY_USER, sandboxUser } from "./user.js";
import { MODEL_KEY_ENV, MODEL_NAME, MODEL_PROVIDER, MODEL_REASONING_EFFORT } from "../config/model.js";
import {
  BrownoutOutcome,
  TirionRunResult,
  executeTirionSubagentAttempt
} from "./tirionResult.js";
import { RUN_LIMIT_SECS, WatchLimits } from "./agentWatch.js";
import { runDocker } from "../util/exec.js";
import { PROCESS_LABEL, RUN_LABEL, removeContainers, removeStartedContainers } from "./containers.js";

export { slug };
export type { BrownoutOutcome, TirionRunResult };

export const SANDBOX_PROXY_URL = "http://brownout-proxy:8888";
export const SANDBOX_MAX_MODEL_REQUESTS = 40;

export interface SandboxRunnerOptions {
  workDir: string;
  taskFilePath: string;
  runKey: string;
  snapshotDir?: string;
  provider?: string;
  model?: string;
  timeoutSecs?: number;
  limits?: Partial<WatchLimits>;
  /** Which run of the migration this is, for the ledger. */
  attempt?: number;
  ledger?: Ledger;
  env?: Record<string, string>;
}

export interface SandboxRunner {
  runAttempt(options: SandboxRunnerOptions): Promise<TirionRunResult>;
  cleanOrphans(runKey: string, workDir: string, snapshotDir?: string, ledger?: Ledger): Promise<void>;
}

export interface BuildDockerArgsOptions {
  mode?: "tirion" | "lockfile" | "custom";
  workDir?: string;
  taskFilePath?: string;
  runKey?: string;
  provider?: string;
  model?: string;
  timeoutSecs?: number;
  maxModelRequests?: number;
  network?: string;
  imageName?: string;
  env?: Record<string, string>;
  command?: string[];
  noSecrets?: boolean;
}

export async function isDockerAvailable(): Promise<boolean> {
  try {
    const { stdout } = await runDocker(["info"]);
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
      provider = MODEL_PROVIDER,
      model = MODEL_NAME,
      timeoutSecs = RUN_LIMIT_SECS,
      maxModelRequests = SANDBOX_MAX_MODEL_REQUESTS,
      network = "brownout-egress",
      imageName = this.imageName,
      env = {},
      command,
      noSecrets = mode === "lockfile"
    } = options;

    if (mode === "tirion" && network !== "brownout-egress") {
      throw new Error("tirion mode must run on network brownout-egress");
    }

    const runSlug = slug(runKey);

    const { uid, gid } = workDir ? sandboxUser() : NOBODY_USER;

    const dockerArgs: string[] = [
      "run",
      "--rm",
      "--read-only",
      "--tmpfs",
      "/tmp:rw,noexec,nosuid,size=512m",
      "--tmpfs",
      `/home/brownout:rw,noexec,nosuid,nodev,size=64m,uid=${uid},gid=${gid},mode=0700`,
      "-e",
      "HOME=/tmp",
      "-e",
      "npm_config_ignore_scripts=true",
      "--user",
      `${uid}:${gid}`,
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
      `${RUN_LABEL}=${runSlug}`,
      "--label",
      PROCESS_LABEL,
      "--network",
      network
    ];

    if (workDir) {
      dockerArgs.push("-v", `${path.resolve(workDir)}:/workspace:rw`, "-w", "/workspace");
    }

    if (taskFilePath) {
      dockerArgs.push("-v", `${path.resolve(taskFilePath)}:/task.md:ro`);
    }

    if (!noSecrets && process.env[MODEL_KEY_ENV]) {
      dockerArgs.push("-e", MODEL_KEY_ENV);
    }

    if (mode === "tirion" || mode === "lockfile") {
      dockerArgs.push("-e", `HTTPS_PROXY=${SANDBOX_PROXY_URL}`);
      dockerArgs.push("-e", `HTTP_PROXY=${SANDBOX_PROXY_URL}`);
    } else if (env.HTTPS_PROXY) {
      dockerArgs.push("-e", `HTTPS_PROXY=${env.HTTPS_PROXY}`);
    }

    if (mode === "tirion") {
      dockerArgs.push("-e", "TIRION_HOME=/tmp/.tirion");
    }

    for (const [k, v] of Object.entries(env)) {
      if (k !== "HTTPS_PROXY" && k !== "HTTP_PROXY" && v !== undefined) {
        dockerArgs.push("-e", `${k}=${v}`);
      }
    }

    dockerArgs.push(imageName);

    if (command && command.length > 0) {
      dockerArgs.push(...command);
    } else if (mode === "lockfile") {
      dockerArgs.push("npm", "install", "--package-lock-only", "--ignore-scripts");
    } else {
      // The settings rule limits which commands may use the network;
      // the internal Docker network and the egress proxy limit the hosts.
      dockerArgs.push(
        "node",
        "/usr/local/lib/brownout/run-agent.cjs",
        "--prompt",
        "@/task.md",
        "--format",
        "jsonl",
        "--mode",
        "build",
        "--access",
        "workspace",
        "--allow-network",
        "--prompt-permission-mode",
        "fail-on-ask",
        "--build-provider-profile",
        provider,
        "--build-base-model",
        model,
        "--reasoning-effort",
        MODEL_REASONING_EFFORT,
        "--timeout",
        String(timeoutSecs),
        "--max-model-requests",
        String(maxModelRequests),
        "-C",
        "/workspace"
      );
    }

    return dockerArgs;
  }

  async cleanOrphans(runKey: string, workDir: string, snapshotDir?: string, ledger?: Ledger): Promise<void> {
    try {
      await removeContainers(`${RUN_LABEL}=${slug(runKey)}`);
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
      provider = MODEL_PROVIDER,
      model = MODEL_NAME,
      timeoutSecs = RUN_LIMIT_SECS,
      limits,
      attempt,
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
      timeoutSecs,
      env: options.env
    });

    const minimalEnv: Record<string, string> = {
      PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
      HOME: process.env.HOME ?? process.env.USERPROFILE ?? "/tmp"
    };
    const modelKey = process.env[MODEL_KEY_ENV];
    if (modelKey) {
      minimalEnv[MODEL_KEY_ENV] = modelKey;
    }

    let succeeded = false;
    try {
      const result = await executeTirionSubagentAttempt({
        command: "docker",
        args: dockerArgs,
        env: minimalEnv,
        workDir,
        taskFilePath,
        provider,
        model,
        timeoutSecs,
        limits,
        attempt,
        ledger,
        subagentId: "tirion-docker-migrator",
        subagentName: "Tirion Docker Subagent"
      });
      succeeded = result.status === "succeeded";
      return result;
    } finally {
      // After a timeout, an error or a cancellation the container may still be running.
      if (!succeeded) await removeStartedContainers(slug(runKey));
    }
  }
}
