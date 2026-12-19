import fs from "node:fs";
import path from "node:path";
import { Ledger } from "./store/ledger.js";

export interface TargetConfig {
  repo: string;
  baseRef: string;
  /** SonarQube project key; `<owner>_<repo>` when not set. */
  sonarProjectKey?: string;
}

export interface BrownoutConfig {
  targets: TargetConfig[];
}

export function loadConfig(configPath = "brownout.config.json"): BrownoutConfig {
  const fullPath = path.resolve(process.cwd(), configPath);
  if (fs.existsSync(fullPath)) {
    try {
      const raw = fs.readFileSync(fullPath, "utf8");
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.targets)) {
        return parsed as BrownoutConfig;
      }
    } catch {
      // Return empty config if invalid JSON or unreadable
    }
  }
  return { targets: [] };
}

export function isRepoAllowed(repo: string, configPath = "brownout.config.json"): boolean {
  const envTargets = process.env.BROWNOUT_TARGETS;
  if (envTargets) {
    const list = envTargets.split(",").map((s) => s.trim()).filter(Boolean);
    if (list.includes(repo)) {
      return true;
    }
  }

  const config = loadConfig(configPath);
  return config.targets.some((target) => target.repo === repo);
}

export function sonarProjectKeyFor(repo: string, configPath = "brownout.config.json"): string {
  const target = loadConfig(configPath).targets.find((t) => t.repo === repo);
  return target?.sonarProjectKey ?? repo.replace("/", "_");
}

export function assertRepoAllowed(
  repo: string,
  ledger?: Ledger,
  configPath = "brownout.config.json"
): void {
  if (!isRepoAllowed(repo, configPath)) {
    if (ledger) {
      ledger.append("allowlist", "refused", { repo });
    }
    throw new Error(`Repository '${repo}' is not in the target allowlist.`);
  }
}
