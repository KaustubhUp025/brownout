import { ImageShiftManifest } from "../scout/scoreRisk.js";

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

  // 2. Command not found signature cross-checked against manifest removed items
  const cmdNotFoundRegex = /(\S+): command not found|Unable to locate executable file: (\S+)/i;
  const removedComponents = manifest.changes.filter((c) => c.kind === "removed");

  for (const line of lines) {
    const match = cmdNotFoundRegex.exec(line);
    if (match) {
      const cmdName = (match[1] || match[2]).toLowerCase();
      const matchedRemoved = removedComponents.find((c) => {
        const compLower = c.component.toLowerCase();
        return (
          compLower === cmdName ||
          compLower.includes(cmdName) ||
          cmdName.includes(compLower) ||
          (compLower === "miniconda" && cmdName === "conda") ||
          (compLower === "mercurial" && cmdName === "hg")
        );
      });
      if (matchedRemoved) {
        return {
          signatureId: `removed-tool-${cmdName}`,
          component: matchedRemoved.component,
          kind: "removed-tool",
          sourceUrl: manifest.sourceUrl || "https://github.com/actions/runner-images/issues/14226",
          evidence: [line],
          note: matchedRemoved.note || `Command '${cmdName}' was removed in runner image`,
          confidence: 0.9
        };
      }
    }
  }

  // 3. Version mismatch signatures for default-changed runtimes (Python, Node, Java, Go, Ruby)
  const defaultChangedRuntimes = manifest.changes.filter((c) => c.kind === "default-changed");
  for (const line of lines) {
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
