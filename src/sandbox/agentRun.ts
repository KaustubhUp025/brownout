// One Tirion process under watch: its events go to the watch, and the session is cancelled when it says so.
import { LocalSandbox, SubagentProfile, SubagentRunResult, SubagentSupervisor } from "@future-agi/omega-core";
import { AgentStream } from "./agentStream.js";
import { AgentWatch, StopReason, WatchLimits } from "./agentWatch.js";
import { hashWorkCopy } from "./workHash.js";

/** Past this much output no more chunks arrive, and the watch would take that for silence. */
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

export interface WatchedRunOptions {
  profile: SubagentProfile;
  task: string;
  workDir: string;
  limits?: Partial<WatchLimits>;
}

export interface WatchedRun {
  result: SubagentRunResult;
  stream: AgentStream;
  /** Set when the watch cancelled the run. */
  stopReason?: StopReason;
  /** The command that hung or was repeated. */
  stoppedCommand?: string;
}

export async function runWatched({ profile, task, workDir, limits }: WatchedRunOptions): Promise<WatchedRun> {
  const watch = new AgentWatch(() => hashWorkCopy(workDir), limits);
  const stream = new AgentStream((event) => watch.observe(event));
  // The run is Brownout's own, so the depth of an agent that may have started Brownout does not count.
  const supervisor = new SubagentSupervisor({ maxDepth: Infinity });
  let sessionId: string | undefined;
  let stopReason: StopReason | undefined;

  const stopIfDue = () => {
    if (stopReason || !sessionId) return;
    stopReason = watch.check();
    if (stopReason) void supervisor.cancel(sessionId, stopReason);
  };

  const session = await supervisor.start({
    task,
    profile,
    sandbox: new LocalSandbox({ mode: "local", root: workDir, inheritEnv: false, maxOutputBytes: MAX_OUTPUT_BYTES }),
    parent: { agentId: "brownout-migrator" },
    onStdoutChunk: (chunk) => {
      stream.push(chunk);
      stopIfDue();
    }
  });
  sessionId = session.id;
  const timer = setInterval(stopIfDue, watch.limits.checkMs);
  timer.unref();

  try {
    const record = await supervisor.wait(session.id);
    stream.end();
    if (!record.result) throw new Error(`Tirion did not run: ${record.error ?? record.status}`);
    return { result: record.result, stream, stopReason, stoppedCommand: stopReason && watch.stoppedCommand };
  } finally {
    clearInterval(timer);
  }
}
