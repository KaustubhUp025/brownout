import { Ledger } from "../store/ledger.js";

const ESC = String.fromCharCode(27);
const BEL = String.fromCharCode(7);
const CSI = String.fromCharCode(155);

// OSC sequences (titles, links), CSI sequences (colours, cursor) and the other escape sequences.
const TERMINAL_SEQUENCES = new RegExp(
  [
    String.raw`${ESC}\][^${BEL}${ESC}\n]*(?:${BEL}|${ESC}\\)`,
    String.raw`(?:${ESC}\[|${CSI})[0-?]*[ -/]*[@-~]`,
    `${ESC}[ -/]*[0-~]`
  ].join("|"),
  "g"
);

/** Removes colour codes and other terminal sequences, so that the text around them reads as written. */
export function stripTerminalSequences(str: string): string {
  return str.replace(TERMINAL_SEQUENCES, "");
}

export function sanitizeTerminalOutput(str: string): string {
  if (typeof str !== "string") {
    return "";
  }
  return str
    .replace(/sk-ant-[A-Za-z0-9_-]{8,}/g, "[REDACTED]")
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, "?");
}

/** A zero-width space after every `@`, so that GitHub notifies nobody. */
export function neutralizeMentions(text: string): string {
  return text.replace(/@/g, "@\u200b");
}

/** For text whose line breaks come from our own template; every value in it must be sanitised already. */
export function sanitizeLines(str: string): string {
  return str.split("\n").map(sanitizeTerminalOutput).join("\n");
}

export const COMPONENT_PATTERN = /^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/;

export function validateComponent(component: unknown, ledger?: Ledger): string {
  if (typeof component !== "string" || !component) {
    return "unknown";
  }
  const compLower = component.trim().toLowerCase();
  if (COMPONENT_PATTERN.test(compLower)) {
    return compLower;
  }
  if (ledger) {
    ledger.append("component_validation", "rejected", {
      component,
      normalized: "unknown"
    });
  }
  return "unknown";
}

