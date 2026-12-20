import fs from "node:fs";
import { Ledger } from "../../src/store/ledger.js";
import { cleanWorkCopy } from "../../src/sandbox/workCopy.js";
import {
  SandboxRunner,
  SandboxRunnerOptions,
  TirionRunResult,
  BrownoutOutcome
} from "../../src/sandbox/runner.js";
import { executeTirionSubagentAttempt } from "../../src/sandbox/tirionResult.js";

export class LocalProcessSandboxRunner implements SandboxRunner {
  private tirionBinOverride?: string;

  constructor(options?: { tirionBin?: string }) {
    this.tirionBinOverride = options?.tirionBin;
  }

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
      provider = "anthropic",
      model = "claude-haiku-5-5",
      timeoutSecs = 600,
      limits,
      attempt,
      ledger
    } = options;

    await this.cleanOrphans(runKey, workDir, snapshotDir, ledger);

    const tirionBin = this.tirionBinOverride || "tirion";

    const isWin = process.platform === "win32";
    const allowedKeys = new Set([
      "PATH",
      "HOME",
      "TMPDIR",
      "TEMP",
      "TMP",
      ...(isWin
        ? ["SYSTEMROOT", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "COMSPEC", "PATHEXT"]
        : [])
    ]);

    const passEnv: Record<string, string> = {};

    for (const [k, v] of Object.entries(process.env)) {
      if (
        v !== undefined &&
        (allowedKeys.has(k.toUpperCase()) || /^FAKE_/i.test(k) || /^BROWNOUT_/i.test(k))
      ) {
        passEnv[k] = v;
      }
    }

    if (options.env) {
      Object.assign(passEnv, options.env);
    }

    const forbiddenSecrets = [
      "BROWNOUT_WEBHOOK_URL",
      "GH_TOKEN",
      "GITHUB_TOKEN",
      "SONAR_TOKEN",
      "GEMINI_API_KEY",
      "BROWNOUT_ANTHROPIC_KEY",
      "ANTHROPIC_API_KEY"
    ];
    for (const sec of forbiddenSecrets) {
      delete passEnv[sec];
      for (const k of Object.keys(passEnv)) {
        if (k.toUpperCase() === sec.toUpperCase()) {
          delete passEnv[k];
        }
      }
    }

    const args = [
      "--prompt",
      `@${taskFilePath}`,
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

    return executeTirionSubagentAttempt({
      command,
      args: finalArgs,
      env: passEnv,
      workDir,
      taskFilePath,
      provider,
      model,
      timeoutSecs,
      limits,
      attempt,
      ledger,
      subagentId: "tirion-migrator",
      subagentName: "Tirion Subagent"
    });
  }
}
