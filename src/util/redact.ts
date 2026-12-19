import { sanitizeTerminalOutput } from "./sanitize.js";

export const WEBHOOK_ENV = "BROWNOUT_WEBHOOK_URL";

/** One line of text that is safe to store or show: no control or direction characters, keys or webhook addresses. */
export function safeText(value: unknown, maxLength = 500): string {
  const webhook = process.env[WEBHOOK_ENV]?.trim();
  let text = String(value);
  if (webhook) text = text.split(webhook).join("[REDACTED]");
  text = text
    .replace(/https?:\/\/hooks\.slack\.com\/[^\s"'<>)]*/gi, "[REDACTED]")
    .replace(/[\r\n\t\u2028\u2029]+/g, " ")
    .replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, "");
  return sanitizeTerminalOutput(text).slice(0, maxLength);
}
