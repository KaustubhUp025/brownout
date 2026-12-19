import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { safeReadFile } from "../util/safePath.js";
import { sanitizeTerminalOutput } from "../util/sanitize.js";
import { DockerSandboxRunner, isDockerAvailable } from "../sandbox/runner.js";

const execFileAsync = promisify(execFile);

export function levenshteinDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      if (a[i - 1] === b[j - 1]) dp[i][j] = dp[i - 1][j - 1];
      else dp[i][j] = 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
    }
  }
  return dp[m][n];
}

export interface LockfileRegeneratorOptions {
  approvedPkgStr: string;
  baseLockfileStr?: string;
  allowTestRegistry?: boolean;
}

export interface LockfileRegenerator {
  regenerate(options: LockfileRegeneratorOptions): Promise<string>;
}

export class DockerLockfileRegenerator implements LockfileRegenerator {
  private runner: DockerSandboxRunner;

  constructor(runner?: DockerSandboxRunner) {
    this.runner = runner ?? new DockerSandboxRunner();
  }

  async regenerate(options: LockfileRegeneratorOptions): Promise<string> {
    if (!(await isDockerAvailable())) {
      throw new Error("sandbox.unavailable: Docker is required to regenerate package-lock.json, but Docker daemon is unavailable.");
    }
    const { approvedPkgStr, baseLockfileStr } = options;
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "brownout-lock-"));

    try {
      const tempPkgPath = path.join(tempDir, "package.json");
      const openFlags =
        fs.constants.O_WRONLY |
        fs.constants.O_CREAT |
        fs.constants.O_EXCL |
        (process.platform === "win32" ? 0 : fs.constants.O_NOFOLLOW);

      const fdPkg = fs.openSync(tempPkgPath, openFlags, 0o600);
      fs.writeFileSync(fdPkg, approvedPkgStr, "utf8");
      fs.closeSync(fdPkg);

      if (baseLockfileStr) {
        const tempLockPath = path.join(tempDir, "package-lock.json");
        const fdLock = fs.openSync(tempLockPath, openFlags, 0o600);
        fs.writeFileSync(fdLock, baseLockfileStr, "utf8");
        fs.closeSync(fdLock);
      }

      const dockerArgs = this.runner.buildDockerArgs({
        mode: "lockfile",
        workDir: tempDir,
        runKey: `lockfile-${Date.now()}`
      });

      try {
        const minimalEnv: Record<string, string> = {
          PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
          HOME: process.env.HOME ?? process.env.USERPROFILE ?? "/tmp"
        };
        if (process.env.TIRION_GOOGLE_KEY) {
          minimalEnv.TIRION_GOOGLE_KEY = process.env.TIRION_GOOGLE_KEY;
        }
        await execFileAsync("docker", dockerArgs, { env: minimalEnv });
      } catch (err: any) {
        const sanitizedErr = sanitizeTerminalOutput(err?.stderr || err?.stdout || err?.message || String(err));
        throw new Error(`npm install failed in sandbox container: ${sanitizedErr}`);
      }

      const tempLockPath = path.join(tempDir, "package-lock.json");
      if (!fs.existsSync(tempLockPath)) {
        throw new Error("npm install completed in sandbox container but package-lock.json was not generated.");
      }

      return safeReadFile(tempLockPath);
    } finally {
      try {
        fs.rmSync(tempDir, { recursive: true, force: true });
      } catch (err: unknown) {
        // tempDir cleanup error handled
      }
    }
  }
}

export interface RegenerateLockfileOptions {
  workDir?: string;
  approvedPkgStr?: string;
  baseLockfileStr?: string;
  allowTestRegistry?: boolean;
  regenerator?: LockfileRegenerator;
}

export async function regenerateLockfile(
  options: RegenerateLockfileOptions
): Promise<string> {
  const { workDir, approvedPkgStr, baseLockfileStr, regenerator } = options;

  let pkgContent = approvedPkgStr;
  if (pkgContent === undefined && workDir) {
    const pkgPath = path.join(workDir, "package.json");
    if (fs.existsSync(pkgPath)) {
      pkgContent = safeReadFile(pkgPath);
    }
  }

  if (!pkgContent) {
    return "";
  }

  const activeRegenerator = regenerator ?? new DockerLockfileRegenerator();
  return activeRegenerator.regenerate({
    approvedPkgStr: pkgContent,
    baseLockfileStr,
    allowTestRegistry: options.allowTestRegistry
  });
}

export interface AuditLockfileResult {
  violations: string[];
}

export function auditLockfile(
  baseLockfileStr: string,
  newLockfileStr: string,
  basePkgStr: string,
  allowTestRegistry = false
): AuditLockfileResult {
  const violations: string[] = [];
  if (!newLockfileStr) return { violations };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let baseLock: any = {};
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let newLock: any = {};
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let basePkg: any = {};

  try {
    baseLock = baseLockfileStr ? JSON.parse(baseLockfileStr) : {};
  } catch (err: unknown) {
    baseLock = {};
  }

  try {
    newLock = JSON.parse(newLockfileStr);
  } catch (err) {
    violations.push(`Failed to parse regenerated lockfile: ${String(err)}`);
    return { violations };
  }

  try {
    basePkg = basePkgStr ? JSON.parse(basePkgStr) : {};
  } catch (err: unknown) {
    basePkg = {};
  }

  const basePackages = baseLock.packages || {};
  const newPackages = newLock.packages || {};

  for (const [pkgPath, pkgInfo] of Object.entries<any>(newPackages)) {
    if (!pkgPath || pkgPath === "") continue;
    const basePkgInfo = basePackages[pkgPath];
    const pkgName = pkgPath.replace(/^node_modules\//, "");

    const resolved = pkgInfo.resolved;
    if (resolved && typeof resolved === "string") {
      const isBaseResolved = basePkgInfo?.resolved === resolved;
      if (!isBaseResolved) {
        const isOfficialRegistry = resolved.startsWith("https://registry.npmjs.org/");
        const isTestAllowed =
          allowTestRegistry &&
          (resolved.startsWith("http://127.0.0.1") ||
            resolved.startsWith("http://localhost") ||
            resolved.startsWith("https://registry.example.com") ||
            resolved.startsWith("https://fake.registry"));

        if (!isOfficialRegistry && !isTestAllowed) {
          violations.push(
            `Lockfile package '${pkgName}' has untrusted resolved URL: '${resolved}'.`
          );
        }
      }
    }

    const integrity = pkgInfo.integrity;
    if (integrity && typeof integrity === "string") {
      const isBaseIntegrity = basePkgInfo?.integrity === integrity;
      if (!isBaseIntegrity) {
        if (!integrity.startsWith("sha512-")) {
          violations.push(
            `Lockfile package '${pkgName}' is missing sha512 integrity (got '${integrity}').`
          );
        }
      }
    }

    if (!basePkgInfo && pkgInfo.hasInstallScript === true) {
      violations.push(`Newly added package '${pkgName}' in lockfile has an install script (hasInstallScript: true).`);
    }
  }

  // Typosquatting check
  const baseDepNames = new Set<string>();
  const depSections = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"];
  for (const sec of depSections) {
    for (const name of Object.keys(basePkg[sec] ?? {})) {
      baseDepNames.add(name);
    }
  }

  const newDepNames = new Set<string>();
  for (const pkgPath of Object.keys(newPackages)) {
    if (!pkgPath || pkgPath === "") continue;
    const pkgName = pkgPath.replace(/^node_modules\//, "");
    if (!basePackages[pkgPath]) {
      newDepNames.add(pkgName);
    }
  }

  for (const newName of newDepNames) {
    if (baseDepNames.has(newName)) continue;
    for (const baseName of baseDepNames) {
      if (newName !== baseName && levenshteinDistance(newName, baseName) <= 2) {
        violations.push(
          `Possible typosquatting: new package '${newName}' is within Levenshtein distance <= 2 of existing dependency '${baseName}'.`
        );
      }
    }
  }

  return { violations };
}
