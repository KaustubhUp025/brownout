import { ParsedJob } from "./parseWorkflows.js";

export type RiskLevel = "high" | "medium" | "low" | "none";

export interface ManifestChange {
  component: string;
  kind: "upgraded" | "removed" | "default-changed" | "os";
  before?: string;
  after?: string;
  note?: string;
}

export interface ImageShiftManifest {
  from: string;
  to: string;
  sourceUrl: string;
  changes: ManifestChange[];
}

export interface ScoredJob {
  job: string;
  workflowPath: string;
  label: string;
  risk: RiskLevel;
  reasons: string[];
}

const RISK_WEIGHTS: Record<RiskLevel, number> = {
  high: 3,
  medium: 2,
  low: 1,
  none: 0
};

interface RuleResult {
  risk: RiskLevel;
  reason: string;
}

export function scoreJobRisk(job: ParsedJob, manifest: ImageShiftManifest): ScoredJob {
  const osEntry = manifest.changes.find((c) => c.kind === "os") || {
    component: "ubuntu",
    kind: "os",
    before: manifest.from,
    after: manifest.to,
    note: `OS release upgrade from ${manifest.from} to ${manifest.to}`
  };

  const runsOnLabel = job.runsOn || "unresolved";
  const isInScope =
    runsOnLabel.toLowerCase() === "ubuntu-latest" ||
    runsOnLabel.toLowerCase() === manifest.from.toLowerCase();

  if (!isInScope) {
    return {
      job: job.id,
      workflowPath: job.workflowPath,
      label: runsOnLabel,
      risk: "none",
      reasons: [`Job runs-on ('${runsOnLabel}') is not in scope for ${manifest.from} -> ${manifest.to} shift`]
    };
  }

  const matchedResults: RuleResult[] = [];

  // Check run commands for OS-coupled or removed software installation
  for (const cmd of job.runCommands) {
    const cmdLower = cmd.toLowerCase();

    if (cmdLower.includes("--with-deps")) {
      matchedResults.push({
        risk: "high",
        reason: `OS change ${osEntry.before} -> ${osEntry.after}: Playwright --with-deps installs OS-coupled packages`
      });
    } else if (/\bapt-get\b|\bapt\s+install\b/.test(cmdLower)) {
      matchedResults.push({
        risk: "high",
        reason: `OS change ${osEntry.before} -> ${osEntry.after}: command uses apt package manager`
      });
    }

    // Removed tools in run commands
    const removedChanges = manifest.changes.filter((c) => c.kind === "removed");
    for (const removed of removedChanges) {
      const compLower = removed.component.toLowerCase();
      if (
        (compLower === "miniconda" && /\bconda\b/.test(cmdLower)) ||
        (compLower === "julia" && /\bjulia\b/.test(cmdLower)) ||
        (compLower === "fastlane" && /\bfastlane\b/.test(cmdLower)) ||
        (compLower === "mercurial" && /\bhg\b/.test(cmdLower)) ||
        (compLower === "pulumi" && /\bpulumi\b/.test(cmdLower))
      ) {
        matchedResults.push({
          risk: "high",
          reason: `Removed component '${removed.component}': command references '${removed.component}'`
        });
      }
    }
  }

  // Check default-changed runtimes and setup pins
  const defaultChangedRuntimes: Array<{ component: string; setupKey: string; pattern: RegExp }> = [
    { component: "Ruby", setupKey: "ruby-version", pattern: /\bruby\b|\brake\b|\bbundle\b/i },
    { component: "Node.js", setupKey: "node-version", pattern: /\bnode\b|\bnpm\b|\bnpx\b|\byarn\b|\bpnpm\b/i },
    { component: "Python", setupKey: "python-version", pattern: /\bpython\b|\bpip\b/i },
    { component: "Java", setupKey: "java-version", pattern: /\bjava\b|\bmvn\b|\bgradle\b/i },
    { component: "Go", setupKey: "go-version", pattern: /\bgo\b/i }
  ];

  for (const runtime of defaultChangedRuntimes) {
    const manifestChange = manifest.changes.find(
      (c) => c.kind === "default-changed" && c.component.toLowerCase() === runtime.component.toLowerCase()
    );

    if (!manifestChange) continue;

    const pinnedVersion = job.setupInputs[runtime.setupKey];
    const isRuntimeUsed =
      pinnedVersion !== undefined ||
      job.usesActions.some((act) => act.toLowerCase().includes(`setup-${runtime.component.toLowerCase().replace(".js", "")}`)) ||
      job.runCommands.some((cmd) => runtime.pattern.test(cmd));

    if (pinnedVersion) {
      matchedResults.push({
        risk: "low",
        reason: `Explicitly pinned ${runtime.component} version (${pinnedVersion}) via setup action`
      });
    } else if (isRuntimeUsed) {
      matchedResults.push({
        risk: "medium",
        reason: `Default version changed for ${runtime.component} (${manifestChange.before || "previous"} -> ${manifestChange.after || "new"}): no explicit setup pin`
      });
    }
  }

  if (matchedResults.length === 0) {
    return {
      job: job.id,
      workflowPath: job.workflowPath,
      label: runsOnLabel,
      risk: "none",
      reasons: ["No risk factors identified for runner shift"]
    };
  }

  // Find max risk level
  let highestRisk: RiskLevel = "none";
  for (const res of matchedResults) {
    if (RISK_WEIGHTS[res.risk] > RISK_WEIGHTS[highestRisk]) {
      highestRisk = res.risk;
    }
  }

  // Deduplicate reasons
  const reasons = Array.from(new Set(matchedResults.map((r) => r.reason)));

  return {
    job: job.id,
    workflowPath: job.workflowPath,
    label: runsOnLabel,
    risk: highestRisk,
    reasons
  };
}

export function sortScoredJobs(jobs: ScoredJob[]): ScoredJob[] {
  return [...jobs].sort((a, b) => {
    const weightDiff = RISK_WEIGHTS[b.risk] - RISK_WEIGHTS[a.risk];
    if (weightDiff !== 0) return weightDiff;
    return a.job.localeCompare(b.job);
  });
}
