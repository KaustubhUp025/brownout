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

const reasonOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** A missing file is an empty config; a file that cannot be read or is not valid JSON is an error. */
export function loadConfig(configPath = "brownout.config.json"): BrownoutConfig {
  const fullPath = path.resolve(process.cwd(), configPath);
  if (fs.existsSync(fullPath)) {
    let raw: string;
    try {
      raw = fs.readFileSync(fullPath, "utf8");
    } catch (err: unknown) {
      throw new Error(`Cannot read ${configPath}: ${reasonOf(err)}`);
    }
    let parsed: { targets?: unknown } | null;
    try {
      parsed = JSON.parse(raw);
    } catch (err: unknown) {
      throw new Error(`${configPath} is not valid JSON: ${reasonOf(err)}`);
    }
    if (parsed && Array.isArray(parsed.targets)) {
      return parsed as BrownoutConfig;
    }
  }
  return { targets: [] };
}

/**
 * The branch a command works on, in this order: the one given (`--ref`), the `baseRef` of the repository in
 * the config, the default branch of the repository on GitHub. There is no fixed branch name.
 */
export async function resolveBaseRef(
  repo: string,
  given: string | undefined,
  defaultBranch: () => Promise<string>,
  configPath = "brownout.config.json"
): Promise<string> {
  const ref = given?.trim();
  if (ref) return ref;
  const configured = loadConfig(configPath).targets.find((target) => target.repo === repo)?.baseRef;
  return configured || defaultBranch();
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
  configPath = "brownout.config.json",
  baseRef = "main"
): void {
  if (!isRepoAllowed(repo, configPath)) {
    if (ledger) {
      ledger.append("allowlist", "refused", { repo });
    }
    const line = `{ "repo": ${JSON.stringify(repo)}, "baseRef": ${JSON.stringify(baseRef)} }`;
    throw new Error(
      `Repository '${repo}' is not in the target allowlist. ` +
        `Add this line to "targets" in ${configPath}: ${line} ` +
        "Brownout pushes branches and opens draft pull requests there."
    );
  }
}
