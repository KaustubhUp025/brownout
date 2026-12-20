import { MODEL_KEY_ENV } from "../config/model.js";
import { sanitizeTerminalOutput } from "./sanitize.js";

export const WEBHOOK_ENV = "BROWNOUT_WEBHOOK_URL";

/** Keys of other services; `sanitizeTerminalOutput` takes care of Anthropic's. */
const OTHER_KEYS = /gh[opsu]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|AKIA[0-9A-Z]{16}|AIza[\w-]{35}|xox[bp]-[0-9A-Za-z-]+/g;
/** Shorter values are no real secret, and replacing them would garble ordinary text. */
const MIN_SECRET_LENGTH = 8;

/** `safeText` for every string and key in `value`. */
export function safeData(value: unknown, maxLength = 4000): unknown {
  if (typeof value === "string") return safeText(value, maxLength);
  if (Array.isArray(value)) return value.map((item) => safeData(item, maxLength));
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [safeText(key, maxLength), safeData(item, maxLength)])
  );
}

/** One line of text that is safe to store or show: no control or direction characters, keys or webhook addresses. */
export function safeText(value: unknown, maxLength = 500): string {
  const webhook = process.env[WEBHOOK_ENV]?.trim();
  const modelKey = process.env[MODEL_KEY_ENV]?.trim();
  let text = String(value);
  if (webhook) text = text.split(webhook).join("[REDACTED]");
  if (modelKey && modelKey.length >= MIN_SECRET_LENGTH) text = text.split(modelKey).join("[REDACTED]");
  text = text
    .replace(/https?:\/\/hooks\.slack\.com\/[^\s"'<>)]*/gi, "[REDACTED]")
    .replace(/[\r\n\t\u2028\u2029]+/g, " ")
    .replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(OTHER_KEYS, "[REDACTED]");
  return sanitizeTerminalOutput(text).slice(0, maxLength);
}
