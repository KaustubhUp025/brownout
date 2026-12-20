// Time limits and container cleanup, with a fake child_process: nothing here runs git, gh or docker.
import { execFile } from "node:child_process";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DockerLockfileRegenerator } from "../src/boundary/lockfileRules.js";
import { GhCliClient } from "../src/github/gh.js";
import { PROCESS_LABEL, removeContainersBeforeExit } from "../src/sandbox/containers.js";
import { DockerSandboxRunner } from "../src/sandbox/runner.js";
import { CommandTimeoutError, runDocker, runGit } from "../src/util/exec.js";

vi.mock("node:child_process", async (original) => ({ ...(await original<object>()), execFile: vi.fn() }));

vi.mock("../src/sandbox/tirionResult.js", () => ({
  executeTirionSubagentAttempt: async () => ({ status: "timed_out", exitCode: 124 })
}));

const fake = execFile as unknown as ReturnType<typeof vi.fn>;
/** `killed` names the docker or gh subcommand that runs into its time limit. */
let killed: string;

beforeEach(() => {
  killed = "";
  fake.mockReset();
  fake.mockImplementation((_cmd, args: string[], _options, cb) => {
    if (args[0] === killed) return cb(Object.assign(new Error("Command failed"), { killed: true }));
    cb(null, { stdout: args[0] === "ps" ? "c1\nc2\n" : "ok", stderr: "" });
  });
});

const calls = () => fake.mock.calls.map((c) => c[1] as string[]);

describe("time limits", () => {
  it("limits git and docker commands, and keeps git from asking for a login", async () => {
    await runGit(["push"]);
    await runDocker(["build", "."]);
    await runDocker(["info"]);

    expect(fake.mock.calls.map((c) => c[2].timeout)).toEqual([300_000, 1_200_000, 60_000]);
    expect(fake.mock.calls[0][2].env).toMatchObject({ GIT_TERMINAL_PROMPT: "0", PATH: process.env.PATH });
  });

  it("names the command and the limit, not the arguments", async () => {
    killed = "network";

    await expect(runDocker(["network", "rm", "secret"])).rejects.toThrow(/^docker timed out after 60 s$/);
  });

  it("keeps the original error when the output is too large", async () => {
    const tooLarge = Object.assign(new Error("stdout maxBuffer exceeded"), { killed: true, code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" });
    fake.mockImplementation((_cmd, _args, _options, cb) => cb(tooLarge));

    await expect(runGit(["log"])).rejects.toBe(tooLarge);
  });

  it("repeats a timed out gh read, never a write", async () => {
    let attempts = 0;
    const gh = new GhCliClient(undefined, async () => {
      attempts++;
      throw new CommandTimeoutError("gh", 120_000);
    });

    await expect(gh.createIssueComment("o/r", 1, "hi")).rejects.toThrow("timed out");
    expect(attempts).toBe(1);
    await expect(gh.getDefaultBranch("o/r")).rejects.toThrow("timed out");
    expect(attempts).toBe(4);
  });
});

describe("container cleanup", () => {
  it("removes the lockfile run's own containers after a time limit and keeps the original error", async () => {
    killed = "run";

    const run = new DockerLockfileRegenerator().regenerate({ approvedPkgStr: "{}" });

    await expect(run).rejects.toThrow("docker timed out after 300 s");
    const ps = calls().find((args) => args[0] === "ps")!;
    expect(ps).toContain(`label=${PROCESS_LABEL}`);
    expect(ps.join(" ")).toContain("label=brownout.run=lockfile-");
    expect(calls()).toContainEqual(["rm", "-f", "c1", "c2"]);
  });

  it("removes the agent run's own containers after a time limit", async () => {
    await new DockerSandboxRunner().runAttempt({ workDir: ".", taskFilePath: "task.md", runKey: "agent-run" });

    const own = ["--filter", `label=${PROCESS_LABEL}`, "--filter", "label=brownout.run=agent-run"];
    expect(calls()).toContainEqual(["ps", "-aq", ...own]);
  });

  it("removes only this process's containers before exiting", async () => {
    await removeContainersBeforeExit();

    expect(calls()).toEqual([["ps", "-aq", "--filter", `label=${PROCESS_LABEL}`], ["rm", "-f", "c1", "c2"]]);
  });

  it("gives up when docker does not answer", async () => {
    fake.mockImplementation(() => {});

    await expect(removeContainersBeforeExit(20)).resolves.toBeUndefined();
  });
});
