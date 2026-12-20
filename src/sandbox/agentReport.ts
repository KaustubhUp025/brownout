// The `BROWNOUT_REPORT` line of sandbox/run-agent.cjs. It comes from a container that the agent controls,
// so every field is checked and nothing here is trusted beyond being text or a cost.
import { safeText } from "../util/redact.js";

export const REPORT_PREFIX = "BROWNOUT_REPORT ";
export const FINAL_TEXT_LIMIT = 4000;
export const REFUSED_COMMAND_LIMIT = 500;
/** 1000 USD: far above any real run. */
const COST_LIMIT_MICROS = 1_000_000_000;

export interface AgentReport {
  exitClassification?: string;
  costMicros?: number;
  sessionId?: string;
  finalText?: string;
  refusedCommand?: string;
}

function validText(value: unknown, maxLength: number): string | undefined {
  return typeof value === "string" && value.length > 0 && value.length <= maxLength ? value : undefined;
}

export function validSessionId(value: unknown): string | undefined {
  return typeof value === "string" && /^[\w.:-]{1,128}$/.test(value) && safeText(value) === value ? value : undefined;
}

export function validCost(value: unknown): number | undefined {
  return Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= COST_LIMIT_MICROS
    ? (value as number)
    : undefined;
}

function parseReport(json: string): AgentReport {
  let raw: Record<string, unknown>;
  try {
    raw = Object(JSON.parse(json));
  } catch {
    return {};
  }
  const classification = validText(raw.exitClassification, 40);
  const command = validText(raw.refusedCommand, REFUSED_COMMAND_LIMIT);
  return {
    exitClassification: classification && /^[a-z_]+$/.test(classification) ? classification : undefined,
    costMicros: validCost(raw.costMicros),
    sessionId: validSessionId(raw.sessionId),
    finalText: validText(raw.finalText, FINAL_TEXT_LIMIT),
    refusedCommand: command === undefined ? undefined : safeText(command, REFUSED_COMMAND_LIMIT)
  };
}

/** Takes the report lines out of `stderr`; the last one counts. */
export function takeReport(stderr: string): { stderr: string; report: AgentReport } {
  const kept: string[] = [];
  let json: string | undefined;
  for (const line of stderr.split("\n")) {
    if (!line.startsWith(REPORT_PREFIX)) {
      kept.push(line);
      continue;
    }
    json = line.slice(REPORT_PREFIX.length);
    // The wrapper starts its line with a line break of its own.
    if (kept.at(-1) === "") kept.pop();
  }
  return { stderr: kept.join("\n"), report: json === undefined ? {} : parseReport(json) };
}
