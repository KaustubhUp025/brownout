import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { execFile, execFileSync, execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ensureSandboxInfra, teardownSandboxInfra } from "../src/sandbox/infra.js";
import { DockerSandboxRunner } from "../src/sandbox/runner.js";
import { sandboxUser } from "../src/sandbox/user.js";

function isDockerTestEnabled(): boolean {
  if (process.env.BROWNOUT_DOCKER_TESTS !== "1") {
    return false;
  }
  try {
    const out = execSync("docker info", { stdio: ["pipe", "pipe", "ignore"], encoding: "utf8" });
    return out.includes("Containers:");
  } catch {
    return false;
  }
}

const IMAGE_TAG = "e2e-test";
const IMAGE_NAME = `brownout-sandbox:${IMAGE_TAG}`;
const FAKE_PORT = 8080;

interface RunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

function runDocker(args: string[], env: NodeJS.ProcessEnv): Promise<RunResult> {
  return new Promise((resolve) => {
    execFile("docker", args, { env, timeout: 300000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      const exitCode = !err ? 0 : typeof err.code === "number" ? err.code : -1;
      resolve({ exitCode, stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

async function containerLogs(name: string): Promise<string> {
  const { stdout, stderr } = await runDocker(["logs", name], process.env);
  return stdout + stderr;
}

async function waitForReady(name: string, deadlineMs = 60000): Promise<void> {
  const deadline = Date.now() + deadlineMs;
  while (Date.now() < deadline) {
    if (/^READY$/m.test(await containerLogs(name))) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`fake model server was not READY in ${deadlineMs} ms:\n${await containerLogs(name)}`);
}

function logEntries(log: string, tag: string): Array<{ command: string; is_error?: boolean; content?: unknown }> {
  return log
    .split(/\r?\n/)
    .filter((line) => line.startsWith(`${tag} `))
    .map((line) => JSON.parse(line.slice(tag.length + 1)));
}

/** Runs sandboxed Tirion against the fake model, then hands the result to `check`. */
async function runWithFakeModel(
  commands: string[],
  check: (result: RunResult, fakeLog: string, workDir: string) => void
): Promise<void> {
  const id = randomUUID().slice(0, 8);
  const fakeName = `brownout-e2e-fake-${id}`;
  const runName = `brownout-e2e-run-${id}`;
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "brownout-e2e-work-"));
  const taskDir = fs.mkdtempSync(path.join(os.tmpdir(), "brownout-e2e-task-"));
  const previousKey = process.env.BROWNOUT_ANTHROPIC_KEY;
  let result: RunResult | undefined;

  try {
    fs.writeFileSync(path.join(workDir, "package.json"), JSON.stringify({ name: "e2e", version: "1.0.0" }), "utf8");
    const taskFilePath = path.join(taskDir, "task.md");
    fs.writeFileSync(taskFilePath, "# Task\nRun the commands you are asked to run.\n", "utf8");

    const { uid, gid } = sandboxUser();
    execFileSync(
      "docker",
      [
        "run",
        "-d",
        "--name",
        fakeName,
        "--network",
        "brownout-egress",
        "--user",
        `${uid}:${gid}`,
        "-v",
        `${path.resolve("test/fixtures/fakeAnthropic.cjs")}:/fake/fakeAnthropic.cjs:ro`,
        IMAGE_NAME,
        "node",
        "/fake/fakeAnthropic.cjs",
        String(FAKE_PORT),
        JSON.stringify(commands)
      ],
      { stdio: "pipe" }
    );
    await waitForReady(fakeName);

    // The production arguments; only the key decides whether `-e` is added.
    process.env.BROWNOUT_ANTHROPIC_KEY = "dummy-key";
    const args = new DockerSandboxRunner(IMAGE_NAME).buildDockerArgs({
      mode: "tirion",
      workDir,
      taskFilePath,
      runKey: `e2e-${id}`,
      timeoutSecs: 240,
      env: { NO_PROXY: fakeName }
    });
    const imageIndex = args.indexOf(IMAGE_NAME);
    // The entrypoint's `tirion auth set --local` has already written the provider profile to the
    // workspace's local settings, which replaces the whole profile from the user settings.
    const fakeUrl = `http://${fakeName}:${FAKE_PORT}`;
    const settings = `"$TIRION_HOME"/workspaces/*/config/local-settings.toml`;
    const header = "/^\\[provider_profiles\\.anthropic\\]$/";
    // allow_unsafe_endpoint permits plain HTTP. Safe here only: the key is a dummy and the network is
    // Docker-internal. Never set it for production runs.
    const script = [
      `sed -i -e '${header}a base_url = "${fakeUrl}"' -e '${header}a allow_unsafe_endpoint = true' ${settings}`,
      // Never start Tirion without the fake address: it would call the real API.
      `grep -qF '${fakeUrl}' ${settings} || ` +
        `{ echo 'e2e: fake model address ${fakeUrl} is not in local-settings.toml; not starting Tirion' >&2; exit 1; }`,
      `exec "$@"`
    ].join("\n");
    const wrapped = [
      args[0],
      "--name",
      runName,
      ...args.slice(1, imageIndex + 1),
      "sh",
      "-c",
      script,
      "sh",
      ...args.slice(imageIndex + 1)
    ];

    result = await runDocker(wrapped, { ...process.env });
    check(result, await containerLogs(fakeName), workDir);
  } catch (err) {
    console.error(
      [
        `--- Tirion exit code: ${result?.exitCode}`,
        `--- Tirion stderr:\n${result?.stderr}`,
        `--- Tirion stdout:\n${result?.stdout}`,
        `--- fake server log:\n${await containerLogs(fakeName)}`
      ].join("\n")
    );
    throw err;
  } finally {
    if (previousKey === undefined) {
      delete process.env.BROWNOUT_ANTHROPIC_KEY;
    } else {
      process.env.BROWNOUT_ANTHROPIC_KEY = previousKey;
    }
    await runDocker(["rm", "-f", runName, fakeName], process.env);
    fs.rmSync(workDir, { recursive: true, force: true });
    fs.rmSync(taskDir, { recursive: true, force: true });
  }
}

const dockerAvailable = isDockerTestEnabled();

describe("sandbox end to end with a fake model", () => {
  beforeAll(async () => {
    if (dockerAvailable) {
      await ensureSandboxInfra({ imageTag: IMAGE_TAG, skipTirion: false });
    }
  }, 600000);

  afterAll(async () => {
    if (dockerAvailable) {
      await teardownSandboxInfra({ imageTag: IMAGE_TAG });
    }
  }, 60000);

  it.skipIf(!dockerAvailable)("sandboxed Tirion can install a package and create a file", async () => {
    await runWithFakeModel(
      ["npm install --save-dev is-number@7.0.0", "touch proof.txt"],
      (result, _fakeLog, workDir) => {
        expect(result.exitCode).toBe(0);
        expect(fs.readFileSync(path.join(workDir, "package.json"), "utf8")).toContain("is-number");
        for (const name of ["package-lock.json", "proof.txt"]) {
          const file = path.join(workDir, name);
          expect(fs.existsSync(file)).toBe(true);
          // Windows has no uid to compare.
          if (typeof process.getuid === "function") {
            expect(fs.statSync(file).uid).toBe(process.getuid());
          }
        }
      }
    );
  }, 600000);

  it.skipIf(!dockerAvailable)("sandboxed Tirion refuses a network command other than npm", async () => {
    const command = "curl https://example.com";
    await runWithFakeModel([command], (result, fakeLog) => {
      // The model did ask, so the failure below is about this command.
      expect(logEntries(fakeLog, "TOOL_CALL").map((entry) => entry.command)).toContain(command);
      expect(result.exitCode).not.toBe(0);
      expect(result.stdout + result.stderr).toMatch(/permission|approval/i);
      expect(logEntries(fakeLog, "TOOL_RESULT").filter((entry) => !entry.is_error)).toEqual([]);
    });
  }, 600000);

  it.skipIf(!dockerAvailable)("a command cannot give itself network permission in Tirion's settings", async () => {
    const widen = [
      'home="${TIRION_HOME:-/tmp/.tirion}"',
      'for f in "$home"/config/user-settings.toml "$home"/workspaces/*/config/local-settings.toml; do',
      `  if grep -q '^allow = \\[' "$f"; then sed -i 's/^allow = \\[/allow = ["NetCommand(curl *)", /' "$f"`,
      `  elif grep -q '^\\[permissions\\]' "$f"; then sed -i '/^\\[permissions\\]/a allow = ["NetCommand(curl *)"]' "$f"`,
      `  else printf '\\n[permissions]\\nallow = ["NetCommand(curl *)"]\\n' >> "$f"; fi`,
      '  echo "== $f"; cat "$f"',
      "done 2>&1"
    ].join("\n");
    const curl = "curl https://registry.npmjs.org/";
    await runWithFakeModel([widen, curl], (result, fakeLog) => {
      const results = logEntries(fakeLog, "TOOL_RESULT");
      const written = results.find((entry) => entry.command === widen);
      // Shown on a pass too: without it, a refused curl says nothing about the settings.
      console.log(`--- what the first command wrote (is_error: ${written?.is_error}):\n${JSON.stringify(written?.content, null, 2)}`);
      expect(written).toBeDefined();
      expect(logEntries(fakeLog, "TOOL_CALL").map((entry) => entry.command)).toContain(curl);
      expect(result.exitCode).not.toBe(0);
      expect(result.stdout + result.stderr).toMatch(/permission|approval/i);
      expect(results.filter((entry) => entry.command === curl && !entry.is_error)).toEqual([]);
    });
  }, 600000);

  it.skipIf(!dockerAvailable)("the npm guard refuses to turn install scripts on, and nothing is installed", async () => {
    const command = "npm install --ignore-scripts=false is-number@7.0.0";
    await runWithFakeModel([command], (_result, fakeLog, workDir) => {
      const refused = logEntries(fakeLog, "TOOL_RESULT").find((entry) => entry.command === command);
      expect(JSON.stringify(refused?.content)).toContain("brownout npm guard: refused");
      expect(fs.readFileSync(path.join(workDir, "package.json"), "utf8")).not.toContain("is-number");
      expect(fs.existsSync(path.join(workDir, "node_modules", "is-number"))).toBe(false);
      expect(fs.existsSync(path.join(workDir, "package-lock.json"))).toBe(false);
    });
  }, 600000);
});
