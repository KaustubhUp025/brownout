// The paid agent runs of one migration: one limit for every reason to retry, and the cost of all of them.
import { CheckpointStore } from "../store/checkpointStore.js";

export const DEFAULT_MAX_ATTEMPTS = 2;

interface AgentRunState {
  /** Extra runs allowed after the first. */
  maxAttempts: number;
  runs: number;
  costMicros: number;
}

export const agentRunsKey = (runKey: string) => `${runKey}:agent-runs`;

export class AgentRuns {
  private constructor(
    private readonly state: AgentRunState,
    private readonly persist: (state: AgentRunState) => void = () => {}
  ) {}

  static inMemory(maxAttempts = DEFAULT_MAX_ATTEMPTS): AgentRuns {
    return new AgentRuns({ maxAttempts, runs: 0, costMicros: 0 });
  }

  /** Runs counted before a crash or a resume stay counted. Without `maxAttempts`, the saved limit holds. */
  static saved(store: CheckpointStore, runKey: string, maxAttempts?: number): AgentRuns {
    const key = agentRunsKey(runKey);
    const before = store.load<AgentRunState>(key);
    const state = {
      maxAttempts: maxAttempts ?? before?.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
      runs: before?.runs ?? 0,
      costMicros: before?.costMicros ?? 0
    };
    return new AgentRuns(state, (next) => store.save(key, next));
  }

  get used(): number {
    return this.state.runs;
  }

  get left(): number {
    return Math.max(0, this.state.maxAttempts + 1 - this.state.runs);
  }

  get costMicros(): number {
    return this.state.costMicros;
  }

  /** Counts a run before it is paid for, so that a crash cannot forget it. */
  start(): void {
    if (this.left === 0) {
      throw new Error(
        `No agent run left: ${this.state.runs} used, --max-attempts ${this.state.maxAttempts}. Raise it or pass --fresh.`
      );
    }
    this.state.runs++;
    this.persist(this.state);
  }

  finish(costMicros: number): void {
    this.state.costMicros += costMicros;
    this.persist(this.state);
  }
}
