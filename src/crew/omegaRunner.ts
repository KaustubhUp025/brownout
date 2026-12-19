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
