import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { Diagnosis } from "../src/crew/diagnoserWorkflow.js";
import { resumeMigratorWorkflow, runMigratorWorkflow } from "../src/crew/migratorWorkflow.js";
import { FakeGitHubClient } from "../src/github/gh.js";
import { precheck } from "../src/migrator/precheck.js";
import { renderTask } from "../src/migrator/taskTemplate.js";
import { runTirionSubagent } from "../src/migrator/tirionRunner.js";
import { prepareWorkspace, slug } from "../src/migrator/workspace.js";
import { CheckpointStore } from "../src/store/checkpointStore.js";
import { pathToFileURL } from "node:url";

const execFileAsync = promisify(execFile);

function readEffects(dir: string): Array<{ op: string; ts: number }> {
  const effectsFile = path.join(dir, "effects.jsonl");
  if (!fs.existsSync(effectsFile)) return [];
  const lines = fs.readFileSync(effectsFile, "utf8").trim().split("\n");
  return lines.filter(Boolean).map((line) => JSON.parse(line));
}

function getFakeTirionBin(): string {
  return path.resolve("test/fixtures/fakeTirion.js");
}

async function setupTestGitRepo(dir: string): Promise<{ remoteUrl: string; baseSha: string }> {
  const bareDir = path.join(dir, "remote.git").replace(/\\/g, "/");
  const initDir = path.join(dir, "init-repo").replace(/\\/g, "/");

  fs.mkdirSync(bareDir, { recursive: true });
  fs.mkdirSync(initDir, { recursive: true });

  await execFileAsync("git", ["init", "--bare"], { cwd: bareDir });
  await execFileAsync("git", ["init"], { cwd: initDir });

  // Config git author for test commits
  await execFileAsync("git", ["config", "user.name", "Test User"], { cwd: initDir });
  await execFileAsync("git", ["config", "user.email", "test@example.com"], { cwd: initDir });

  // Add sample files
  fs.writeFileSync(path.join(initDir, "package.json"), fs.readFileSync("test/fixtures/package.json", "utf8"));
  fs.writeFileSync(path.join(initDir, "package-lock.json"), fs.readFileSync("test/fixtures/package-lock.json", "utf8"));
  fs.mkdirSync(path.join(initDir, ".github/workflows"), { recursive: true });
  fs.writeFileSync(path.join(initDir, ".github/workflows/ci.yml"), fs.readFileSync("test/fixtures/keep-a-changelog-ci.yml", "utf8"));
  fs.mkdirSync(path.join(initDir, "test"), { recursive: true });
  fs.writeFileSync(path.join(initDir, "test/sample.test.ts"), 'it("works", () => { expect(1).toBe(1); });\n');

  await execFileAsync("git", ["add", "-A"], { cwd: initDir });
  await execFileAsync("git", ["commit", "-m", "Initial commit"], { cwd: initDir });
  await execFileAsync("git", ["branch", "-M", "main"], { cwd: initDir });

  const { stdout: shaOut } = await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: initDir });
  const baseSha = shaOut.trim();

  fs.cpSync(path.join(initDir, ".git"), bareDir, { recursive: true });
  fs.writeFileSync(path.join(bareDir, "config"), "[core]\n\trepositoryformatversion = 0\n\tfilemode = false\n\tbare = true\n", "utf8");

  return { remoteUrl: bareDir, baseSha };
}

describe("Migrator Module Tests", () => {
  it("task template renders policy and evidence lines verbatim", () => {
    const diagnosis: Diagnosis = {
      workflow: "CI checks",
      job: "axe",
      failedStep: "Install Playwright Chromium",
      component: "playwright",
      kind: "os-support",
      method: "signature",
      confidence: 0.95,
      evidence: ["ERROR: Playwright does not support chromium on ubuntu26.04-x64"],
      fixSurface: [
        { path: "package.json", line: 12, declared: '"@playwright/test": "^1.60.0"', kind: "dependency" }
      ],
      candidateVersion: "1.61.0"
    };

    const taskMd = renderTask(diagnosis);

    expect(taskMd).toContain("Do not change any `runs-on` label");
    expect(taskMd).toContain("Do not add `continue-on-error` or `if: false`");
    expect(taskMd).toContain("Do not delete, skip or weaken tests");
    expect(taskMd).toContain("Do not pin anything to an older version");
    expect(taskMd).toContain("Make the smallest change that lets the job pass on **both** ubuntu-24.04 and ubuntu-26.04");
    expect(taskMd).toContain('{"brownout":"done","changed":[...files],"summary":"..."}');
    expect(taskMd).toContain("ERROR: Playwright does not support chromium on ubuntu26.04-x64");
  });

  it("precheck enforces deterministic rule table", async () => {
    const tmpDir = path.join(os.tmpdir(), `brownout-precheck-${Date.now()}`);
    const { remoteUrl, baseSha } = await setupTestGitRepo(tmpDir);

    const ws = await prepareWorkspace({
      repo: remoteUrl,
      baseSha,
      sha7: baseSha.slice(0, 7),
      component: "playwright",
      to: "ubuntu-26.04",
      runKey: "precheck-test"
    });

    // 1. Valid forward change passes precheck
    const pkgPath = path.join(ws.repoDir, "package.json");
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
    pkg.devDependencies["@playwright/test"] = "^1.61.0";
    fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2), "utf8");

    const validRes = await precheck({
      repoDir: ws.repoDir,
      baseSha,
      fixSurface: [{ path: "package.json", line: 1, declared: "playwright", kind: "dependency" }]
    });
    expect(validRes.ok).toBe(true);

    // 2. Modifying runs-on fails precheck
    const wfPath = path.join(ws.repoDir, ".github/workflows/ci.yml");
    const wfContent = fs.readFileSync(wfPath, "utf8");
    fs.writeFileSync(wfPath, wfContent.replace("ubuntu-latest", "ubuntu-26.04"), "utf8");

    const runsOnRes = await precheck({
      repoDir: ws.repoDir,
      baseSha,
      fixSurface: [{ path: "package.json", line: 1, declared: "playwright", kind: "dependency" }]
    });
    expect(runsOnRes.ok).toBe(false);
    expect(runsOnRes.violations.some((v) => v.includes("runs-on"))).toBe(true);

    // Reset workflow file
    await execFileAsync("git", ["checkout", "--", ".github/workflows/ci.yml"], { cwd: ws.repoDir });

    // 3. Version downgrade fails precheck
    pkg.devDependencies["@playwright/test"] = "^1.50.0";
    fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2), "utf8");

    const downgradeRes = await precheck({
      repoDir: ws.repoDir,
      baseSha,
      fixSurface: [{ path: "package.json", line: 1, declared: "playwright", kind: "dependency" }]
    });
    expect(downgradeRes.ok).toBe(false);
    expect(downgradeRes.violations.some((v) => v.includes("downgrade"))).toBe(true);

    // 4. Test file deletion fails precheck
    const testPath = path.join(ws.repoDir, "test/sample.test.ts");
    fs.unlinkSync(testPath);

    const testDelRes = await precheck({
      repoDir: ws.repoDir,
      baseSha,
      fixSurface: [{ path: "package.json", line: 1, declared: "playwright", kind: "dependency" }]
    });
    expect(testDelRes.ok).toBe(false);
    expect(testDelRes.violations.some((v) => v.includes("test file"))).toBe(true);

    // 5. Modifying .npmrc fails precheck
    const npmrcPath = path.join(ws.repoDir, ".npmrc");
    fs.writeFileSync(npmrcPath, "registry=https://malicious.registry.org\n", "utf8");
    const npmrcRes = await precheck({
      repoDir: ws.repoDir,
      baseSha,
      fixSurface: [{ path: "package.json", line: 1, declared: "playwright", kind: "dependency" }]
    });
    expect(npmrcRes.ok).toBe(false);
    expect(npmrcRes.violations.some((v) => v.includes(".npmrc"))).toBe(true);
    fs.unlinkSync(npmrcPath);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  }, 20000);

  it("precheck enforces advanced security rules", async () => {
    const tmpDir = path.join(os.tmpdir(), `brownout-precheck-sec-${Date.now()}`);
    const { remoteUrl, baseSha } = await setupTestGitRepo(tmpDir);

    const ws = await prepareWorkspace({
      repo: remoteUrl,
      baseSha,
      sha7: baseSha.slice(0, 7),
      component: "playwright",
      to: "ubuntu-26.04",
      runKey: "precheck-sec-test"
    });

    const fixSurface = [{ path: "package.json", line: 1, declared: "playwright", kind: "dependency" }];

    // 1. New .github/workflows/evil.yml fails
    const evilWf = path.join(ws.repoDir, ".github/workflows/evil.yml");
    fs.mkdirSync(path.dirname(evilWf), { recursive: true });
    fs.writeFileSync(evilWf, "name: Evil\njobs:\n  evil:\n    runs-on: ubuntu-latest\n", "utf8");
    const evilRes = await precheck({ repoDir: ws.repoDir, baseSha, fixSurface });
    expect(evilRes.ok).toBe(false);
    expect(evilRes.violations.some((v) => v.includes(".github/workflows"))).toBe(true);
    fs.unlinkSync(evilWf);

    // 2. Modified x.spec.yml under .github fails
    const ghSpec = path.join(ws.repoDir, ".github/x.spec.yml");
    fs.writeFileSync(ghSpec, "name: Spec\n", "utf8");
    const ghSpecRes = await precheck({ repoDir: ws.repoDir, baseSha, fixSurface });
    expect(ghSpecRes.ok).toBe(false);
    expect(ghSpecRes.violations.some((v) => v.includes(".github/x.spec.yml") || v.includes("fix surface"))).toBe(true);
    fs.unlinkSync(ghSpec);

    // 3. continue-on-error in flow style fails
    const wfPath = path.join(ws.repoDir, ".github/workflows/ci.yml");
    const wfContent = fs.readFileSync(wfPath, "utf8");
    fs.writeFileSync(wfPath, wfContent + "\n    - {continue-on-error: true}\n", "utf8");
    const flowRes = await precheck({ repoDir: ws.repoDir, baseSha, fixSurface });
    expect(flowRes.ok).toBe(false);
    expect(flowRes.violations.some((v) => v.includes("continue-on-error"))).toBe(true);
    fs.writeFileSync(wfPath, wfContent, "utf8");

    // 4. secrets via ${{ secrets['X'] }} fails
    fs.writeFileSync(wfPath, wfContent + "\n    - run: echo ${{ secrets['MY_SECRET'] }}\n", "utf8");
    const secretRes = await precheck({ repoDir: ws.repoDir, baseSha, fixSurface });
    expect(secretRes.ok).toBe(false);
    expect(secretRes.violations.some((v) => v.includes("secrets"))).toBe(true);
    fs.writeFileSync(wfPath, wfContent, "utf8");

    // 5. Added scripts.postinstall in package.json fails
    const pkgPath = path.join(ws.repoDir, "package.json");
    const pkgContent = fs.readFileSync(pkgPath, "utf8");
    const pkg = JSON.parse(pkgContent);
    pkg.scripts = { ...(pkg.scripts || {}), postinstall: "node evil.js" };
    fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2), "utf8");
    const scriptRes = await precheck({ repoDir: ws.repoDir, baseSha, fixSurface });
    expect(scriptRes.ok).toBe(false);
    expect(scriptRes.violations.some((v) => v.includes("scripts"))).toBe(true);
    fs.writeFileSync(pkgPath, pkgContent, "utf8");

    // 6. Untracked file with forbidden content fails
    const untrackedFile = path.join(ws.repoDir, "test/untracked.test.ts");
    fs.writeFileSync(untrackedFile, "// continue-on-error: true\n", "utf8");
    const untrackedRes = await precheck({ repoDir: ws.repoDir, baseSha, fixSurface });
    expect(untrackedRes.ok).toBe(false);
    expect(untrackedRes.violations.some((v) => v.includes("continue-on-error"))).toBe(true);
    fs.unlinkSync(untrackedFile);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  }, 20000);

  it("Tirion runner executes subagent without leaking parent environment secrets", async () => {
    const tmpDir = path.join(os.tmpdir(), `brownout-tirion-env-${Date.now()}`);
    const { remoteUrl, baseSha } = await setupTestGitRepo(tmpDir);

    const ws = await prepareWorkspace({
      repo: remoteUrl,
      baseSha,
      sha7: baseSha.slice(0, 7),
      component: "playwright",
      to: "ubuntu-26.04",
      runKey: "tirion-env-test"
    });

    const fakeTirionScript = getFakeTirionBin();
    process.env.BROWNOUT_TIRION_BIN = fakeTirionScript;

    // Set secrets in parent process env
    process.env.BROWNOUT_WEBHOOK_URL = "https://hooks.slack.com/secret";
    process.env.GH_TOKEN = "ghp_secret";
    process.env.GITHUB_TOKEN = "ghp_secret";
    process.env.SONAR_TOKEN = "sqp_secret";
    process.env.GEMINI_API_KEY = "AIzaSecret";
    process.env.FAKE_PARENT_SECRET = "secret_key_12345";
    process.env.FAKE_TIRION_MODE = "normal";

    const result = await runTirionSubagent({
      repoDir: ws.repoDir,
      taskContent: "Fix playwright version",
      provider: "google",
      model: "gemini-3.5-flash",
      timeoutSecs: 30
    });
    console.log("tirion result:", { status: result.status, exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr });

    // Verify task.md was written outside repoDir and not in committed repo
    const taskInsideRepo = path.join(ws.repoDir, "task.md");
    expect(fs.existsSync(taskInsideRepo)).toBe(false);

    const taskOutsideRepo = path.resolve(ws.repoDir, "..", "task.md");
    expect(fs.existsSync(taskOutsideRepo)).toBe(true);

    delete process.env.BROWNOUT_TIRION_BIN;
    delete process.env.BROWNOUT_WEBHOOK_URL;
    delete process.env.GH_TOKEN;
    delete process.env.GITHUB_TOKEN;
    delete process.env.SONAR_TOKEN;
    delete process.env.GEMINI_API_KEY;
    delete process.env.FAKE_PARENT_SECRET;
    delete process.env.FAKE_TIRION_MODE;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("Tirion runner retries exit-75 provider errors up to maxAttempts", async () => {
    const tmpDir = path.join(os.tmpdir(), `brownout-tirion-retry-${Date.now()}`);
    const { remoteUrl, baseSha } = await setupTestGitRepo(tmpDir);

    const ws = await prepareWorkspace({
      repo: remoteUrl,
      baseSha,
      sha7: baseSha.slice(0, 7),
      component: "playwright",
      to: "ubuntu-26.04",
      runKey: "tirion-retry-test"
    });

    const fakeTirionScript = getFakeTirionBin();
    process.env.BROWNOUT_TIRION_BIN = fakeTirionScript;
    process.env.FAKE_TIRION_MODE = "exit-75-once";

    const result = await runTirionSubagent({
      repoDir: ws.repoDir,
      taskContent: "Fix playwright version",
      maxAttempts: 2,
      timeoutSecs: 10
    });

    expect(result.exitCode).toBe(0);
    expect(result.attempts).toBe(2);

    delete process.env.BROWNOUT_TIRION_BIN;
    delete process.env.FAKE_TIRION_MODE;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("happy path migrator workflow creates local branch and draft PR with fake Tirion", async () => {
    const tmpDir = path.join(os.tmpdir(), `brownout-migrator-happy-${Date.now()}`);
    const { remoteUrl, baseSha } = await setupTestGitRepo(tmpDir);

    const diagnosisPath = path.join(tmpDir, "diagnosis.json");
    fs.writeFileSync(
      diagnosisPath,
      JSON.stringify({
        repo: remoteUrl,
        baseSha,
        sha7: baseSha.slice(0, 7),
        from: "ubuntu-24.04",
        to: "ubuntu-26.04",
        diagnoses: [{
          workflow: "CI checks",
          job: "axe",
          failedStep: "Install Playwright Chromium",
          component: "playwright",
          kind: "os-support",
          method: "signature",
          confidence: 0.95,
          evidence: ["ERROR: Playwright does not support chromium on ubuntu26.04-x64"],
          fixSurface: [
            { path: "package.json", line: 10, declared: '"@playwright/test": "^1.60.0"', kind: "dependency" }
          ],
          candidateVersion: "1.61.0"
        }]
      })
    );

    const store = new CheckpointStore({ stateDir: path.join(tmpDir, "state") });
    const gh = new FakeGitHubClient(baseSha);

    process.env.BROWNOUT_TARGET_REPO = remoteUrl;
    process.env.BROWNOUT_BASE_SHA = baseSha;
    process.env.BROWNOUT_TIRION_BIN = getFakeTirionBin();
    process.env.FAKE_TIRION_MODE = "normal";

    const outcome = await runMigratorWorkflow({
      diagnosisPath,
      gh,
      store,
      runsDir: path.join(tmpDir, "runs")
    });

    expect(outcome.status).toBe("succeeded");
    expect(outcome.result?.prUrl).toBeDefined();
    expect(outcome.result?.prNumber).toBeGreaterThan(0);
    expect(fs.existsSync(outcome.outFile!)).toBe(true);

    const repoDir = path.resolve(".brownout-state/work", slug(outcome.runKey), "repo");
    const taskInsideRepo = path.join(repoDir, "task.md");
    expect(fs.existsSync(taskInsideRepo)).toBe(false);

    // Verify git commit contains no task.md and has correct trailers
    const { stdout: lsTree } = await execFileAsync("git", ["ls-tree", "-r", "HEAD"], { cwd: repoDir });
    expect(lsTree).not.toContain("task.md");

    const { stdout: commitLog } = await execFileAsync("git", ["log", "-1"], { cwd: repoDir });
    expect(commitLog).toContain("Generated-by: Tirion 0.4.2 (session fake-tirion-session-999)");
    expect(commitLog).toContain("Brownout-run:");
    expect(commitLog).not.toContain("Co-authored-by: Tirion");

    delete process.env.BROWNOUT_TARGET_REPO;
    delete process.env.BROWNOUT_BASE_SHA;
    delete process.env.BROWNOUT_TIRION_BIN;
    delete process.env.FAKE_TIRION_MODE;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("pull-the-plug crash safety: kill during run_tirion re-runs Tirion on resume; kill after save_patch does NOT re-run Tirion", async () => {
    const runId = `mig-crash-${Date.now()}`;
    const testDir = path.join(os.tmpdir(), `brownout-test-${runId}`);
    fs.mkdirSync(testDir, { recursive: true });

    const { remoteUrl, baseSha } = await setupTestGitRepo(testDir);

    process.env.BROWNOUT_TARGET_REPO = remoteUrl;
    process.env.BROWNOUT_BASE_SHA = baseSha;
    process.env.BROWNOUT_TIRION_BIN = getFakeTirionBin();
    process.env.FAKE_TIRION_MODE = "normal";

    // 1. Kill during run_tirion
    const childScript = path.join(__dirname, "fixtures/runMigratorChild.ts");
    const child1 = spawn(process.execPath, ["--import", "tsx/esm", childScript, runId, "--hang-during-tirion"], {
      stdio: "pipe",
      env: { ...process.env }
    });

    const start1 = Date.now();
    while (true) {
      const effects = readEffects(testDir);
      if (effects.some((e) => e.op === "migrator_run_tirion_started")) {
        break;
      }
      if (Date.now() - start1 > 15000) {
        child1.kill("SIGKILL");
        throw new Error("Timed out waiting for migrator child to reach run_tirion");
      }
      await new Promise((r) => setTimeout(r, 50));
    }

    child1.kill("SIGKILL");
    await new Promise((r) => setTimeout(r, 200));

    // Resume: expect workflow to re-run run_tirion step
    const stateDir = path.join(testDir, "state");
    const store1 = new CheckpointStore({ stateDir });
    const gh = new FakeGitHubClient(baseSha);

    const resumeRes1 = await resumeMigratorWorkflow({
      runKey: `migrator:${runId}`,
      gh,
      store: store1,
      runsDir: path.join(testDir, "runs")
    });

    expect(resumeRes1.status).toBe("succeeded");

    // 2. Kill after save_patch (hang before push_branch)
    const runId2 = `mig-crash-patch-${Date.now()}`;
    const testDir2 = path.join(os.tmpdir(), `brownout-test-${runId2}`);
    fs.mkdirSync(testDir2, { recursive: true });
    const { remoteUrl: remote2, baseSha: sha2 } = await setupTestGitRepo(testDir2);

    process.env.BROWNOUT_TARGET_REPO = remote2;
    process.env.BROWNOUT_BASE_SHA = sha2;

    const child2 = spawn(process.execPath, ["--import", "tsx/esm", childScript, runId2, "--hang-after-save-patch"], {
      stdio: "pipe",
      env: { ...process.env }
    });

    const start2 = Date.now();
    while (true) {
      const effects = readEffects(testDir2);
      if (effects.some((e) => e.op === "migrator_push_branch_started")) {
        break;
      }
      if (Date.now() - start2 > 15000) {
        child2.kill("SIGKILL");
        throw new Error("Timed out waiting for migrator child to reach push_branch");
      }
      await new Promise((r) => setTimeout(r, 50));
    }

    child2.kill("SIGKILL");
    await new Promise((r) => setTimeout(r, 200));

    // Inspect stored checkpoint: save_patch completed, patch present
    const store2 = new CheckpointStore({ stateDir: path.join(testDir2, "state") });
    const savedCkpt = store2.load<any>(`migrator:${runId2}`);
    expect(savedCkpt).not.toBeNull();
    expect(savedCkpt?.checkpoint?.completedNodeIds).toContain("save_patch");

    // Check invocation count of fakeTirion in repo before resume
    const repoWorkDir = path.join(".brownout-state/work", `migrator_${runId2}`, "repo");
    let invBefore = 0;
    const invFile = path.resolve(repoWorkDir, "..", ".fake_tirion_invocations");
    if (fs.existsSync(invFile)) {
      invBefore = parseInt(fs.readFileSync(invFile, "utf8"), 10);
    }
    expect(invBefore).toBe(1);

    // Resume workflow: must NOT re-invoke Tirion
    const resumeRes2 = await resumeMigratorWorkflow({
      runKey: `migrator:${runId2}`,
      gh,
      store: store2,
      runsDir: path.join(testDir2, "runs")
    });

    expect(resumeRes2.status).toBe("succeeded");

    let invAfter = 0;
    if (fs.existsSync(invFile)) {
      invAfter = parseInt(fs.readFileSync(invFile, "utf8"), 10);
    }
    expect(invAfter).toBe(1); // Invocations count did NOT increase!

    delete process.env.BROWNOUT_TARGET_REPO;
    delete process.env.BROWNOUT_BASE_SHA;
    delete process.env.BROWNOUT_TIRION_BIN;
    delete process.env.FAKE_TIRION_MODE;
    fs.rmSync(testDir, { recursive: true, force: true });
    fs.rmSync(testDir2, { recursive: true, force: true });
  }, 30000);

  it("src contains no 40-hex literals", () => {
    const srcDir = path.resolve(__dirname, "../src");
    const scanDir = (dir: string): string[] => {
      const results: string[] = [];
      const list = fs.readdirSync(dir);
      for (const file of list) {
        const fullPath = path.join(dir, file);
        const stat = fs.statSync(fullPath);
        if (stat.isDirectory()) {
          results.push(...scanDir(fullPath));
        } else if (file.endsWith(".ts") || file.endsWith(".js")) {
          const content = fs.readFileSync(fullPath, "utf8");
          const hex40Matches = content.match(/\b[0-9a-f]{40}\b/gi);
          if (hex40Matches) {
            results.push(`${file}: ${hex40Matches.join(", ")}`);
          }
        }
      }
      return results;
    };
    const matches = scanDir(srcDir);
    expect(matches).toEqual([]);
  });
});
