// `brownout ready-setup`: prepares a fork so GitHub, not Brownout, decides when a fix merges.
// It creates `ready/<label>`, allows auto-merge and keeps one ruleset on `ready/*` that needs the Guard and SonarQube.
import { assertRepoAllowed, resolveBaseRef } from "../config.js";
import type { GitHubClient, RepoInfo, Ruleset, RulesetBody } from "../github/gh.js";
import { GUARD_CONTEXT, READY_PREFIX, READY_RULESET, SONAR_CONTEXT, SONAR_INTEGRATION_ID, readyBranchName } from "../github/ready.js";
import { Ledger } from "../store/ledger.js";
import { REPO_PATTERN, assertImageLabel } from "../verifier/inputs.js";

export const DEFAULT_REQUIRED_CONTEXTS = [GUARD_CONTEXT, SONAR_CONTEXT];
const MAX_CONTEXT_LENGTH = 200;

export interface ReadySetupOptions {
  repo: string;
  to: string;
  /** Replaces the default required status checks. */
  require?: string[];
  /** The branch `ready/<label>` is created from (`--ref`). */
  ref?: string;
  gh: GitHubClient;
  runsDir?: string;
}

export interface ReadySetupResult {
  repo: string;
  branch: string;
  /** One line per change made; empty when everything was already in place. */
  changes: string[];
  rulesUrl: string;
}

export function requiredContexts(require: string[] | undefined): string[] {
  if (!require || require.length === 0) return DEFAULT_REQUIRED_CONTEXTS;
  const contexts = require.map((c) => c.trim());
  if (contexts.some((c) => c === "" || c.length > MAX_CONTEXT_LENGTH)) {
    throw new Error("A --require context must be a non-empty name of at most 200 characters.");
  }
  return [...new Set(contexts)];
}

/** The ruleset body that is sent to GitHub. */
export function buildRuleset(contexts: string[]): RulesetBody {
  return {
    name: READY_RULESET,
    target: "branch",
    enforcement: "active",
    conditions: { ref_name: { include: [`refs/heads/${READY_PREFIX}*`], exclude: [] } },
    bypass_actors: [],
    rules: [
      { type: "deletion" },
      { type: "non_fast_forward" },
      {
        type: "pull_request",
        parameters: {
          required_approving_review_count: 0,
          dismiss_stale_reviews_on_push: false,
          require_code_owner_review: false,
          require_last_push_approval: false,
          required_review_thread_resolution: false
        }
      },
      {
        type: "required_status_checks",
        parameters: {
          strict_required_status_checks_policy: false,
          // Only the SonarQube check is pinned to its app. The Guard status is posted with the user's token, not an app.
          required_status_checks: contexts.map((context) =>
            context === SONAR_CONTEXT ? { context, integration_id: SONAR_INTEGRATION_ID } : { context }
          )
        }
      }
    ]
  };
}

const PULL_REQUEST_KEYS = [
  "required_approving_review_count",
  "dismiss_stale_reviews_on_push",
  "require_code_owner_review",
  "require_last_push_approval",
  "required_review_thread_resolution"
];

/** Orders strings with `undefined` last, as the default sort does. */
function compareOptionalStrings(a: string | undefined, b: string | undefined): number {
  if (a === undefined || b === undefined) return a === b ? 0 : a === undefined ? 1 : -1;
  return a.localeCompare(b);
}

/** Only what Brownout sets, so that fields GitHub adds do not make a ruleset look changed. */
function signature(ruleset: Partial<RulesetBody>): string {
  const rules = ruleset.rules ?? [];
  const parametersOf = (type: string) => rules.find((r) => r.type === type)?.parameters ?? {};
  const checks = (parametersOf("required_status_checks").required_status_checks ?? []) as Array<{ context?: string; integration_id?: number }>;
  const pullRequest = parametersOf("pull_request");
  return JSON.stringify({
    target: ruleset.target,
    enforcement: ruleset.enforcement,
    include: [...(ruleset.conditions?.ref_name?.include ?? [])].sort((a, b) => a.localeCompare(b)),
    exclude: [...(ruleset.conditions?.ref_name?.exclude ?? [])].sort((a, b) => a.localeCompare(b)),
    bypass: ruleset.bypass_actors?.length,
    types: rules.map((r) => r.type).sort((a, b) => a.localeCompare(b)),
    pullRequest: PULL_REQUEST_KEYS.map((key) => pullRequest[key]),
    strict: parametersOf("required_status_checks").strict_required_status_checks_policy,
    contexts: checks.map((c) => `${c.context}\u0000${c.integration_id ?? ""}`).sort(compareOptionalStrings)
  });
}

async function ensureBranch(gh: GitHubClient, ledger: Ledger, repo: string, info: RepoInfo, branch: string, ref?: string): Promise<string[]> {
  if (await gh.getRef(repo, branch)) return [];
  const base = await resolveBaseRef(repo, ref, async () => info.defaultBranch);
  const sha = await gh.resolveRef(repo, base);
  await gh.createRef(repo, branch, sha);
  ledger.append("ready_setup", "branch.created", { repo, branch, sha });
  return [`created ${branch} at ${base} (${sha.slice(0, 7)})`];
}

async function ensureAutoMerge(gh: GitHubClient, ledger: Ledger, repo: string, info: RepoInfo): Promise<string[]> {
  if (info.allowAutoMerge) return [];
  await gh.setAutoMergeAllowed(repo, true);
  ledger.append("ready_setup", "auto_merge.allowed", { repo });
  return ["turned on Allow auto-merge"];
}

async function ensureRuleset(gh: GitHubClient, ledger: Ledger, repo: string, contexts: string[]): Promise<string[]> {
  const desired = buildRuleset(contexts);
  const found = (await gh.listRulesets(repo)).find((r: Ruleset) => r.name === READY_RULESET);
  if (!found) {
    const created = await gh.createRuleset(repo, desired);
    ledger.append("ready_setup", "ruleset.created", { repo, id: created.id, contexts });
    return [`created ruleset ${READY_RULESET} (checks: ${contexts.join(", ")})`];
  }
  const existing = await gh.getRuleset(repo, found.id);
  if (signature(existing) === signature(desired)) return [];
  await gh.updateRuleset(repo, found.id, desired);
  ledger.append("ready_setup", "ruleset.updated", { repo, id: found.id, contexts });
  return [`updated ruleset ${READY_RULESET} (checks: ${contexts.join(", ")})`];
}

/** Reads the repository and refuses, before any change, one that is not a fork. */
async function readInfo(gh: GitHubClient, repo: string, ledger: Ledger): Promise<RepoInfo> {
  const info = await gh.getRepoInfo(repo);
  if (!info.fork) {
    ledger.append("ready_setup", "refused", { repo, reason: "not a fork" });
    throw new Error(`${repo} is not a fork. ready-setup only changes forks.`);
  }
  return info;
}

export async function runReadySetup(options: ReadySetupOptions): Promise<ReadySetupResult> {
  const { gh, repo, to, runsDir = "runs" } = options;
  if (!REPO_PATTERN.test(repo)) throw new Error(`Invalid repository '${repo}'.`);
  assertRepoAllowed(repo);
  assertImageLabel(to);
  const contexts = requiredContexts(options.require);

  const branch = readyBranchName(to);
  const ledger = new Ledger({ runId: `ready-setup:${repo}:${to}`, runsDir });
  ledger.append("ready_setup", "started", { repo, branch, contexts });

  const info = await readInfo(gh, repo, ledger);
  const changes = [
    ...(await ensureBranch(gh, ledger, repo, info, branch, options.ref)),
    ...(await ensureAutoMerge(gh, ledger, repo, info)),
    ...(await ensureRuleset(gh, ledger, repo, contexts))
  ];
  ledger.append("ready_setup", "completed", { repo, changes });
  return { repo, branch, changes, rulesUrl: `https://github.com/${repo}/rules` };
}
