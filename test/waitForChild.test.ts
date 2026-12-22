import { spawn, type ChildProcess } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { waitForChild } from "./helpers/waitForChild.js";

const children: ChildProcess[] = [];

function start(code: string): { child: ChildProcess; logs: () => string } {
  const child = spawn(process.execPath, ["-e", code], { stdio: "pipe" });
  children.push(child);
  let text = "";
  child.stdout?.on("data", (d) => { text += d.toString(); });
  child.stderr?.on("data", (d) => { text += d.toString(); });
  return { child, logs: () => text };
}

afterEach(() => {
  for (const child of children.splice(0)) child.kill("SIGKILL");
});

describe("waitForChild", () => {
  it("returns as soon as the point is reached", async () => {
    const { child, logs } = start("console.log('ready'); setInterval(() => {}, 1000);");
    await waitForChild(child, () => logs().includes("ready"), "ready", logs);
    expect(child.exitCode).toBeNull();
  }, 60_000);

  it("fails at once when the child exits with code 3 first, naming the code and the logs", async () => {
    const { child, logs } = start("console.log('about to fail'); process.exit(3);");
    const began = Date.now();
    await expect(waitForChild(child, () => false, "the point", logs)).rejects.toThrow(/exited with code 3.*about to fail/s);
    expect(Date.now() - began).toBeLessThan(60_000);
  }, 60_000);

  it("names the signal when the child was killed by one", async () => {
    const { child, logs } = start("setInterval(() => {}, 1000);");
    const waiting = expect(waitForChild(child, () => false, "the point", logs)).rejects.toThrow(/signal SIGKILL/);
    child.kill("SIGKILL");
    await waiting;
  }, 60_000);

  it("accepts a point that was reached just before the child exited", async () => {
    const { child, logs } = start("console.log('done');");
    await waitForChild(child, () => logs().includes("done"), "done", logs);
  }, 60_000);

  it("kills a child that never gets there after a short limit", async () => {
    const { child, logs } = start("console.log('alive'); setInterval(() => {}, 1000);");
    const exited = new Promise((resolve) => child.once("exit", resolve));
    await expect(waitForChild(child, () => false, "never_point", logs, 300)).rejects.toThrow(
      /Timed out after \d+\.\d s.*never_point/s
    );
    await exited;
    expect(child.signalCode).toBe("SIGKILL");
  }, 60_000);

  it("fails at once for a program that does not exist", async () => {
    const child = spawn("brownout-no-such-program-39", [], { stdio: "pipe" });
    children.push(child);
    await expect(waitForChild(child, () => false, "the point", () => "")).rejects.toThrow(/could not be started.*ENOENT/s);
  }, 60_000);
});
