import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AgentStream } from "../src/sandbox/agentStream.js";
import { AgentWatch } from "../src/sandbox/agentWatch.js";
import { executeTirionSubagentAttempt } from "../src/sandbox/tirionResult.js";
import { Ledger } from "../src/store/ledger.js";

const shell = (id: string) => ({ type: "tool_call_started", data: { call_id: id, name: "shell", arguments: { command: "npm test" } } });

async function attempt(mode: string) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "brownout-watch-"));
  const workDir = path.join(root, "work");
  fs.mkdirSync(workDir);
  fs.writeFileSync(path.join(root, "task.md"), "# Task", "utf8");
  const ledger = new Ledger({ runId: "watch", runsDir: path.join(root, "runs") });
  const result = await executeTirionSubagentAttempt({
    command: process.execPath,
    args: [path.resolve("test/fixtures/fakeTirion.js"), "-C", workDir],
    env: { FAKE_TIRION_MODE: mode },
    workDir,
    taskFilePath: path.join(root, "task.md"),
    provider: "anthropic",
    model: "m",
    timeoutSecs: 30,
    ledger,
    subagentId: "t",
    subagentName: "t",
    limits: { silenceMs: 2000, commandMs: 1000, checkMs: 50 }
  });
  return { root, result, ledger };
}

describe("agent stream and watch", () => {
  it("reads split events, a BOM and skips what is not JSON", () => {
    const stream = new AgentStream();
    stream.push('\uFEFF{"type":"started"}\nnot json\n{"type":"sta');
    stream.push('rted"}\n');
    expect(stream.requests).toBe(2);
  });

  it("applies the silence, retry and command limits", () => {
    let now = 0;
    const watch = () => new AgentWatch(() => "h", {}, () => now);
    const silent = watch();
    now = 179_000;
    expect(silent.check()).toBeUndefined();
    now = 180_000;
    expect(silent.check()).toBe("silent");

    now = 0;
    const retry = watch();
    retry.observe({ type: "provider_retry", data: { delay_ms: 60_000 } });
    now = 239_000;
    expect(retry.check()).toBeUndefined();

    now = 0;
    const hung = watch();
    hung.observe(shell("a"));
    for (now = 1000; now < 180_000; now += 1000) hung.observe({ type: "tool_progress", data: { call_id: "a" } });
    expect(hung.check()).toBe("command-timeout");
  });

  it("stops a repeated command only when nothing changed", () => {
    let version = 0;
    const edited = new AgentWatch(() => String(version));
    for (let i = 0; i < 18; i++, version++) edited.observe(shell(`c${i}`));
    expect(edited.check()).toBeUndefined();
    const same = new AgentWatch(() => "h");
    for (let i = 0; i < 3; i++) same.observe(shell(`c${i}`));
    expect(same.check()).toBe("repeated-command");
  });

  it.each([
    ["silent", "silent"],
    ["hung-command", "command-timeout"],
    ["repeat-command", "repeated-command"]
  ])("stops a %s run and ends the process", async (mode, reason) => {
    const { root, result } = await attempt(mode);
    expect(result.stopReason).toBe(reason);
    expect(result.exitCode).not.toBe(0);
    const pid = Number(fs.readFileSync(path.join(root, ".fake_tirion_pid"), "utf8"));
    expect(() => process.kill(pid, 0)).toThrow();
  }, 20_000);

  it("puts the refused command into the ledger", async () => {
    const { result, ledger } = await attempt("permission-fail");
    expect(result.stderr).not.toContain("BROWNOUT_REPORT");
    const finished = ledger.read().find((r) => r.step === "tirion.finished");
    expect(finished?.data).toMatchObject({ refusedCommand: "curl https://example.com" });
  }, 20_000);
});
