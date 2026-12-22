import type { ChildProcess } from "node:child_process";

/** How often `reached()` is checked. */
const POLL_MS = 50;

/** How long to wait for the output streams of an ended child to close (a grandchild can keep them open). */
const CLOSE_GRACE_MS = 1000;

/**
 * How long a child may take to get there. A slow PC can need far more than 15 seconds to start a child, so this limit
 * only ends a hang; it says nothing about the code.
 */
export const CHILD_WAIT_LIMIT_MS = 120_000;

/** Vitest time limit for a test that waits for such a child (the wait limit plus the rest of the test). */
export const CHILD_TEST_TIMEOUT_MS = 300_000;

/**
 * Waits until `reached()` is true for a child process.
 * - A child that exited or was killed by a signal before that is given up to 1 second to close its output streams, gets
 *   one last `reached()` check, then fails with the exit code or signal and the logs.
 * - A child that could not be started fails at once with the error.
 * - After `limitMs` the child is killed with SIGKILL and the wait fails with the seconds waited, the name and the logs.
 */
export async function waitForChild(
  child: ChildProcess,
  reached: () => boolean,
  name: string,
  logs: () => string,
  limitMs: number = CHILD_WAIT_LIMIT_MS
): Promise<void> {
  const started = Date.now();
  let spawnError: Error | undefined;
  let wake: (() => void) | undefined;
  const onError = (error: Error) => {
    spawnError = error;
    wake?.();
  };
  const onExit = () => wake?.();
  let closed = false;
  let closeWake: (() => void) | undefined;
  const onClose = () => {
    closed = true;
    closeWake?.();
  };
  child.on("error", onError);
  child.on("exit", onExit);
  child.on("close", onClose);
  let graceTimer: NodeJS.Timeout | undefined;

  /** After the child has ended: gives the output streams time to be read to the end, at most CLOSE_GRACE_MS. */
  const settleOutput = async () => {
    const streamsDone = child.stdio.every((stream) => !stream || stream.destroyed);
    if (closed || streamsDone) return;
    await new Promise<void>((resolve) => {
      closeWake = resolve;
      graceTimer = setTimeout(resolve, CLOSE_GRACE_MS);
    });
    clearTimeout(graceTimer);
    graceTimer = undefined;
    closeWake = undefined;
  };

  const sleep = () =>
    new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        wake = undefined;
        resolve();
      };
      const timer = setTimeout(done, POLL_MS);
      wake = done;
    });

  try {
    while (true) {
      if (reached()) return;
      if (spawnError) {
        throw new Error(`The child could not be started while waiting for ${name}: ${spawnError.message}. Logs: ${logs()}`);
      }
      if (child.exitCode !== null || child.signalCode !== null) {
        await settleOutput();
        if (reached()) return;
        const how = child.signalCode !== null ? `was killed by signal ${child.signalCode}` : `exited with code ${child.exitCode}`;
        throw new Error(`The child ${how} before it reached ${name}. Logs: ${logs()}`);
      }
      const waited = Date.now() - started;
      if (waited > limitMs) {
        child.kill("SIGKILL");
        throw new Error(`Timed out after ${(waited / 1000).toFixed(1)} s waiting for the child to reach ${name}. Logs: ${logs()}`);
      }
      await sleep();
    }
  } finally {
    child.off("error", onError);
    child.off("exit", onExit);
    child.off("close", onClose);
    clearTimeout(graceTimer);
    wake = undefined;
    closeWake = undefined;
  }
}
