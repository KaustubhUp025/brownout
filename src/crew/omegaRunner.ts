import {
  AgentWorkflowRunner,
  OmegaRuntime,
  ToolRegistry
} from "@future-agi/omega-core";
import { CheckpointStore, OmegaEvent, omegaCheckpointSaver } from "../store/checkpointStore.js";
import { Ledger } from "../store/ledger.js";

export interface CreateWorkflowRunnerOptions {
  toolsList: any[];
  store: CheckpointStore;
  runKey: string;
  ledger: Ledger;
}

/** Throws the failed step's error unless the workflow run succeeded. */
export function assertRunSucceeded(
  result: { status: string; statusReason?: string; steps?: ReadonlyArray<{ status: string; nodeId: string; error?: string }> },
  label: string
): void {
  if (result.status === "succeeded") return;
  const failed = result.steps?.find((s) => s.status === "failed");
  const reason = failed
    ? `step ${failed.nodeId}: ${failed.error ?? "unknown error"}`
    : (result.statusReason ?? "unknown failure");
  throw new Error(`${label} workflow ${result.status}: ${reason}`);
}

export function createWorkflowRunner(options: CreateWorkflowRunnerOptions): AgentWorkflowRunner {
  const { toolsList, store, runKey, ledger } = options;
  const toolRegistry = new ToolRegistry();
  for (const t of toolsList) {
    toolRegistry.register(t);
  }

  const runtime = new OmegaRuntime({ tools: toolRegistry });
  const saver = omegaCheckpointSaver(store, runKey);
  const onEvent = (event: OmegaEvent) => {
    if (event?.kind) {
      ledger.append("omega", event.kind, { superstep: event.superstep, nodeId: event.nodeId });
    }
    saver(event);
  };

  return new AgentWorkflowRunner({ runtime, onEvent });
}
