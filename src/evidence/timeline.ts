// `timeline.json`: the Omega events, handoffs, stages, Guard steps and night events, in time order.
import { DrillIndex } from "./drill.js";
import { Kind, Line, Runs, Source, lineSource, shaOrNull, sortBy, textOrNull } from "./types.js";

export interface TimelineRecord {
  kind: Kind;
  at: string;
  workflow: string | null;
  stage: string | null;
  event: string;
  checkpointId: string | null;
  repo: string | null;
  sha: string | null;
  handoff: { from: string; to: string; payloadKeys: string[] } | null;
  source: Source;
}

/** By the first part of a run id, and by the name of a night's stage. */
const WORKFLOWS: Record<string, string> = {
  scout: "scout-workflow",
  canary: "canary-workflow",
  recheck: "canary-workflow",
  diagnoser: "diagnoser-workflow",
  diagnose: "diagnoser-workflow",
  migrator: "migrator-workflow",
  migrate: "migrator-workflow",
  verify: "verifier-workflow"
};

const NIGHT_EVENT = /^(omega\.|night\.|stage\.)|^cycle\.recheck$|^guard\./;

function included({ step, event }: Line): boolean {
  if (step === "night") return NIGHT_EVENT.test(event);
  return step === "omega" || step === "guard" || step.startsWith("guard.");
}

function eventName({ step, event }: Line): string {
  if (step === "omega") return event.replace(/^workflow\./, "");
  if (step === "night") return event.replace(/^(omega|night)\./, "");
  return `${step}.${event}`;
}

function stageOf({ step, data }: Line): string | null {
  if (step === "omega") return textOrNull(data.nodeId);
  if (step !== "night") return "guard";
  return textOrNull(data.stage) ?? textOrNull(data.to);
}

function workflowOf({ step, runId, data }: Line): string | null {
  if (step === "omega") return WORKFLOWS[runId.split(/[:-]/)[0]] ?? null;
  if (step !== "night") return null;
  return WORKFLOWS[String(data.stage ?? data.to)] ?? null;
}

function handoffOf({ event, data }: Line): TimelineRecord["handoff"] {
  if (event !== "omega.handoff") return null;
  const keys = Array.isArray(data.payloadKeys) ? data.payloadKeys.map(String) : [];
  return { from: String(data.from), to: String(data.to), payloadKeys: keys };
}

function record(line: Line, kind: Kind): TimelineRecord {
  const { data, runId } = line;
  return {
    kind,
    at: line.ts,
    workflow: workflowOf(line),
    stage: stageOf(line),
    event: eventName(line),
    checkpointId: textOrNull(data.checkpointId),
    repo: textOrNull(data.repo) ?? /:([\w.-]+\/[\w.-]+)(?::|$)/.exec(runId)?.[1] ?? null,
    sha: shaOrNull(data.sha) ?? shaOrNull(data.fixSha) ?? shaOrNull(data.baseSha) ?? /:([0-9a-f]{40}):/.exec(runId)?.[1] ?? null,
    handoff: handoffOf(line),
    source: lineSource(line)
  };
}

export function buildTimeline(runs: Runs, drills: DrillIndex): TimelineRecord[] {
  const records = runs.lines.filter(included).map((line) => record(line, drills.kindOf(line)));
  return sortBy(records, (r) => [r.at, r.repo, r.source.file, r.source.line]);
}
