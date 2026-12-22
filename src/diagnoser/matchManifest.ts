import { ImageShiftManifest, ManifestChange } from "../scout/scoreRisk.js";
import { isAnnotationLine } from "./signatures.js";

export interface ManifestMatch {
  component: string;
  kind: ManifestChange["kind"];
  sourceUrl: string;
  evidenceLines: string[];
  manifestChange: ManifestChange;
  confidence: number;
}

export function matchManifest(excerpt: string, manifest: ImageShiftManifest): ManifestMatch | null {
  if (!excerpt || !manifest || !Array.isArray(manifest.changes)) {
    return null;
  }

  const lines = excerpt.split(/\r?\n/);

  for (const change of manifest.changes) {
    if (change.kind === "os") continue;
    const comp = change.component;
    const escapedComp = comp.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&");
    const compRegex = new RegExp(`\\b${escapedComp}\\b`, "i");

    const matchingLines: string[] = [];
    for (const line of lines) {
      if (!isAnnotationLine(line) && compRegex.test(line)) {
        matchingLines.push(line);
      }
    }

    if (matchingLines.length > 0) {
      return {
        component: change.component,
        kind: change.kind,
        sourceUrl: manifest.sourceUrl,
        evidenceLines: matchingLines,
        manifestChange: change,
        confidence: 0.75
      };
    }
  }

  return null;
}
