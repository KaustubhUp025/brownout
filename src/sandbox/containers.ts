// A container goes on running when the `docker run` command that started it is stopped.
import crypto from "node:crypto";
import { runDocker } from "../util/exec.js";
import { safeText } from "../util/redact.js";

export const RUN_LABEL = "brownout.run";
/** Marks the containers this process started, so that cleaning up never touches another process's. */
export const PROCESS_LABEL = `brownout.process=${crypto.randomUUID()}`;
const STOP_LIMIT_MS = 10_000;

/** Removes the containers that carry all of the labels. */
export async function removeContainers(...labels: string[]): Promise<void> {
  const filters = labels.flatMap((label) => ["--filter", `label=${label}`]);
  const { stdout } = await runDocker(["ps", "-aq", ...filters]);
  const ids = stdout.trim().split(/\s+/).filter(Boolean);
  if (ids.length > 0) await runDocker(["rm", "-f", ...ids]);
}

/** Removes what this process started, for one run or for all. Never throws, so the original error stays. */
export async function removeStartedContainers(runSlug?: string): Promise<void> {
  const run = runSlug ? [`${RUN_LABEL}=${runSlug}`] : [];
  try {
    await removeContainers(PROCESS_LABEL, ...run);
  } catch (err: unknown) {
    console.error(`Could not remove sandbox containers: ${safeText(err instanceof Error ? err.message : err)}`);
  }
}

/** For a process that is about to end: gives up after a limit, so that stopping cannot hang. */
export async function removeContainersBeforeExit(limitMs = STOP_LIMIT_MS): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const gaveUp = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, limitMs);
  });
  await Promise.race([removeStartedContainers(), gaveUp]);
  clearTimeout(timer);
}
