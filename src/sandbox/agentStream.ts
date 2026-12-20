// Reads Tirion's `--format jsonl` stream. It keeps counts and the last events in short form, not the stream.
import { safeText } from "../util/redact.js";
import { FINAL_TEXT_LIMIT, validCost, validSessionId } from "./agentReport.js";

export interface AgentEvent {
  type: string;
  data?: unknown;
  ts_unix_ms?: number;
}

export interface ShortEvent {
  type: string;
  callId?: string;
  detail?: string;
  /** How many events of this type came in a row; only the chatty types are merged. */
  times?: number;
}

export const LAST_EVENTS = 20;
const LINE_LIMIT = 4 * 1024 * 1024;
const DETAIL_LIMIT = 200;
/** These come many at a time and would push everything else out of the last events. */
const MERGED = new Set(["reasoning_delta", "text_delta", "tool_progress"]);

/** `value` as an object, or an empty one. */
export function dataOf(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

const DETAILS: Record<string, (data: Record<string, unknown>) => unknown> = {
  tool_call_started: (d) => [d.name, dataOf(d.arguments).command].filter(Boolean).join(" "),
  tool_call_completed: (d) => d.status,
  tool_progress: (d) => d.elapsed_ms,
  provider_retry: (d) => d.delay_ms,
  approval_denied: (d) => `${d.tool_name}: ${d.reason}`,
  failed: (d) => d.message,
  run_outcome: (d) => dataOf(d.outcome).status
};

function parseEvent(line: string): AgentEvent | undefined {
  try {
    const value = JSON.parse(line.replace(/^\uFEFF/, ""));
    return typeof value?.type === "string" ? value : undefined;
  } catch {
    return undefined;
  }
}

function shortEvent({ type, data }: AgentEvent): ShortEvent {
  const fields = dataOf(data);
  const detail = Object.hasOwn(DETAILS, type) ? DETAILS[type](fields) : undefined;
  return {
    type: safeText(type, 40),
    ...(typeof fields.call_id === "string" ? { callId: safeText(fields.call_id, 80) } : {}),
    ...(detail === undefined ? {} : { detail: safeText(detail, DETAIL_LIMIT) })
  };
}

export class AgentStream {
  readonly counts = new Map<string, number>();
  readonly lastEvents: ShortEvent[] = [];
  sessionId?: string;
  costMicros?: number;
  /** The end of what the model said. */
  text = "";
  refused = false;
  private partial = "";

  constructor(private readonly onEvent: (event: AgentEvent) => void = () => {}) {}

  /** Model requests of the run. */
  get requests(): number {
    return this.counts.get("started") ?? 0;
  }

  push(chunk: string): void {
    const lines = (this.partial + chunk).split("\n");
    this.partial = lines.pop() ?? "";
    for (const line of lines) this.read(line);
    // A line without an end must not fill the memory; what is left of it will not parse.
    if (this.partial.length > LINE_LIMIT) this.partial = "";
  }

  /** Reads a last line that has no line break. */
  end(): void {
    if (this.partial) this.read(this.partial);
    this.partial = "";
  }

  private read(line: string): void {
    const event = parseEvent(line);
    if (!event) return;
    this.counts.set(event.type, (this.counts.get(event.type) ?? 0) + 1);
    this.collect(event);
    this.remember(event);
    this.onEvent(event);
  }

  private collect({ type, data }: AgentEvent): void {
    if (type === "stream_header") this.sessionId = validSessionId(dataOf(data).session_id);
    if (type === "session_usage") this.costMicros = validCost(dataOf(dataOf(data).cost).estimated_usd_micros);
    if (type === "text_delta" && typeof data === "string") this.text = (this.text + data).slice(-FINAL_TEXT_LIMIT);
    if (type === "approval_denied") this.refused = true;
  }

  private remember(event: AgentEvent): void {
    const next = shortEvent(event);
    const last = this.lastEvents.at(-1);
    if (last && MERGED.has(event.type) && last.type === next.type && last.callId === next.callId) {
      Object.assign(last, next, { times: (last.times ?? 1) + 1 });
      return;
    }
    this.lastEvents.push(next);
    if (this.lastEvents.length > LAST_EVENTS) this.lastEvents.shift();
  }
}
