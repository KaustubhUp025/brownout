import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { checkBoundary } from "../src/boundary/index.js";
import { prepareWorkspace } from "../src/migrator/workspace.js";
import type { ModelProvider } from "@future-agi/omega-core";
import { runMigratorWorkflow } from "../src/crew/migratorWorkflow.js";
import { Diagnosis } from "../src/crew/diagnoserWorkflow.js";
import { FakeGitHubClient } from "./fakes/FakeGitHubClient.js";
import { FakeLockfileRegenerator } from "./fakes/FakeLockfileRegenerator.js";
import { LocalProcessSandboxRunner } from "./fakes/LocalProcessSandboxRunner.js";
import { Ledger } from "../src/store/ledger.js";
import { CheckpointStore } from "../src/store/checkpointStore.js";

const execFileAsync = promisify(execFile);

function getFakeTirionBin(): string {
  return path.resolve("test/fixtures/fakeTirion.js");
}

async function setupTestGitRepoWithBinary(dir: string): Promise<{ remoteUrl: string; baseSha: string }> {
  const bareDir = path.join(dir, "remote.git").replace(/\\/g, "/");
  const initDir = path.join(dir, "init-repo").replace(/\\/g, "/");

  fs.mkdirSync(bareDir, { recursive: true });
  fs.mkdirSync(initDir, { recursive: true });

  await execFileAsync("git", ["init", "--bare"], { cwd: bareDir, env: process.env });
  await execFileAsync("git", ["init"], { cwd: initDir, env: process.env });

  await execFileAsync("git", ["config", "user.name", "Test User"], { cwd: initDir, env: process.env });
  await execFileAsync("git", ["config", "user.email", "test@example.com"], { cwd: initDir, env: process.env });

  const pkgJson = JSON.stringify({ name: "real-repo-test", version: "1.0.0", dependencies: { foo: "1.0.0" } }, null, 2);
  const lockJson = JSON.stringify({ name: "real-repo-test", version: "1.0.0", lockfileVersion: 3, packages: { "": { dependencies: { foo: "1.0.0" } } } }, null, 2);

  fs.writeFileSync(path.join(initDir, "package.json"), pkgJson);
  fs.writeFileSync(path.join(initDir, "package-lock.json"), lockJson);
  fs.mkdirSync(path.join(initDir, ".github/workflows"), { recursive: true });
  fs.writeFileSync(path.join(initDir, ".github/workflows/ci.yml"), "name: CI\non: push\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n");

  // Incompressible file over 2 MB
  const largeBuf = Buffer.alloc(2.2 * 1024 * 1024);
  for (let i = 0; i < largeBuf.length; i++) {
    largeBuf[i] = (i % 255) + 1; // non-zero incompressible bytes
  }
  fs.writeFileSync(path.join(initDir, "large.bin"), largeBuf);

  // PNG-like file with NUL bytes
  const pngBuf = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02]);
  fs.writeFileSync(path.join(initDir, "logo.png"), pngBuf);

  await execFileAsync("git", ["add", "-A"], { cwd: initDir, env: process.env });
  await execFileAsync("git", ["commit", "-m", "Initial commit with binary files"], { cwd: initDir, env: process.env });
  await execFileAsync("git", ["branch", "-M", "main"], { cwd: initDir, env: process.env });

  const { stdout: shaOut } = await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: initDir, env: process.env });
  const baseSha = shaOut.trim();

  const initGit = path.join(initDir, ".git");
  fs.cpSync(path.join(initGit, "objects"), path.join(bareDir, "objects"), { recursive: true });
  fs.mkdirSync(path.join(bareDir, "refs", "heads"), { recursive: true });
  fs.writeFileSync(path.join(bareDir, "refs", "heads", "main"), `${baseSha}\n`, "utf8");
  fs.writeFileSync(path.join(bareDir, "HEAD"), "ref: refs/heads/main\n", "utf8");

  return { remoteUrl: bareDir, baseSha };
}

describe("Real Repo & Boundary Edge Cases", () => {
  it("prepared workspace cleans up temp archive and passes boundary on package.json bump despite unchanged >2MB / NUL binary files", async () => {
    const tmpDir = path.join(os.tmpdir(), `real-repo-test-1-${Date.now()}`);
    const { remoteUrl, baseSha } = await setupTestGitRepoWithBinary(tmpDir);

    const ws = await prepareWorkspace({
      repo: remoteUrl,
      baseSha,
      sha7: baseSha.slice(0, 7),
      component: "foo",
      to: "1.1.0",
      runKey: `run-real-1-${Date.now()}`,
      stateDir: path.join(tmpDir, "state")
    });

    // Check temp archive is gone
    const parentDir = path.dirname(ws.snapshotDir);
    const files = fs.readdirSync(parentDir);
    const tempArchives = files.filter((f) => f.startsWith("archive-") && f.endsWith(".tar"));
    expect(tempArchives.length).toBe(0);

    // Bump package.json
    const pkgPath = path.join(ws.workDir, "package.json");
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
    pkg.dependencies.foo = "1.1.0";
    fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2));

    const boundaryRes = await checkBoundary({
      snapshotDir: ws.snapshotDir,
      workDir: ws.workDir,
      fixSurface: [{ path: "package.json", line: 1, declared: "foo", kind: "dependency" }],
      lockfileRegenerator: new FakeLockfileRegenerator()
    });

    expect(boundaryRes.violations).toEqual([]);
    expect(boundaryRes.ok).toBe(true);
  });

  it("modified binary, added binary and added file over 1MB are still rejected", async () => {
    const tmpDir = path.join(os.tmpdir(), `real-repo-test-2-${Date.now()}`);
    const { remoteUrl, baseSha } = await setupTestGitRepoWithBinary(tmpDir);

    const ws = await prepareWorkspace({
      repo: remoteUrl,
      baseSha,
      sha7: baseSha.slice(0, 7),
      component: "foo",
      to: "1.1.0",
      runKey: `run-real-2-${Date.now()}`,
      stateDir: path.join(tmpDir, "state")
    });

    // Modified binary (logo.png)
    const logoPath = path.join(ws.workDir, "logo.png");
    const origLogo = fs.readFileSync(logoPath);
    const modLogo = Buffer.concat([origLogo, Buffer.from([0x99])]);
    fs.writeFileSync(logoPath, modLogo);

    let res = await checkBoundary({
      snapshotDir: ws.snapshotDir,
      workDir: ws.workDir,
      lockfileRegenerator: new FakeLockfileRegenerator()
    });
    expect(res.ok).toBe(false);
    expect(res.violations.some((v) => v.includes("Binary content (NUL byte) detected in 'logo.png'"))).toBe(true);

    // Revert logo.png
    fs.writeFileSync(logoPath, origLogo);

    // Added binary file
    const addedBinPath = path.join(ws.workDir, "new_image.png");
    fs.writeFileSync(addedBinPath, Buffer.from([0x00, 0x01, 0x02]));

    res = await checkBoundary({
      snapshotDir: ws.snapshotDir,
      workDir: ws.workDir,
      lockfileRegenerator: new FakeLockfileRegenerator()
    });
    expect(res.ok).toBe(false);
    expect(res.violations.some((v) => v.includes("Binary content (NUL byte) detected in 'new_image.png'"))).toBe(true);

    // Revert added binary
    fs.unlinkSync(addedBinPath);

    // Added file over 1 MB
    const addedLargePath = path.join(ws.workDir, "large_added.txt");
    const largeTxt = "A".repeat(1.2 * 1024 * 1024);
    fs.writeFileSync(addedLargePath, largeTxt);

    res = await checkBoundary({
      snapshotDir: ws.snapshotDir,
      workDir: ws.workDir,
      lockfileRegenerator: new FakeLockfileRegenerator()
    });
    expect(res.ok).toBe(false);
    expect(res.violations.some((v) => v.includes("exceeds 1MB size limit"))).toBe(true);
  });

  it("top-level node_modules is ignored and absent from ChangeSet; symlink or nested node_modules are rejected", async () => {
    const tmpDir = path.join(os.tmpdir(), `real-repo-test-3-${Date.now()}`);
    const { remoteUrl, baseSha } = await setupTestGitRepoWithBinary(tmpDir);

    const ws = await prepareWorkspace({
      repo: remoteUrl,
      baseSha,
      sha7: baseSha.slice(0, 7),
      component: "foo",
      to: "1.1.0",
      runKey: `run-real-3-${Date.now()}`,
      stateDir: path.join(tmpDir, "state")
    });

    // Case 3a: Top-level real node_modules directory
    const topNmDir = path.join(ws.workDir, "node_modules");
    fs.mkdirSync(path.join(topNmDir, "some-pkg"), { recursive: true });
    fs.writeFileSync(path.join(topNmDir, "some-pkg", "index.js"), "module.exports = {};");
    fs.writeFileSync(path.join(topNmDir, "some-pkg", "binary.bin"), Buffer.from([0, 1, 2]));

    // Bump package.json to get a valid change
    const pkgPath = path.join(ws.workDir, "package.json");
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
    pkg.dependencies.foo = "1.1.0";
    fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2));

    let res = await checkBoundary({
      snapshotDir: ws.snapshotDir,
      workDir: ws.workDir,
      fixSurface: [{ path: "package.json", line: 1, declared: "foo", kind: "dependency" }],
      lockfileRegenerator: new FakeLockfileRegenerator()
    });

    expect(res.ok).toBe(true);
    expect(res.changeSet.added["node_modules/some-pkg/index.js"]).toBeUndefined();
    expect(res.changeSet.modified["node_modules/some-pkg/index.js"]).toBeUndefined();

    // Clean up top-level node_modules
    fs.rmSync(topNmDir, { recursive: true, force: true });

    // Case 3b: Symlink named node_modules at top-level
    let symlinkCreated = false;
    try {
      const targetDir = path.join(ws.workDir, "target_dir");
      fs.mkdirSync(targetDir, { recursive: true });
      fs.symlinkSync(targetDir, topNmDir, "dir");
      symlinkCreated = true;
    } catch {
      // OS refused symlink creation
    }

    if (symlinkCreated) {
      res = await checkBoundary({
        snapshotDir: ws.snapshotDir,
        workDir: ws.workDir,
        lockfileRegenerator: new FakeLockfileRegenerator()
      });
      expect(res.ok).toBe(false);
      expect(res.violations.some((v) => v.includes("Non-regular file detected at 'node_modules'"))).toBe(true);
      fs.unlinkSync(topNmDir);
    }

    // Case 3c: Nested node_modules directory with binary file
    const nestedNmDir = path.join(ws.workDir, "src", "node_modules");
    fs.mkdirSync(nestedNmDir, { recursive: true });
    fs.writeFileSync(path.join(nestedNmDir, "bad.bin"), Buffer.from([0, 1, 2]));

    res = await checkBoundary({
      snapshotDir: ws.snapshotDir,
      workDir: ws.workDir,
      lockfileRegenerator: new FakeLockfileRegenerator()
    });
    expect(res.ok).toBe(false);
    expect(res.violations.some((v) => v.includes("Binary content (NUL byte) detected in 'src/node_modules/bad.bin'"))).toBe(true);
  });

  it("regenerator receives snapshot's lockfile, not agent's modified one", async () => {
    const tmpDir = path.join(os.tmpdir(), `real-repo-test-4-${Date.now()}`);
    const { remoteUrl, baseSha } = await setupTestGitRepoWithBinary(tmpDir);

    const ws = await prepareWorkspace({
      repo: remoteUrl,
      baseSha,
      sha7: baseSha.slice(0, 7),
      component: "foo",
      to: "1.1.0",
      runKey: `run-real-4-${Date.now()}`,
      stateDir: path.join(tmpDir, "state")
    });

    const snapLockContent = fs.readFileSync(path.join(ws.snapshotDir, "package-lock.json"), "utf8");

    // Agent modifies package-lock.json in workDir
    fs.writeFileSync(path.join(ws.workDir, "package-lock.json"), JSON.stringify({ name: "agent-modified" }));

    // Agent bumps package.json
    const pkgPath = path.join(ws.workDir, "package.json");
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
    pkg.dependencies.foo = "1.1.0";
    fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2));

    const fakeRegenerator = new FakeLockfileRegenerator();
    await checkBoundary({
      snapshotDir: ws.snapshotDir,
      workDir: ws.workDir,
      fixSurface: [{ path: "package.json", line: 1, declared: "foo", kind: "dependency" }],
      lockfileRegenerator: fakeRegenerator
    });

    expect(fakeRegenerator.lastOptions?.baseLockfileStr).toBe(snapLockContent);
    expect(fakeRegenerator.lastOptions?.baseLockfileStr).not.toContain("agent-modified");
  });

  it("Tirion exit code 1 gives a failed workflow after the same failure twice, with reason in ledger", { timeout: 15000 }, async () => {
    const tmpDir = path.resolve(".brownout-state", `real-repo-test-5-${Date.now()}`);
    const { remoteUrl, baseSha } = await setupTestGitRepoWithBinary(tmpDir);

    fs.mkdirSync(tmpDir, { recursive: true });
    const diagPath = path.join(tmpDir, "diagnosis.json");
    fs.writeFileSync(
      diagPath,
      JSON.stringify({
        repo: remoteUrl,
        baseSha,
        sha7: baseSha.slice(0, 7),
        from: "ubuntu-24.04",
        to: "1.1.0",
        workflow: "CI",
        job: "test",
        failedStep: "step",
        component: "foo",
        kind: "dependency",
        method: "signature",
        confidence: 0.9,
        evidence: ["error"],
        fixSurface: [{ path: "package.json", line: 1, declared: "foo", kind: "dependency" }]
      }, null, 2)
    );

    const gh = new FakeGitHubClient(baseSha);
    const store = new CheckpointStore({ stateDir: path.join(tmpDir, "state") });
    const runsDir = path.join(tmpDir, "runs");
    const runKey = `run-exit-1-${Date.now()}`;

    const failingRunner = new LocalProcessSandboxRunner({ tirionBin: getFakeTirionBin() });
    process.env.FAKE_TIRION_MODE = "exit-1";

    try {
      const workflowRes = await runMigratorWorkflow({
        diagnosisPath: diagPath,
        runKey,
        stateDir: path.join(tmpDir, "state"),
        store,
        runsDir,
        gh,
        sandboxRunner: failingRunner,
        lockfileRegenerator: new FakeLockfileRegenerator(),
        wait: async () => {},
        // Never the real model, also when a key is set.
        hintModel: { generate: async () => ({ content: "Read the error first." }) } as unknown as ModelProvider
      });

      expect(workflowRes.status).toBe("failed");
    } finally {
      delete process.env.FAKE_TIRION_MODE;
    }

    const ledger = new Ledger({ runId: runKey, runsDir });
    const events = ledger.read();
    const failedEvents = events.filter((e) => e.step === "run_tirion" && e.event === "failed");

    expect(failedEvents.length).toBe(2);
    expect((failedEvents[0].data as Record<string, unknown>)?.exitCode).toBe(1);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("failing push gives a failed workflow, with no push_branch completed event and no PR", { timeout: 15000 }, async () => {
    const tmpDir = path.resolve(".brownout-state", `real-repo-test-6-${Date.now()}`);
    const { remoteUrl, baseSha } = await setupTestGitRepoWithBinary(tmpDir);

    const hookPath = path.join(remoteUrl, "hooks", "pre-receive");
    fs.mkdirSync(path.dirname(hookPath), { recursive: true });
    fs.writeFileSync(hookPath, "#!/bin/sh\necho \"push rejected by test\" >&2\nexit 1\n", { mode: 0o755 });

    fs.mkdirSync(tmpDir, { recursive: true });
    const diagPath = path.join(tmpDir, "diagnosis.json");
    fs.writeFileSync(
      diagPath,
      JSON.stringify({
        repo: remoteUrl,
        baseSha,
        sha7: baseSha.slice(0, 7),
        from: "ubuntu-24.04",
        to: "1.1.0",
        workflow: "CI",
        job: "test",
        failedStep: "step",
        component: "foo",
        kind: "dependency",
        method: "signature",
        confidence: 0.9,
        evidence: ["error"],
        fixSurface: [{ path: "package.json", line: 1, declared: "foo", kind: "dependency" }]
      }, null, 2)
    );

    const gh = new FakeGitHubClient(baseSha);

    const store = new CheckpointStore({ stateDir: path.join(tmpDir, "state") });
    const runsDir = path.join(tmpDir, "runs");
    const runKey = `run-fail-push-${Date.now()}`;

    const successRunner = new LocalProcessSandboxRunner({ tirionBin: getFakeTirionBin() });
    process.env.FAKE_TIRION_MODE = "normal";

    try {
      const workflowRes = await runMigratorWorkflow({
        diagnosisPath: diagPath,
        runKey,
        stateDir: path.join(tmpDir, "state"),
        store,
        runsDir,
        gh,
        sandboxRunner: successRunner,
        lockfileRegenerator: new FakeLockfileRegenerator()
      });

      expect(workflowRes.status).toBe("failed");
    } finally {
      delete process.env.FAKE_TIRION_MODE;
    }

    const ledger = new Ledger({ runId: runKey, runsDir });
    const events = ledger.read();
    const pushCompletedEvents = events.filter((e) => e.step === "push_branch" && e.event === "completed");
    const pushFailedEvents = events.filter((e) => e.step === "push_branch" && e.event === "failed");

    expect(pushCompletedEvents.length).toBe(0);
    expect(pushFailedEvents.length).toBeGreaterThan(0);
    expect(JSON.stringify(pushFailedEvents[0])).toContain("push rejected by test");
    expect(gh.prs.size).toBe(0);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("push succeeds but getRef returns a different SHA, causing workflow to fail", { timeout: 15000 }, async () => {
    const tmpDir = path.resolve(".brownout-state", `real-repo-test-7-${Date.now()}`);
    const { remoteUrl, baseSha } = await setupTestGitRepoWithBinary(tmpDir);

    fs.mkdirSync(tmpDir, { recursive: true });
    const diagPath = path.join(tmpDir, "diagnosis.json");
    fs.writeFileSync(
      diagPath,
      JSON.stringify({
        repo: remoteUrl,
        baseSha,
        sha7: baseSha.slice(0, 7),
        from: "ubuntu-24.04",
        to: "1.1.0",
        workflow: "CI",
        job: "test",
        failedStep: "step",
        component: "foo",
        kind: "dependency",
        method: "signature",
        confidence: 0.9,
        evidence: ["error"],
        fixSurface: [{ path: "package.json", line: 1, declared: "foo", kind: "dependency" }]
      }, null, 2)
    );

    const gh = new FakeGitHubClient(baseSha);
    gh.getRef = async (repo: string, ref: string) => {
      return { ref, object: { sha: "0000000000000000000000000000000000000000", type: "commit" } };
    };

    const store = new CheckpointStore({ stateDir: path.join(tmpDir, "state") });
    const runsDir = path.join(tmpDir, "runs");
    const runKey = `run-fail-getref-${Date.now()}`;

    const successRunner = new LocalProcessSandboxRunner({ tirionBin: getFakeTirionBin() });
    process.env.FAKE_TIRION_MODE = "normal";

    try {
      const workflowRes = await runMigratorWorkflow({
        diagnosisPath: diagPath,
        runKey,
        stateDir: path.join(tmpDir, "state"),
        store,
        runsDir,
        gh,
        sandboxRunner: successRunner,
        lockfileRegenerator: new FakeLockfileRegenerator()
      });

      expect(workflowRes.status).toBe("failed");
    } finally {
      delete process.env.FAKE_TIRION_MODE;
    }

    const ledger = new Ledger({ runId: runKey, runsDir });
    const events = ledger.read();
    const pushCompletedEvents = events.filter((e) => e.step === "push_branch" && e.event === "completed");
    const pushFailedEvents = events.filter((e) => e.step === "push_branch" && e.event === "failed");

    expect(pushCompletedEvents.length).toBe(0);
    expect(pushFailedEvents.length).toBeGreaterThan(0);
    const error = String((pushFailedEvents[0].data as Record<string, unknown>).error);
    expect(error).toContain("does not match local HEAD");
    // The push itself worked: the bare remote holds the branch at the local HEAD that the error names.
    const { stdout: pushed } = await execFileAsync("git", ["for-each-ref", "--format=%(objectname)", "refs/heads/tm"], { cwd: remoteUrl });
    expect(pushed.trim()).toMatch(/^[0-9a-f]{40}$/);
    expect(error).toContain(`(${pushed.trim()})`);
    expect(gh.prs.size).toBe(0);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
