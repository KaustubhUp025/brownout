import { ImageShiftManifest, ManifestChange } from "../scout/scoreRisk.js";

export type FailureKind = "os-support" | "removed-tool" | "default-changed" | "version-upgrade";

export interface KnownSignature {
  id: string;
  pattern: RegExp;
  component: string;
  kind: FailureKind;
  versionCapture?: number;
  sourceUrl: string;
  note: string;
}

export interface SignatureMatch {
  signatureId: string;
  component: string;
  kind: FailureKind;
  sourceUrl: string;
  evidence: string[];
  note: string;
  confidence: number;
}

/** The npm tools the ubuntu-26.04 image no longer installs globally: the command, and the package that provides it. */
export const REMOVED_NPM_TOOLS: ReadonlyMap<string, string> = new Map([
  ["tsc", "typescript"],
  ["webpack", "webpack"],
  ["gulp", "gulp"],
  ["grunt", "grunt-cli"],
  ["parcel", "parcel"],
  ["lerna", "lerna"],
  ["newman", "newman"]
]);

/**
 * Runner annotation lines (`##[warning]`, `##[notice]`, `##[debug]`, `##[group]`) and npm `warn` lines.
 * They are the runner's or npm's own remarks, never the failure, so no match may rest on them.
 */
export function isAnnotationLine(line: string): boolean {
  return /##\[(?:warning|notice|debug|group)\]/.test(line) || /(?:^|\s)npm\s+warn\b/i.test(line);
}

/** How the shell reported the missing command: bash, `sh` (what an npm script runs in), or the `Unable to locate` form. */
export type MissingCommandForm = "bash" | "sh" | "executable";

export interface MissingCommand {
  command: string;
  form: MissingCommandForm;
  line: string;
}

// A plain command name: no path, no space, no quote.
const COMMAND_NAME = "[A-Za-z0-9][\\w+-]*(?:\\.[\\w+-]+)*";
const BASH_NOT_FOUND = new RegExp(`(?:^|:\\s)(${COMMAND_NAME}): command not found\\s*$`);
const SH_NOT_FOUND = new RegExp(`^[A-Za-z]+: \\d+: (${COMMAND_NAME}): not found\\s*$`);
const EXECUTABLE_NOT_FOUND = new RegExp(`Unable to locate executable file: (${COMMAND_NAME})(?![\\w+/-])`);
const EXIT_127 = /##\[error\]Process completed with exit code 127\b/;

/** The missing command a log line reports, in any of the three forms, or undefined. */
export function parseMissingCommand(line: string): MissingCommand | undefined {
  if (isAnnotationLine(line)) return undefined;
  const text = line.replace(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z\s?/, "").trim();
  const bash = BASH_NOT_FOUND.exec(text);
  if (bash) return { command: bash[1], form: "bash", line };
  const sh = SH_NOT_FOUND.exec(text);
  if (sh) return { command: sh[1], form: "sh", line };
  const executable = EXECUTABLE_NOT_FOUND.exec(text);
  if (executable) return { command: executable[1], form: "executable", line };
  return undefined;
}

/**
 * The command that failed the step: the last missing-command line before `##[error]Process completed with exit code 127.`
 * A probe that printed such a line and then failed otherwise, or a line that is not last, does not count.
 * `Unable to locate executable file` is the step's own failure and has no exit code line.
 */
export function findFailedMissingCommand(lines: string[]): MissingCommand | undefined {
  let last: MissingCommand | undefined;
  for (const line of lines) {
    const found = parseMissingCommand(line);
    if (found) {
      last = found;
    } else if (last && EXIT_127.test(line)) {
      return last;
    }
  }
  return last?.form === "executable" ? last : undefined;
}

function splitNames(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((name) => name.trim().toLowerCase())
    .filter(Boolean);
}

/** Every name a removed manifest item gives, whole and lower-cased, a combined entry split into its names. */
function removedNames(manifest: ImageShiftManifest): Map<string, ManifestChange> {
  const names = new Map<string, ManifestChange>();
  for (const change of manifest.changes.filter((c) => c.kind === "removed")) {
    for (const name of [change.component.trim().toLowerCase(), ...splitNames(change.component), ...splitNames(change.before)]) {
      if (!names.has(name)) names.set(name, change);
    }
  }
  return names;
}

const COMMAND_ALIASES: ReadonlyMap<string, string> = new Map([
  ["conda", "miniconda"],
  ["hg", "mercurial"]
]);

export const KNOWN_SIGNATURES: KnownSignature[] = [
  {
    id: "playwright-unsupported-os",
    pattern: /Playwright does not support (\w+) on (ubuntu[\d.]+-\w+)|Cannot install dependencies for (\S+) with Playwright ([\d.]+)/i,
    component: "playwright",
    kind: "os-support",
    sourceUrl: "https://github.com/olivierlacan/keep-a-changelog/issues/763",
    note: "Playwright browser installation fails on unsupported OS version"
  }
];

export function matchSignatures(excerpt: string, manifest?: ImageShiftManifest): SignatureMatch | null {
  if (!excerpt) return null;
  const lines = excerpt.split(/\r?\n/);

  // 1. Static signatures with real source URLs
  for (const sig of KNOWN_SIGNATURES) {
    const matchingLines: string[] = [];
    for (const line of lines) {
      if (sig.pattern.test(line)) {
        matchingLines.push(line);
      }
    }
    if (matchingLines.length > 0) {
      return {
        signatureId: sig.id,
        component: sig.component,
        kind: sig.kind,
        sourceUrl: sig.sourceUrl,
        evidence: matchingLines,
        note: sig.note,
        confidence: 0.95
      };
    }
  }

  if (!manifest) return null;

  // 2. The command that failed the step, cross-checked against the manifest's removed items, each name compared whole
  const failed = findFailedMissingCommand(lines);
  if (failed) {
    const cmdName = failed.command.toLowerCase();
    const names = removedNames(manifest);
    const packageName = REMOVED_NPM_TOOLS.get(cmdName);
    const matchedRemoved =
      names.get(cmdName) ??
      (packageName ? names.get(packageName) : undefined) ??
      (COMMAND_ALIASES.has(cmdName) ? names.get(COMMAND_ALIASES.get(cmdName)!) : undefined);
    if (matchedRemoved) {
      return {
        signatureId: `removed-tool-${cmdName}`,
        component: packageName ?? matchedRemoved.component,
        kind: "removed-tool",
        sourceUrl: manifest.sourceUrl || "https://github.com/actions/runner-images/issues/14226",
        evidence: [failed.line],
        note: matchedRemoved.note || `Command '${cmdName}' was removed in runner image`,
        confidence: 0.9
      };
    }
  }

  // 3. Version mismatch signatures for default-changed runtimes (Python, Node, Java, Go, Ruby)
  const defaultChangedRuntimes = manifest.changes.filter((c) => c.kind === "default-changed");
  for (const line of lines) {
    if (isAnnotationLine(line)) continue;
    for (const runtime of defaultChangedRuntimes) {
      const compName = runtime.component;
      const compRegex = new RegExp(`\\b${compName.replace(".", "\\.")}\\b`, "i");
      if (compRegex.test(line)) {
        const matchesBefore = runtime.before && line.includes(runtime.before);
        const matchesAfter = runtime.after && line.includes(runtime.after);
        const isVersionMismatch = /version mismatch|incompatible version|unsupported version/i.test(line);

        if (matchesBefore || matchesAfter || isVersionMismatch) {
          return {
            signatureId: `default-changed-${compName.toLowerCase().replace(/[^a-z0-9]/g, "-")}`,
            component: compName,
            kind: "default-changed",
            sourceUrl: manifest.sourceUrl || "https://github.com/actions/runner-images/issues/14226",
            evidence: [line],
            note: runtime.note || `Default version changed for ${compName}`,
            confidence: 0.85
          };
        }
      }
    }
  }

  return null;
}
