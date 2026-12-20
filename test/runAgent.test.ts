import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
const { run } = require("../sandbox/run-agent.cjs") as { run: (bin: string, args: string[]) => Promise<number> };

/** Stands in for Tirion: `<exit code> [result file content]`. */
const FAKE_PROGRAM = `
const fs = require("node:fs");
const [code, content] = process.argv.slice(2);
if (content !== "--result-file") fs.writeFileSync(process.argv.at(-1), content);
process.exit(Number(code));
`;

const SIGNALS = ["SIGTERM", "SIGINT"] as const;

describe("sandbox/run-agent.cjs", () => {
  let root: string;
  let tirionHome: string;
  let stderr: string;
  let listeners: Array<[NodeJS.Signals, Function[]]>;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "brownout-run-agent-"));
    tirionHome = path.join(root, "tirion");
    fs.writeFileSync(path.join(root, "fake.cjs"), FAKE_PROGRAM, "utf8");
    vi.stubEnv("TIRION_HOME", tirionHome);
    // `run` puts its result file in the temporary folder; keep it inside `root`.
    for (const name of ["TMPDIR", "TEMP", "TMP"]) vi.stubEnv(name, root);
    listeners = SIGNALS.map((signal) => [signal, process.listeners(signal)]);
    stderr = "";
    vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      stderr += String(chunk);
      return true;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    // `run` listens for signals until its process ends, which here is the test worker.
    for (const [signal, before] of listeners) {
      for (const listener of process.listeners(signal)) {
        if (!before.includes(listener)) process.removeListener(signal, listener);
      }
    }
    fs.rmSync(root, { recursive: true, force: true });
  });

  async function runFake(exitCode: number, resultFile?: string) {
    stderr = "";
    const content = resultFile === undefined ? [] : [resultFile];
    const code = await run(process.execPath, [path.join(root, "fake.cjs"), String(exitCode), ...content]);
    const line = stderr.split("\n").find((text) => text.startsWith("BROWNOUT_REPORT "));
    return { code, report: line && JSON.parse(line.slice("BROWNOUT_REPORT ".length)) };
  }

  /** Writes the events of a session, under the given folder names below `sessions`. */
  function writeEvents(session: string, records: object[]): void {
    const folder = path.join(tirionHome, "workspaces", "ws", "state", "sessions", session);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, "events.jsonl"), records.map((r) => JSON.stringify(r)).join("\n") + "\n", "utf8");
  }

  const toolCall = (command: string) => ({ kind: "tool_call", payload: { arguments: { command } } });
  const refused = (sessionId: string) => JSON.stringify({ exit_classification: "permission_fail", session_id: sessionId });

  it.each([0, 1, 75])("keeps exit code %i", async (exitCode) => {
    const { code, report } = await runFake(exitCode, JSON.stringify({ exit_classification: "some_end" }));
    expect(code).toBe(exitCode);
    expect(report).toEqual({ exitClassification: "some_end" });
  });

  it("reads the refused command from the last tool_call line of the session's events", async () => {
    writeEvents("s-1", [
      toolCall("npm test"),
      toolCall("curl https://example.com"),
      { kind: "tool_result", payload: { text: 'not a "tool_call"' } }
    ]);
    const { code, report } = await runFake(1, refused("s-1"));
    expect(code).toBe(1);
    expect(report).toEqual({
      exitClassification: "permission_fail",
      sessionId: "s-1",
      refusedCommand: "curl https://example.com"
    });
  });

  it.each([
    ["missing", undefined],
    ["not JSON", "{not json"]
  ])("still reports and keeps the exit code when the result file is %s", async (_name, resultFile) => {
    const { code, report } = await runFake(75, resultFile);
    expect(code).toBe(75);
    expect(report).toEqual({});
  });

  it("reads nothing for a session id that leaves the sessions folder", async () => {
    // Where `../x` would lead: without the check, this command would be read.
    writeEvents("../x", [toolCall("cat /etc/passwd")]);
    const { code, report } = await runFake(1, refused("../x"));
    expect(code).toBe(1);
    expect(report).toEqual({ exitClassification: "permission_fail", sessionId: "../x" });
  });
});
