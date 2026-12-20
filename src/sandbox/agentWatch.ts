// Says why a running agent must be stopped. It gets the run's events and a clock; it stops nothing itself.
import { AgentEvent, dataOf } from "./agentStream.js";

/** The default time limit of one agent run. */
export const RUN_LIMIT_SECS = 600;
export const SILENCE_LIMIT_MS = 180_000;
export const COMMAND_LIMIT_MS = 180_000;
/** The most that one announced provider retry may add to the silence limit. */
export const RETRY_DELAY_CAP_MS = 120_000;
/** A shell command stops the run when it starts this often in a row on an unchanged work copy. */
export const REPEAT_LIMIT = 3;
export const CHECK_INTERVAL_MS = 1000;

export type StopReason = "silent" | "command-timeout" | "repeated-command";

export interface WatchLimits {
  silenceMs: number;
  commandMs: number;
  retryDelayCapMs: number;
  repeats: number;
  /** How often the clock is looked at. */
  checkMs: number;
}

const DEFAULT_LIMITS: WatchLimits = {
  silenceMs: SILENCE_LIMIT_MS,
  commandMs: COMMAND_LIMIT_MS,
  retryDelayCapMs: RETRY_DELAY_CAP_MS,
  repeats: REPEAT_LIMIT,
  checkMs: CHECK_INTERVAL_MS
};

export class AgentWatch {
  readonly limits: WatchLimits;
  private lastEventAt: number;
  private retryUntil = 0;
  /** When each open shell call started and what it runs, by call id. */
  private readonly openCommands = new Map<string, { startedAt: number; command?: string }>();
  private series?: { command: string; hash: string; count: number };
  private reason?: StopReason;
  /** The command that hung or was repeated, when that is why the run must stop. */
  stoppedCommand?: string;

  constructor(
    private readonly workHash: () => string,
    limits: Partial<WatchLimits> = {},
    private readonly now: () => number = Date.now
  ) {
    this.limits = { ...DEFAULT_LIMITS, ...limits };
    this.lastEventAt = now();
  }

  observe(event: AgentEvent): void {
    this.lastEventAt = this.now();
    const data = dataOf(event.data);
    if (event.type === "provider_retry") this.expectRetry(Number(data.delay_ms));
    if (event.type === "tool_call_completed") this.openCommands.delete(String(data.call_id));
    if (event.type === "tool_call_started" && data.name === "shell") {
      const { command } = dataOf(data.arguments);
      const text = typeof command === "string" ? command : undefined;
      this.openCommands.set(String(data.call_id), { startedAt: this.lastEventAt, command: text });
      if (text !== undefined) this.countRepeat(text);
    }
  }

  /** Why the run must stop, or nothing. The first reason stays. */
  check(): StopReason | undefined {
    if (!this.reason) this.checkClock();
    return this.reason;
  }

  private stop(reason: StopReason, command?: string): void {
    if (this.reason) return;
    this.reason = reason;
    this.stoppedCommand = command;
  }

  private expectRetry(delayMs: number): void {
    if (!(delayMs > 0)) return;
    this.retryUntil = Math.max(this.retryUntil, this.lastEventAt + Math.min(delayMs, this.limits.retryDelayCapMs));
  }

  private countRepeat(command: string): void {
    const hash = this.workHash();
    if (this.series?.command === command && this.series.hash === hash) this.series.count++;
    else this.series = { command, hash, count: 1 };
    if (this.series.count >= this.limits.repeats) this.stop("repeated-command", command);
  }

  private checkClock(): void {
    const now = this.now();
    for (const { startedAt, command } of this.openCommands.values()) {
      if (now - startedAt >= this.limits.commandMs) return this.stop("command-timeout", command);
    }
    if (now - Math.max(this.lastEventAt, this.retryUntil) >= this.limits.silenceMs) this.stop("silent");
  }
}
