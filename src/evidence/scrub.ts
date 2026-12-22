// The evidence files are published: every string in them passes here first.
import { hideLocalPaths } from "../util/localPaths.js";
import { safeData } from "../util/redact.js";

/** Long enough for a diff line or a command; no evidence value needs more. */
const MAX_LENGTH = 2000;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
/** A home folder of another machine, which `hideLocalPaths` does not know. */
const FOREIGN_HOME = /(?<![\w.-])(?:[A-Za-z]:[\\/]+Users[\\/]+|\/home\/|\/Users\/)[^\s"'`<>|()]*/g;

function withoutPersonal(value: unknown): unknown {
  if (typeof value === "string") {
    return hideLocalPaths(value).replace(FOREIGN_HOME, "<path>").replace(EMAIL, "[REDACTED]");
  }
  if (Array.isArray(value)) return value.map(withoutPersonal);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, withoutPersonal(item)]));
}

/** A copy of `value` with no local path, key, email address or control character. */
export function scrub<T>(value: T): T {
  return safeData(withoutPersonal(value), MAX_LENGTH) as T;
}
