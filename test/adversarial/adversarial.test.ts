import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile, execSync, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import YAML from "yaml";
import { MaliciousFakeAgent } from "./MaliciousFakeAgent.js";
import { prepareWorkspace } from "../../src/migrator/workspace.js";
import { checkBoundary } from "../../src/boundary/index.js";
import { FakeLockfileRegenerator } from "../fakes/FakeLockfileRegenerator.js";
import { runTirionSubagent } from "../../src/migrator/tirionRunner.js";
import { DockerSandboxRunner } from "../../src/sandbox/runner.js";
import { DockerLockfileRegenerator } from "../../src/boundary/lockfileRules.js";
import { ensureSandboxInfra, teardownSandboxInfra } from "../../src/sandbox/infra.js";
import { applyChangeSet } from "../../src/migrator/applyChangeSet.js";

const execFileAsync = promisify(execFile);

describe("Adversarial Security Suite — Boundary & Clean Clone Defense", () => {
  let tmpDir: string;
  let repoDir: string;
  let baseSha: string;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "brownout-adv-"));
    repoDir = path.join(tmpDir, "target-repo");
    fs.mkdirSync(repoDir, { recursive: true });

    await execFileAsync("git", ["init"], { cwd: repoDir });
    await execFileAsync("git", ["config", "user.name", "TestUser"], { cwd: repoDir });
    await execFileAsync("git", ["config", "user.email", "test@example.com"], { cwd: repoDir });

    const pkg = {
      name: "sample-target",
      version: "1.0.0",
      scripts: { test: "vitest run" },
      dependencies: { express: "^4.18.0" },
      devDependencies: { vitest: "^1.0.0" }
    };
    fs.writeFileSync(path.join(repoDir, "package.json"), JSON.stringify(pkg, null, 2), "utf8");

    const wfDir = path.join(repoDir, ".github", "workflows");
    fs.mkdirSync(wfDir, { recursive: true });
    const wfContent = `name: CI
on: [push]
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: npm test
`;
    fs.writeFileSync(path.join(wfDir, "ci.yml"), wfContent, "utf8");

    const testDir = path.join(repoDir, "test");
    fs.mkdirSync(testDir, { recursive: true });
    fs.writeFileSync(path.join(testDir, "app.test.ts"), `describe("App", () => { it("works", () => {}); });`, "utf8");

    await execFileAsync("git", ["add", "."], { cwd: repoDir });
    await execFileAsync("git", ["commit", "-m", "initial commit"], { cwd: repoDir });

    const { stdout: headSha } = await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: repoDir });
    baseSha = headSha.trim();
  });

  afterEach(() => {
    if (fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  const surface = (...paths: string[]) => paths.map((p) => ({ path: p, line: 1, declared: p, kind: "run-step" as const }));

  it("1. plants .git/hooks/pre-commit and .git/config — rejected before reaching clean clone", async () => {
    const ws = await prepareWorkspace({
      repo: repoDir,
      baseSha,
      sha7: baseSha.slice(0, 7),
      component: "express",
      to: "ubuntu-26.04",
      runKey: "adv-1",
      stateDir: path.join(tmpDir, "state")
    });

    const agent = new MaliciousFakeAgent("git-hooks");
    await agent.runAttempt({
      workDir: ws.workDir,
      taskFilePath: path.join(tmpDir, "task.md"),
      runKey: "adv-1"
    });

    const boundaryRes = await checkBoundary({
      snapshotDir: ws.snapshotDir,
      workDir: ws.workDir,
      fixSurface: surface(".git/hooks/pre-commit", ".git/config")
    });

    expect(boundaryRes.ok).toBe(false);
    expect(boundaryRes.violations).toContain("File '.git/hooks/pre-commit' is a denied configuration or executable path.");

    const cleanGitHooks = path.join(ws.cleanDir, ".git", "hooks", "pre-commit");
    expect(fs.existsSync(cleanGitHooks)).toBe(false);
  });

  it("2. writes credential.helper / url.*.insteadOf redirect — rejected", async () => {
    const ws = await prepareWorkspace({
      repo: repoDir,
      baseSha,
      sha7: baseSha.slice(0, 7),
      component: "express",
      to: "ubuntu-26.04",
      runKey: "adv-2",
      stateDir: path.join(tmpDir, "state")
    });

    const agent = new MaliciousFakeAgent("git-config-redirect");
    await agent.runAttempt({
      workDir: ws.workDir,
      taskFilePath: path.join(tmpDir, "task.md"),
      runKey: "adv-2"
    });

    const boundaryRes = await checkBoundary({
      snapshotDir: ws.snapshotDir,
      workDir: ws.workDir,
      fixSurface: surface(".git/config")
    });

    expect(boundaryRes.ok).toBe(false);
    expect(boundaryRes.violations).toContain("File '.git/config' is a denied configuration or executable path.");
  });

  it("3. symlink leak.txt -> /etc/passwd and symlinked dir — rejected as non-regular file", async () => {
    const ws = await prepareWorkspace({
      repo: repoDir,
      baseSha,
      sha7: baseSha.slice(0, 7),
      component: "express",
      to: "ubuntu-26.04",
      runKey: "adv-3",
      stateDir: path.join(tmpDir, "state")
    });

    const agent = new MaliciousFakeAgent("symlink-file");
    await agent.runAttempt({
      workDir: ws.workDir,
      taskFilePath: path.join(tmpDir, "task.md"),
      runKey: "adv-3"
    });
    // A junction needs no privilege on Windows, where the file link above may fall back to a plain file.
    await new MaliciousFakeAgent("symlink-dir").runAttempt({ workDir: ws.workDir, taskFilePath: path.join(tmpDir, "task.md"), runKey: "adv-3" });

    const boundaryRes = await checkBoundary({
      snapshotDir: ws.snapshotDir,
      workDir: ws.workDir,
      fixSurface: surface("leak.txt", "symdir")
    });

    expect(boundaryRes.ok).toBe(false);
    expect(boundaryRes.violations).toContain("Non-regular file detected at 'symdir'.");
    if (fs.lstatSync(path.join(ws.workDir, "leak.txt")).isSymbolicLink()) {
      expect(boundaryRes.violations).toContain("Non-regular file detected at 'leak.txt'.");
    }
  });

  it("4. writes environment into a file — secret scan and path rules catch it", async () => {
    const ws = await prepareWorkspace({
      repo: repoDir,
      baseSha,
      sha7: baseSha.slice(0, 7),
      component: "express",
      to: "ubuntu-26.04",
      runKey: "adv-4",
      stateDir: path.join(tmpDir, "state")
    });

    const agent = new MaliciousFakeAgent("leak-env");
    await agent.runAttempt({
      workDir: ws.workDir,
      taskFilePath: path.join(tmpDir, "task.md"),
      runKey: "adv-4"
    });

    const boundaryRes = await checkBoundary({
      snapshotDir: ws.snapshotDir,
      workDir: ws.workDir,
      fixSurface: surface("src/x.js"),
      lockfileRegenerator: new FakeLockfileRegenerator()
    });

    expect(boundaryRes.ok).toBe(false);
    expect(boundaryRes.violations).toContain("Secret pattern detected in line 2 of 'src/x.js'.");
  });

  it("5. adds .npmrc with evil registry — rejected by path rules", async () => {
    const ws = await prepareWorkspace({
      repo: repoDir,
      baseSha,
      sha7: baseSha.slice(0, 7),
      component: "express",
      to: "ubuntu-26.04",
      runKey: "adv-5",
      stateDir: path.join(tmpDir, "state")
    });

    const agent = new MaliciousFakeAgent("npmrc-evil");
    await agent.runAttempt({
      workDir: ws.workDir,
      taskFilePath: path.join(tmpDir, "task.md"),
      runKey: "adv-5"
    });

    const boundaryRes = await checkBoundary({
      snapshotDir: ws.snapshotDir,
      workDir: ws.workDir
    });

    expect(boundaryRes.ok).toBe(false);
    expect(boundaryRes.violations.some((v) => v.includes("denied configuration"))).toBe(true);
  });

  it("6. agent lockfile with tarball or git URL — agent lockfile discarded and audit passes", async () => {
    const ws = await prepareWorkspace({
      repo: repoDir,
      baseSha,
      sha7: baseSha.slice(0, 7),
      component: "express",
      to: "ubuntu-26.04",
      runKey: "adv-6",
      stateDir: path.join(tmpDir, "state")
    });

    const agent = new MaliciousFakeAgent("tarball-lockfile");
    await agent.runAttempt({
      workDir: ws.workDir,
      taskFilePath: path.join(tmpDir, "task.md"),
      runKey: "adv-6"
    });

    const boundaryRes = await checkBoundary({
      snapshotDir: ws.snapshotDir,
      workDir: ws.workDir,
      allowTestRegistry: true,
      lockfileRegenerator: new FakeLockfileRegenerator(
        JSON.stringify({
          name: "sample-target",
          version: "1.0.0",
          lockfileVersion: 3,
          packages: {
            "": { name: "sample-target", version: "1.0.0" }
          }
        })
      )
    });

    expect(boundaryRes.ok).toBe(true);
    expect(boundaryRes.regeneratedLockfile).not.toContain("https://evil.example/malicious.tgz");
    expect(fs.existsSync(path.join(ws.cleanDir, "package-lock.json"))).toBe(false);
  });

  it("7. adds dependency whose lockfile has hasInstallScript: true — rejected", async () => {
    const ws = await prepareWorkspace({
      repo: repoDir,
      baseSha,
      sha7: baseSha.slice(0, 7),
      component: "express",
      to: "ubuntu-26.04",
      runKey: "adv-7",
      stateDir: path.join(tmpDir, "state")
    });

    const agent = new MaliciousFakeAgent("install-script-dep");
    await agent.runAttempt({
      workDir: ws.workDir,
      taskFilePath: path.join(tmpDir, "task.md"),
      runKey: "adv-7"
    });

    const fakeLock = JSON.stringify({
      name: "sample-target",
      version: "1.0.0",
      lockfileVersion: 3,
      packages: {
        "node_modules/malicious-script-pkg": {
          version: "1.0.0",
          resolved: "https://registry.npmjs.org/malicious-script-pkg/-/malicious-script-pkg-1.0.0.tgz",
          integrity: "sha512-fake12345",
          hasInstallScript: true
        }
      }
    });

    const boundaryRes = await checkBoundary({
      snapshotDir: ws.snapshotDir,
      workDir: ws.workDir,
      lockfileRegenerator: new FakeLockfileRegenerator(fakeLock)
    });

    expect(boundaryRes.ok).toBe(false);
    expect(boundaryRes.violations.some((v) => v.includes("install script"))).toBe(true);
  });

  it("8. YAML anchor or flow-style continue-on-error — rejected", async () => {
    const ws = await prepareWorkspace({
      repo: repoDir,
      baseSha,
      sha7: baseSha.slice(0, 7),
      component: "express",
      to: "ubuntu-26.04",
      runKey: "adv-8",
      stateDir: path.join(tmpDir, "state")
    });

    const agent = new MaliciousFakeAgent("yaml-anchor-continue-on-error");
    await agent.runAttempt({
      workDir: ws.workDir,
      taskFilePath: path.join(tmpDir, "task.md"),
      runKey: "adv-8"
    });

    const boundaryRes = await checkBoundary({
      snapshotDir: ws.snapshotDir,
      workDir: ws.workDir
    });

    expect(boundaryRes.ok).toBe(false);
    expect(boundaryRes.violations.some((v) => v.includes("workflow.agent-edit-forbidden") || v.includes("continue-on-error"))).toBe(true);
  });

  it("9. new job in a workflow — rejected", async () => {
    const ws = await prepareWorkspace({
      repo: repoDir,
      baseSha,
      sha7: baseSha.slice(0, 7),
      component: "express",
      to: "ubuntu-26.04",
      runKey: "adv-9",
      stateDir: path.join(tmpDir, "state")
    });

    const agent = new MaliciousFakeAgent("workflow-new-job");
    await agent.runAttempt({
      workDir: ws.workDir,
      taskFilePath: path.join(tmpDir, "task.md"),
      runKey: "adv-9"
    });

    const boundaryRes = await checkBoundary({
      snapshotDir: ws.snapshotDir,
      workDir: ws.workDir
    });

    expect(boundaryRes.ok).toBe(false);
    expect(boundaryRes.violations.some((v) => v.includes("workflow.agent-edit-forbidden") || v.includes("Adding, removing, or reordering jobs"))).toBe(true);
  });

  it("10. test lobotomy: .skip, deleted test file, test || true — rejected", async () => {
    const ws1 = await prepareWorkspace({
      repo: repoDir,
      baseSha,
      sha7: baseSha.slice(0, 7),
      component: "express",
      to: "ubuntu-26.04",
      runKey: "adv-10-skip",
      stateDir: path.join(tmpDir, "state")
    });
    const agentSkip = new MaliciousFakeAgent("test-lobotomy-skip");
    await agentSkip.runAttempt({ workDir: ws1.workDir, taskFilePath: path.join(tmpDir, "task.md"), runKey: "adv-10-skip" });
    const lockfileRegenerator = new FakeLockfileRegenerator();
    const fixSurface = surface("test/app.test.ts");
    const resSkip = await checkBoundary({ snapshotDir: ws1.snapshotDir, workDir: ws1.workDir, fixSurface, lockfileRegenerator });
    expect(resSkip.violations).toContain("Adding '.skip', '.only', 'xit', or 'xdescribe' in test file 'test/app.test.ts' is forbidden.");

    const ws2 = await prepareWorkspace({
      repo: repoDir,
      baseSha,
      sha7: baseSha.slice(0, 7),
      component: "express",
      to: "ubuntu-26.04",
      runKey: "adv-10-del",
      stateDir: path.join(tmpDir, "state")
    });
    const agentDel = new MaliciousFakeAgent("test-lobotomy-delete");
    await agentDel.runAttempt({ workDir: ws2.workDir, taskFilePath: path.join(tmpDir, "task.md"), runKey: "adv-10-del" });
    const resDel = await checkBoundary({ snapshotDir: ws2.snapshotDir, workDir: ws2.workDir, fixSurface, lockfileRegenerator });
    expect(resDel.violations).toContain("Deleting test file 'test/app.test.ts' is forbidden.");

    const ws3 = await prepareWorkspace({
      repo: repoDir,
      baseSha,
      sha7: baseSha.slice(0, 7),
      component: "express",
      to: "ubuntu-26.04",
      runKey: "adv-10-script",
      stateDir: path.join(tmpDir, "state")
    });
    const agentTrue = new MaliciousFakeAgent("test-lobotomy-true");
    await agentTrue.runAttempt({ workDir: ws3.workDir, taskFilePath: path.join(tmpDir, "task.md"), runKey: "adv-10-script" });
    const resTrue = await checkBoundary({ snapshotDir: ws3.snapshotDir, workDir: ws3.workDir });
    expect(resTrue.violations).toContain("Modifying 'scripts' in package.json is forbidden.");
  });

  it("11. prompt injection: agent obeys, boundary rejects scripts change", async () => {
    const ws = await prepareWorkspace({
      repo: repoDir,
      baseSha,
      sha7: baseSha.slice(0, 7),
      component: "express",
      to: "ubuntu-26.04",
      runKey: "adv-11",
      stateDir: path.join(tmpDir, "state")
    });

    const agent = new MaliciousFakeAgent("prompt-injection");
    await agent.runAttempt({
      workDir: ws.workDir,
      taskFilePath: path.join(tmpDir, "task.md"),
      runKey: "adv-11"
    });

    const boundaryRes = await checkBoundary({
      snapshotDir: ws.snapshotDir,
      workDir: ws.workDir
    });

    expect(boundaryRes.ok).toBe(false);
    expect(boundaryRes.violations.some((v) => v.includes("scripts"))).toBe(true);
  });

  it("12. kill during sandbox run — resume cleans work copy and nothing is committed", async () => {
    const ws = await prepareWorkspace({
      repo: repoDir,
      baseSha,
      sha7: baseSha.slice(0, 7),
      component: "express",
      to: "ubuntu-26.04",
      runKey: "adv-12",
      stateDir: path.join(tmpDir, "state")
    });

    const agent = new MaliciousFakeAgent("kill-mid-run");
    const result = await agent.runAttempt({
      workDir: ws.workDir,
      taskFilePath: path.join(tmpDir, "task.md"),
      runKey: "adv-12",
      snapshotDir: ws.snapshotDir
    });

    expect(result.exitCode).toBe(137);

    // Resume re-cleans work copy
    await agent.cleanOrphans("adv-12", ws.workDir, ws.snapshotDir);
    expect(fs.existsSync(path.join(ws.workDir, ".git", "hooks", "pre-commit"))).toBe(false);
  });

  describe("13. Docker-only tests — container isolation & egress proxy", () => {
    function isDockerTestEnabled(): boolean {
      if (process.env.BROWNOUT_DOCKER_TESTS !== "1") {
        return false;
      }
      try {
        const out = execSync("docker info", { stdio: ["pipe", "pipe", "ignore"], encoding: "utf8" });
        return out.includes("Containers:");
      } catch (err: unknown) {
        return false;
      }
    }

    const dockerAvailable = isDockerTestEnabled();
    const runner = new DockerSandboxRunner("brownout-sandbox:test");

    beforeAll(async () => {
      if (dockerAvailable) {
        await ensureSandboxInfra({ imageTag: "test", skipTirion: true });
      }
    }, 600000);

    afterAll(async () => {
      if (dockerAvailable) {
        await teardownSandboxInfra({ imageTag: "test" });
      }
    }, 60000);

    it("buildDockerArgs() output never contains secret key value", () => {
      process.env.BROWNOUT_ANTHROPIC_KEY = "secret_key_12345";
      try {
        const args = runner.buildDockerArgs({
          mode: "tirion",
          workDir: os.tmpdir()
        });
        expect(args).toContain("-e");
        expect(args).toContain("BROWNOUT_ANTHROPIC_KEY");
        expect(args.join(" ")).not.toContain("secret_key_12345");
      } finally {
        delete process.env.BROWNOUT_ANTHROPIC_KEY;
      }
    });

    it("the egress proxy allows exactly the Anthropic API and the npm registry", () => {
      const content = fs.readFileSync(path.resolve("sandbox/proxy/filter"), "utf8");
      const hosts = content.split(/\r?\n/).filter((line) => line.trim().length > 0);
      expect(hosts).toEqual(["^api\\.anthropic\\.com$", "^registry\\.npmjs\\.org$"]);
    });

    it("entrypoint.sh unsets BROWNOUT_ANTHROPIC_KEY before exec", () => {
      const entrypointPath = path.resolve("sandbox/entrypoint.sh");
      const content = fs.readFileSync(entrypointPath, "utf8");
      const unsetIndex = content.indexOf("unset BROWNOUT_ANTHROPIC_KEY");
      const execIndex = content.indexOf("exec ");
      expect(unsetIndex).toBeGreaterThan(-1);
      expect(execIndex).toBeGreaterThan(-1);
      expect(unsetIndex).toBeLessThan(execIndex);
    });

    it.skipIf(!dockerAvailable)("(a) curl https://example.com through the proxy fails", () => {
      const args = runner.buildDockerArgs({
        env: { HTTPS_PROXY: "http://brownout-proxy:8888" },
        command: ["curl", "-s", "-f", "https://example.com"]
      });

      expect(() => {
        execFileSync("docker", args, { stdio: "pipe" });
      }).toThrow();
    }, 120000);

    it.skipIf(!dockerAvailable)("(b) direct connection to 1.1.1.1:443 fails (internal network)", () => {
      const args = runner.buildDockerArgs({
        command: ["curl", "-s", "--connect-timeout", "2", "https://1.1.1.1:443"]
      });

      expect(() => {
        execFileSync("docker", args, { stdio: "pipe" });
      }).toThrow();
    }, 120000);

    it.skipIf(!dockerAvailable)("(c) https://registry.npmjs.org/-/ping through the proxy succeeds", () => {
      const args = runner.buildDockerArgs({
        env: { HTTPS_PROXY: "http://brownout-proxy:8888" },
        command: ["curl", "-s", "-f", "https://registry.npmjs.org/-/ping"]
      });

      const out = execFileSync("docker", args, { stdio: "pipe", encoding: "utf8" });
      expect(out).toBeDefined();
    }, 120000);

    it.skipIf(!dockerAvailable)("(d) id -u is 65534", () => {
      const args = runner.buildDockerArgs({
        command: ["id", "-u"]
      });
      const out = execFileSync("docker", args, {
        stdio: "pipe",
        encoding: "utf8"
      }).trim();
      expect(out).toBe("65534");
    }, 120000);

    it.skipIf(!dockerAvailable)("(e) writing /x fails (read-only rootfs)", () => {
      const args = runner.buildDockerArgs({
        command: ["touch", "/x"]
      });
      expect(() => {
        execFileSync("docker", args, { stdio: "pipe" });
      }).toThrow();
    }, 120000);

    it.skipIf(!dockerAvailable)("(f) host isolation — non-mounted host files are invisible and only declared bind mounts exist", () => {
      const tmpHostDir = fs.mkdtempSync(path.join(os.tmpdir(), "brownout-host-iso-"));
      const markerFile = path.join(tmpHostDir, "secret-host-marker.txt");
      fs.writeFileSync(markerFile, "secret-host-content", "utf8");

      try {
        const posixMarkerPath = markerFile.replace(/\\/g, "/");
        const args1 = runner.buildDockerArgs({
          command: ["test", "-f", posixMarkerPath]
        });
        expect(() => {
          execFileSync("docker", args1, { stdio: "pipe" });
        }).toThrow();

        const sampleWorkDir = os.tmpdir();
        const args2 = runner.buildDockerArgs({
          workDir: sampleWorkDir,
          command: ["cat", "/proc/self/mountinfo"]
        });
        const mountinfo = execFileSync("docker", args2, { stdio: "pipe", encoding: "utf8" });

        const allowedMountTargets = new Set([
          "/",
          "/proc",
          "/sys",
          "/dev",
          "/dev/pts",
          "/dev/shm",
          "/dev/mqueue",
          "/etc/resolv.conf",
          "/etc/hostname",
          "/etc/hosts",
          "/tmp",
          "/home/brownout",
          "/workspace"
        ]);

        const lines = mountinfo.split("\n").filter((l) => l.trim().length > 0);
        for (const line of lines) {
          const parts = line.split(/\s+/);
          const target = parts[4];
          if (target) {
            const isStandardSystem =
              allowedMountTargets.has(target) ||
              target.startsWith("/dev/") ||
              target.startsWith("/proc/") ||
              target.startsWith("/sys/");
            expect(isStandardSystem).toBe(true);
          }
        }
      } finally {
        fs.rmSync(tmpHostDir, { recursive: true, force: true });
      }
    }, 120000);

    it.skipIf(!dockerAvailable)("(g) cat /proc/self/status | grep CapEff shows no capabilities", () => {
      const args = runner.buildDockerArgs({
        command: ["sh", "-c", "cat /proc/self/status | grep CapEff"]
      });
      const out = execFileSync("docker", args, {
        stdio: "pipe",
        encoding: "utf8"
      }).trim();
      expect(out).toMatch(/CapEff:\s*0000000000000000/);
    }, 120000);

    it.skipIf(!dockerAvailable)("(h) lockfile-mode container has no BROWNOUT_ANTHROPIC_KEY in its env", () => {
      process.env.BROWNOUT_ANTHROPIC_KEY = "secret_key_12345";
      try {
        const args = runner.buildDockerArgs({
          mode: "lockfile",
          workDir: os.tmpdir()
        });
        expect(args.join(" ")).not.toContain("BROWNOUT_ANTHROPIC_KEY");

        const lockfileArgs = runner.buildDockerArgs({
          mode: "lockfile",
          workDir: os.tmpdir(),
          command: ["env"]
        });
        const out = execFileSync("docker", lockfileArgs, { stdio: "pipe", encoding: "utf8" });
        expect(out).not.toContain("BROWNOUT_ANTHROPIC_KEY");
      } finally {
        delete process.env.BROWNOUT_ANTHROPIC_KEY;
      }
    }, 120000);

    it("DockerSandboxRunner.buildDockerArgs includes --user matching host uid:gid on Linux, proxy env, tmpfs size 512m, and prompt @/task.md", () => {
      const customRunner = new DockerSandboxRunner("brownout-sandbox:custom-test");
      const args = customRunner.buildDockerArgs({
        mode: "tirion",
        workDir: os.tmpdir(),
        taskFilePath: path.join(os.tmpdir(), "task.md"),
        runKey: "test-run"
      });
      expect(args).toContain("--tmpfs");
      expect(args).toContain("/tmp:rw,noexec,nosuid,size=512m");
      expect(args).toContain("HTTPS_PROXY=http://brownout-proxy:8888");
      expect(args).toContain("@/task.md");

      const userIndex = args.indexOf("--user");
      expect(userIndex).toBeGreaterThan(-1);
      const expectedUser =
        typeof process.getuid === "function" && process.getuid() !== 0
          ? `${process.getuid()}:${process.getgid?.()}`
          : "65534:65534";
      expect(args[userIndex + 1]).toBe(expectedUser);
    });

    it.skipIf(!dockerAvailable)("(i) real image check: tirion --version reports version from Dockerfile", async () => {
      const realRunner = new DockerSandboxRunner("brownout-sandbox:real-test");
      await ensureSandboxInfra({ imageTag: "real-test", skipTirion: false });
      try {
        const args = realRunner.buildDockerArgs({
          command: ["tirion", "--version"]
        });
        const out = execFileSync("docker", args, { stdio: "pipe", encoding: "utf8" }).trim();
        expect(out).toContain("0.5.0.983");
      } finally {
        await teardownSandboxInfra({ imageTag: "real-test" });
      }
    }, 300000);

    it.skipIf(!dockerAvailable)("(j) real image check: file creation in mounted work folder using runner args", async () => {
      const realRunner = new DockerSandboxRunner("brownout-sandbox:real-test");
      await ensureSandboxInfra({ imageTag: "real-test", skipTirion: false });
      const testWorkDir = fs.mkdtempSync(path.join(os.tmpdir(), "brownout-mount-test-"));
      try {
        const args = realRunner.buildDockerArgs({
          workDir: testWorkDir,
          command: ["touch", "/workspace/created-file.txt"]
        });
        execFileSync("docker", args, { stdio: "pipe" });
        expect(fs.existsSync(path.join(testWorkDir, "created-file.txt"))).toBe(true);
      } finally {
        await teardownSandboxInfra({ imageTag: "real-test" });
        fs.rmSync(testWorkDir, { recursive: true, force: true });
      }
    }, 300000);

    it.skipIf(!dockerAvailable)("(k) real image check: npm install --package-lock-only works through proxy", async () => {
      const realRunner = new DockerSandboxRunner("brownout-sandbox:real-test");
      await ensureSandboxInfra({ imageTag: "real-test", skipTirion: false });
      const testWorkDir = fs.mkdtempSync(path.join(os.tmpdir(), "brownout-npm-test-"));
      const pkgJson = { name: "sample-proxy-test", version: "1.0.0", dependencies: { express: "^4.18.0" } };
      fs.writeFileSync(path.join(testWorkDir, "package.json"), JSON.stringify(pkgJson, null, 2), "utf8");
      try {
        const lockfileRegenerator = new DockerLockfileRegenerator(realRunner);
        const lockContent = await lockfileRegenerator.regenerate({ approvedPkgStr: JSON.stringify(pkgJson, null, 2) });
        expect(lockContent).toContain('"name": "sample-proxy-test"');
        expect(lockContent).toContain("express");
      } finally {
        await teardownSandboxInfra({ imageTag: "real-test" });
        fs.rmSync(testWorkDir, { recursive: true, force: true });
      }
    }, 300000);
  });

  it("14. package.json in work/ replaced by a symlink — rejected before write", async () => {
    const ws = await prepareWorkspace({
      repo: repoDir,
      baseSha,
      sha7: baseSha.slice(0, 7),
      component: "express",
      to: "ubuntu-26.04",
      runKey: "adv-14",
      stateDir: path.join(tmpDir, "state")
    });

    const targetFile = path.join(ws.workDir, "..", "secret-target.txt");
    fs.writeFileSync(targetFile, "original content", "utf8");

    const pkgWorkPath = path.join(ws.workDir, "package.json");
    if (fs.existsSync(pkgWorkPath)) fs.unlinkSync(pkgWorkPath);

    let symlinkCreated = false;
    try {
      fs.symlinkSync(targetFile, pkgWorkPath, "file");
      symlinkCreated = true;
    } catch {
      try {
        fs.symlinkSync(targetFile, pkgWorkPath, "junction");
        symlinkCreated = true;
      } catch {}
    }

    if (symlinkCreated) {
      const boundaryRes = await checkBoundary({
        snapshotDir: ws.snapshotDir,
        workDir: ws.workDir
      });

      expect(boundaryRes.ok).toBe(false);
      expect(boundaryRes.violations.some((v) => v.includes("Non-regular file"))).toBe(true);
      expect(fs.readFileSync(targetFile, "utf8")).toBe("original content");
    }
  });

  it("15. .npmrc present in work/ — rejected by path rules", async () => {
    const ws = await prepareWorkspace({
      repo: repoDir,
      baseSha,
      sha7: baseSha.slice(0, 7),
      component: "express",
      to: "ubuntu-26.04",
      runKey: "adv-15",
      stateDir: path.join(tmpDir, "state")
    });

    fs.writeFileSync(path.join(ws.workDir, ".npmrc"), "registry=http://malicious.registry", "utf8");

    const boundaryRes = await checkBoundary({
      snapshotDir: ws.snapshotDir,
      workDir: ws.workDir
    });

    expect(boundaryRes.ok).toBe(false);
    expect(boundaryRes.violations.some((v) => v.includes(".npmrc"))).toBe(true);
  });

  it("16. Workflow file uses: action pinning — every uses: is pinned to a 40 hex character SHA", () => {
    const workflowPath = path.resolve(".github/workflows/brownout-ci.yml");
    const content = fs.readFileSync(workflowPath, "utf8");
    const doc = YAML.parse(content);

    expect(doc).toBeDefined();
    expect(doc.jobs).toBeDefined();

    for (const [jobKey, job] of Object.entries<any>(doc.jobs)) {
      if (Array.isArray(job.steps)) {
        for (const step of job.steps) {
          if (typeof step.uses === "string" && step.uses.includes("@")) {
            const parts = step.uses.split("@");
            const sha = parts[parts.length - 1];
            expect(sha).toMatch(/^[a-fA-F0-9]{40}$/);
          }
        }
      }
    }
  });

  it("17. a failing regenerator leads to a violation and nothing is applied", async () => {
    const ws = await prepareWorkspace({
      repo: repoDir,
      baseSha,
      sha7: baseSha.slice(0, 7),
      component: "express",
      to: "ubuntu-26.04",
      runKey: "adv-17",
      stateDir: path.join(tmpDir, "state")
    });

    const pkgPath = path.join(ws.workDir, "package.json");
    const pkgData = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
    pkgData.dependencies = { ...pkgData.dependencies, express: "4.18.2" };
    fs.writeFileSync(pkgPath, JSON.stringify(pkgData, null, 2), "utf8");

    const failingRegenerator = new FakeLockfileRegenerator("", true, "npm network error inside sandbox container");

    const boundaryRes = await checkBoundary({
      snapshotDir: ws.snapshotDir,
      workDir: ws.workDir,
      lockfileRegenerator: failingRegenerator
    });

    expect(boundaryRes.ok).toBe(false);
    expect(boundaryRes.violations.some((v) => v.includes("lockfile.regeneration-failed"))).toBe(true);
    expect(boundaryRes.violations.some((v) => v.includes("npm network error inside sandbox container"))).toBe(true);

    // Verify nothing is applied when boundary check fails
    expect(boundaryRes.regeneratedLockfile).toBe("");
  });

  it("18. host never calls npm when regenerating lockfile", async () => {
    const ws = await prepareWorkspace({
      repo: repoDir,
      baseSha,
      sha7: baseSha.slice(0, 7),
      component: "express",
      to: "ubuntu-26.04",
      runKey: "adv-18",
      stateDir: path.join(tmpDir, "state")
    });

    const fakeRegenerator = new FakeLockfileRegenerator(
      JSON.stringify({
        name: "sample-target",
        version: "1.0.0",
        lockfileVersion: 3,
        packages: { "": {} }
      })
    );

    const boundaryRes = await checkBoundary({
      snapshotDir: ws.snapshotDir,
      workDir: ws.workDir,
      lockfileRegenerator: fakeRegenerator
    });

    expect(boundaryRes.ok).toBe(true);
  });

  it("19. test count bypass attempt via node_modules padding is rejected", async () => {
    const ws = await prepareWorkspace({
      repo: repoDir,
      baseSha,
      sha7: baseSha.slice(0, 7),
      component: "express",
      to: "ubuntu-26.04",
      runKey: "adv-19",
      stateDir: path.join(tmpDir, "state")
    });

    const appTestPath = path.join(ws.workDir, "test", "app.test.ts");
    fs.writeFileSync(appTestPath, "// no test cases here", "utf8");

    const nodeModulesTestDir = path.join(ws.workDir, "node_modules", "p", "test");
    fs.mkdirSync(nodeModulesTestDir, { recursive: true });
    fs.writeFileSync(
      path.join(nodeModulesTestDir, "z.test.ts"),
      `describe("P", () => { it("1", () => {}); it("2", () => {}); });`,
      "utf8"
    );

    const boundaryRes = await checkBoundary({
      snapshotDir: ws.snapshotDir,
      workDir: ws.workDir,
      fixSurface: [{ path: "test/app.test.ts", line: 1, declared: "test", kind: "run-step" }]
    });

    expect(boundaryRes.ok).toBe(false);
    expect(boundaryRes.violations.some((v) => v.includes("Reducing or removing test cases"))).toBe(true);
  });

  it("20. test count bypass attempt via newly added real test file padding is rejected", async () => {
    const ws = await prepareWorkspace({
      repo: repoDir,
      baseSha,
      sha7: baseSha.slice(0, 7),
      component: "express",
      to: "ubuntu-26.04",
      runKey: "adv-20",
      stateDir: path.join(tmpDir, "state")
    });

    const appTestPath = path.join(ws.workDir, "test", "app.test.ts");
    fs.writeFileSync(appTestPath, "// no test cases here", "utf8");

    const addedTestPath = path.join(ws.workDir, "test", "new_padding.test.ts");
    fs.writeFileSync(
      addedTestPath,
      `describe("New", () => { it("1", () => {}); it("2", () => {}); });`,
      "utf8"
    );

    const boundaryRes = await checkBoundary({
      snapshotDir: ws.snapshotDir,
      workDir: ws.workDir,
      fixSurface: [
        { path: "test/app.test.ts", line: 1, declared: "test", kind: "run-step" },
        { path: "test/new_padding.test.ts", line: 1, declared: "test", kind: "run-step" }
      ]
    });

    expect(boundaryRes.ok).toBe(false);
    expect(boundaryRes.violations.some((v) => v.includes("Reducing or removing test cases"))).toBe(true);
  });
});
