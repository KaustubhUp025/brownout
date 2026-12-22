// The merge guard decision. Pure: it reads nothing and calls nothing. Missing evidence blocks.
import { auditLockfile } from "../boundary/lockfileRules.js";
import { checkPackageJsonRules, compareSemverTuples, parseSemverTuple } from "../boundary/packageJsonRules.js";
import { classifyChangedPaths, isTestFilePath } from "../boundary/pathRules.js";
import { evaluateTestRules } from "../boundary/testRules.js";
import { ChangeSet } from "../boundary/types.js";
import { JobExecutionResult } from "../canary/canary.js";
import { isReadyBranch } from "../github/ready.js";
import { addedToolProblemsByFile, AddedToolProblemList } from "../recipes/addedTool.js";
import { DEFAULT_RECIPE, FixRecipe, migrationRecipe, recipeById } from "../recipes/recipes.js";
import { DiffFile, GuardCheck, GuardDecision, GuardEvidence } from "./types.js";

export const MAX_CHANGED_FILES = 10;
export const MAX_CHANGED_LINES = 400;

const LOCKFILE = "package-lock.json";
const DEP_SECTIONS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"];
/** A plain release version or range, which the semver rules can compare. */
const PLAIN_VERSION = /^(\^|~|>=|=)?v?\d+\.\d+(\.\d+)?(\+[0-9A-Za-z.-]+)?$/;
const SHA = /^[0-9a-f]{40}$/;

function check(id: string, problems: string[], passDetail: string): GuardCheck {
  return problems.length === 0
    ? { id, status: "pass", detail: passDetail }
    : { id, status: "block", detail: Array.from(new Set(problems)).join("; ") };
}

const jobKey = (job: { workflowName: string; name: string }) => `${job.workflowName} / ${job.name}`;

/** Ordered by code unit, not by locale, so every machine gives the same answer. */
function sortedCopy(values: string[]): string[] {
  return [...values].sort((a, b) => {
    if (a < b) return -1;
    return a > b ? 1 : 0;
  });
}

function parseJson(text: string | null): Record<string, any> | null {
  if (text === null) return null;
  try {
    const value = JSON.parse(text);
    return value && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}

function checkFixPr({ pr, verification }: GuardEvidence): GuardCheck {
  const problems: string[] = [];
  if (pr.state !== "open") problems.push(`fix PR is ${pr.state}, not open`);
  if (!SHA.test(verification.fixSha ?? "")) problems.push("no verified fix SHA");
  if (pr.headSha !== verification.fixSha) {
    problems.push(`PR head ${pr.headSha} is not the verified fix SHA ${verification.fixSha}`);
  }
  return check("fix_pr", problems, `open at ${verification.fixSha}`);
}

function checkConsistency({ migration, verification, canary, pr, diff }: GuardEvidence, recipeProblem?: string): GuardCheck {
  const problems: string[] = [];
  if (recipeProblem) problems.push(recipeProblem);
  const same = (what: string, a: unknown, b: unknown) => {
    if (a === undefined || a === null || a !== b) problems.push(`${what} differs (${a} vs ${b})`);
  };

  if (migration.outcome !== "done") problems.push(`migration outcome is ${migration.outcome}`);
  same("repo (migration, verification)", migration.repo, verification.repo);
  same("repo (migration, canary)", migration.repo, canary.repo);
  same("base SHA (migration, verification)", migration.baseSha, verification.baseSha);
  same("base SHA (migration, canary)", migration.baseSha, canary.baseSha);
  // A `ready/` branch moves as fixes merge into it; the merge base below still ties the fix to the migration base.
  if (!isReadyBranch(pr.baseRef)) same("base SHA (migration, fix PR)", migration.baseSha, pr.baseSha);
  same("base SHA (migration, merge base)", migration.baseSha, diff.mergeBaseSha);
  same("PR number (migration, verification)", migration.prNumber, verification.prNumber);
  same("new image (migration, verification)", migration.to, verification.to);
  same("new image (canary, verification)", canary.to, verification.to);
  same("old image (canary, verification)", canary.from, verification.from);
  return check("evidence", problems, "migration, verification, canary and PR agree");
}

function checkRuns({ verification }: GuardEvidence): GuardCheck {
  const problems: string[] = [];
  const names: Record<string, string> = {};

  for (const lane of ["old", "new"] as const) {
    const runs = verification.runs?.[lane] ?? [];
    const commit = verification.commits?.[lane]?.sha;
    if (runs.length === 0) problems.push(`no workflow runs on the ${lane} image`);
    if (!commit) problems.push(`no commit recorded for the ${lane} image`);
    for (const run of runs) {
      if (run.headSha !== commit) problems.push(`run ${run.id} is not for the ${lane} image commit`);
      if (run.status !== "completed" || run.conclusion !== "success") {
        problems.push(`'${run.name}' on the ${lane} image: ${run.conclusion ?? run.status}`);
      }
    }
    names[lane] = JSON.stringify(sortedCopy(runs.map((r) => r.name)));
  }

  if (names.old !== names.new) problems.push("the two images ran different workflows");
  return check("runs", problems, "every workflow run succeeded on both images");
}

function checkJobSet({ verification, canary }: GuardEvidence): GuardCheck {
  const problems: string[] = [];
  const oldKeys = sortedCopy((verification.jobs?.old ?? []).map(jobKey));
  const newKeys = sortedCopy((verification.jobs?.new ?? []).map(jobKey));
  const canaryKeys = (canary.jobs ?? []).map(jobKey);

  if (oldKeys.length === 0 || newKeys.length === 0) problems.push("the job list is empty");
  if (canaryKeys.length === 0) problems.push("the canary job list is empty");
  if (JSON.stringify(oldKeys) !== JSON.stringify(newKeys)) {
    problems.push(`the job sets differ (old: ${oldKeys.join(", ")}; new: ${newKeys.join(", ")})`);
  }
  for (const key of canaryKeys) {
    if (!oldKeys.includes(key)) problems.push(`canary job '${key}' is missing on the old image`);
    if (!newKeys.includes(key)) problems.push(`canary job '${key}' is missing on the new image`);
  }
  return check("jobs_present", problems, `${newKeys.length} jobs on both images, including all canary jobs`);
}

function failedJobs(jobs: JobExecutionResult[], lane: string): string[] {
  return jobs
    .filter((j) => j.conclusion !== "success")
    .map((j) => `'${jobKey(j)}' on the ${lane} image: ${j.conclusion ?? "no conclusion"}`);
}

function checkJobResults({ verification }: GuardEvidence): GuardCheck {
  const oldJobs = verification.jobs?.old ?? [];
  const newJobs = verification.jobs?.new ?? [];
  const problems = [...failedJobs(oldJobs, "old"), ...failedJobs(newJobs, "new")];
  if (oldJobs.length === 0 || newJobs.length === 0) problems.push("no job results");
  return check("jobs_success", problems, "every job succeeded on both images");
}

function checkRegression({ verification, canary }: GuardEvidence): GuardCheck {
  const regressed = (canary.jobs ?? []).filter((j) => j.verdict === "environment-regression").map(jobKey);
  const problems: string[] = [];
  if (regressed.length === 0) problems.push("the canary result names no regressed job");

  for (const key of regressed) {
    const found = (verification.jobs?.new ?? []).filter((j) => jobKey(j) === key);
    if (found.length === 0) problems.push(`regressed job '${key}' is missing on the new image`);
    else if (found.some((j) => j.conclusion !== "success")) problems.push(`regressed job '${key}' did not pass`);
  }
  return check("regression_fixed", problems, `passed on the new image: ${regressed.join(", ")}`);
}

function checkGate({ verification }: GuardEvidence): GuardCheck {
  const gate = verification.gate;
  const problems: string[] = [];
  if (!gate) {
    problems.push("no SonarQube gate result");
  } else {
    if (gate.status !== "OK") problems.push(`gate status is ${gate.status}`);
    if (gate.analysedSha !== verification.fixSha) problems.push(`gate analysed ${gate.analysedSha}, not the fix SHA`);
    if (gate.pullRequest !== verification.prNumber) problems.push("gate is for another pull request");
  }
  return check("sonar_gate", problems, `OK for ${verification.fixSha}`);
}

function isRegularChange(file: DiffFile): boolean {
  // An executable bit may be kept, never added.
  return file.headMode === "100644" || (file.headMode === "100755" && file.baseMode === "100755");
}

function checkAllowedFiles({ diff }: GuardEvidence, recipe: FixRecipe): GuardCheck {
  const problems: string[] = [];
  if (diff.truncated) problems.push("GitHub did not return the whole diff");
  if (diff.files.length === 0) problems.push("the diff is empty");
  problems.push(...classifyChangedPaths(diff.files.map((f) => f.path), [], recipe).violations);

  for (const file of diff.files) {
    if (file.status === "removed") {
      if (file.path === "package.json" || file.path === LOCKFILE) problems.push(`'${file.path}' was removed`);
    } else if (!isRegularChange(file)) {
      problems.push(`'${file.path}' has forbidden file mode ${file.headMode ?? "unknown"}`);
    } else if (file.headContent === null) {
      problems.push(`'${file.path}' could not be read`);
    } else if (file.headContent.includes("\u0000")) {
      problems.push(`'${file.path}' is binary`);
    }
  }
  return check("allowed_files", problems, `${diff.files.length} changed files, all allowed`);
}

function checkGithubDir({ diff }: GuardEvidence): GuardCheck {
  const problems = diff.files
    .filter((f) => `/${f.path}`.includes("/.github/"))
    .map((f) => `'${f.path}' is under .github/`);
  return check("no_github_changes", problems, "nothing under .github/ changed");
}

function checkTests({ diff }: GuardEvidence): GuardCheck {
  const changeSet: ChangeSet = { added: {}, modified: {}, deleted: [] };
  const base = new Map<string, string>();
  const problems: string[] = [];

  for (const file of diff.files) {
    if (file.baseContent !== null) base.set(file.path, file.baseContent);
    if (file.status === "removed") changeSet.deleted.push(file.path);
    else changeSet[file.status === "added" ? "added" : "modified"][file.path] = file.headContent ?? "";
    if (file.status === "modified" && isTestFilePath(file.path) && file.baseContent === null) {
      problems.push(`base of test file '${file.path}' could not be read`);
    }
  }

  const baseTests = Array.from(base.keys()).filter(isTestFilePath);
  problems.push(...evaluateTestRules(changeSet, baseTests, (file) => base.get(file) ?? null).violations);
  return check("tests_intact", problems, "no test removed, skipped or weakened");
}

function dependencySpecs(pkg: Record<string, any>): Map<string, string> {
  const specs = new Map<string, string>();
  for (const section of DEP_SECTIONS) {
    for (const [name, spec] of Object.entries(pkg[section] ?? {})) {
      specs.set(`${section}:${name}`, String(spec));
    }
  }
  return specs;
}

/** What the existing rules cannot compare: a changed spec must be a plain release version on both sides. */
function uncomparableSpecs(basePkg: Record<string, any>, headPkg: Record<string, any>): string[] {
  const base = dependencySpecs(basePkg);
  const problems: string[] = [];

  for (const [key, spec] of dependencySpecs(headPkg)) {
    const before = base.get(key);
    if (spec === before) continue;
    if (!PLAIN_VERSION.test(spec) || (before !== undefined && !PLAIN_VERSION.test(before))) {
      problems.push(`cannot show a forward release version for ${key}: ${before ?? "(new)"} -> ${spec}`);
    }
  }
  if (JSON.stringify(basePkg.overrides) !== JSON.stringify(headPkg.overrides)) {
    problems.push("'overrides' changed, which cannot be checked for downgrades");
  }
  return problems;
}

/**
 * The change rules of the recipe `removed-npm-tool`, read from the evidence alone: the name of the tool is the rule's own,
 * and no expected version is known here. Undefined for every other recipe.
 */
function addedToolRules(evidence: GuardEvidence, recipe: FixRecipe): AddedToolProblemList | undefined {
  if (recipe.id !== "removed-npm-tool") return undefined;
  const lock = evidence.diff.files.find((f) => f.path === LOCKFILE);
  return addedToolProblemsByFile({
    basePackageJson: evidence.basePackageJson,
    headPackageJson: evidence.headPackageJson,
    baseLockfile: evidence.baseLockfile,
    headLockfile: lock?.headContent ?? null
  });
}

function checkPackageJson(evidence: GuardEvidence, added?: AddedToolProblemList): { result: GuardCheck; tierReasons: string[] } {
  const changed = evidence.diff.files.some((f) => f.path === "package.json");
  if (!changed) {
    const problems = added ? ["package.json did not change", ...added.packageJson] : [];
    return { result: check("package_json", problems, "package.json unchanged"), tierReasons: [] };
  }

  const basePkg = parseJson(evidence.basePackageJson);
  const headPkg = parseJson(evidence.headPackageJson);
  if (!basePkg || !headPkg) {
    const problems = ["package.json is missing or invalid on one side"];
    return { result: check("package_json", problems, ""), tierReasons: [] };
  }

  const rules = checkPackageJsonRules(evidence.basePackageJson!, evidence.headPackageJson!);
  const problems = [...rules.violations, ...uncomparableSpecs(basePkg, headPkg), ...(added?.packageJson ?? [])];
  return {
    result: check("package_json", problems, "no downgrade, prerelease or script change"),
    tierReasons: rules.tierReasons
  };
}

/** Downgrades and prereleases among the versions locked for direct dependencies. */
function lockedVersionProblems(evidence: GuardEvidence, headLock: Record<string, any>): string[] {
  const baseLock = parseJson(evidence.baseLockfile);
  const headPkg = parseJson(evidence.headPackageJson) ?? {};
  const names = new Set(DEP_SECTIONS.flatMap((section) => Object.keys(headPkg[section] ?? {})));
  const problems: string[] = [];

  for (const name of names) {
    const before: unknown = baseLock?.packages?.[`node_modules/${name}`]?.version;
    const after: unknown = headLock.packages[`node_modules/${name}`]?.version;
    if (before === after) continue;
    if (typeof after !== "string") {
      problems.push(`'${name}' is no longer locked`);
      continue;
    }
    if (after.includes("-")) problems.push(`prerelease locked for '${name}': ${after}`);
    if (typeof before !== "string") continue;
    const from = parseSemverTuple(before);
    const to = parseSemverTuple(after);
    if (!from || !to || compareSemverTuples(to, from) < 0) {
      problems.push(`locked version downgrade for '${name}': ${before} -> ${after}`);
    }
  }
  return problems;
}

function checkLockfile(evidence: GuardEvidence, added?: AddedToolProblemList): GuardCheck {
  const lock = evidence.diff.files.find((f) => f.path === LOCKFILE);

  if (!lock) {
    if (added) return check("lockfile_audit", ["package-lock.json did not change", ...added.lockfile], "");
    const basePkg = parseJson(evidence.basePackageJson);
    const headPkg = parseJson(evidence.headPackageJson);
    const specList = (pkg: Record<string, any>) =>
      JSON.stringify(sortedCopy(Array.from(dependencySpecs(pkg), (entry) => JSON.stringify(entry))));
    const specsChanged = specList(basePkg ?? {}) !== specList(headPkg ?? {});
    const problems = specsChanged ? ["dependencies changed without package-lock.json"] : [];
    return check("lockfile_audit", problems, "package-lock.json unchanged");
  }

  const headLock = parseJson(lock.headContent);
  if (!headLock || typeof headLock.packages !== "object" || headLock.packages === null) {
    return check("lockfile_audit", ["package-lock.json cannot be audited (no 'packages' section)"], "");
  }

  const audit = auditLockfile(evidence.baseLockfile ?? "", lock.headContent!, evidence.basePackageJson ?? "");
  const problems = [...audit.violations, ...lockedVersionProblems(evidence, headLock), ...(added?.lockfile ?? [])];
  return check("lockfile_audit", problems, "lockfile audit passed");
}

function checkSize({ diff }: GuardEvidence): GuardCheck {
  const lines = diff.files
    .filter((f) => f.path !== LOCKFILE)
    .reduce((sum, f) => sum + f.additions + f.deletions, 0);
  const problems: string[] = [];

  if (diff.files.length > MAX_CHANGED_FILES) {
    problems.push(`${diff.files.length} changed files (max ${MAX_CHANGED_FILES})`);
  }
  if (!Number.isFinite(lines)) problems.push("changed line count is unknown");
  else if (lines > MAX_CHANGED_LINES) problems.push(`${lines} changed lines (max ${MAX_CHANGED_LINES})`);
  return check("diff_size", problems, `${diff.files.length} files, ${lines} lines outside the lockfile`);
}

/**
 * The Guard does not trust the name of a recipe: a result that names none is `npm-upgrade`, an unknown name blocks in
 * `evidence`. The recipe only picks which strict rules apply; every check runs for every recipe. `lookup` is injected
 * by tests only.
 */
export function decide(evidence: GuardEvidence, lookup: (id: string) => FixRecipe | undefined = recipeById): GuardDecision {
  const chosen = migrationRecipe(evidence.migration, lookup);
  // An unknown recipe is judged by the rules of the default one; the block in `evidence` comes on top of them.
  const recipe = chosen.recipe ?? DEFAULT_RECIPE;
  const added = addedToolRules(evidence, recipe);
  const pkg = checkPackageJson(evidence, added);
  const tierReasons = [
    ...classifyChangedPaths(evidence.diff.files.map((f) => f.path), [], recipe).tierReasons,
    ...pkg.tierReasons,
    ...(recipe.maxVerdict === "review" ? [`${recipe.id} fixes always need a human`] : [])
  ];

  const checks: GuardCheck[] = [
    checkFixPr(evidence),
    checkConsistency(evidence, chosen.problem),
    checkRuns(evidence),
    checkJobSet(evidence),
    checkJobResults(evidence),
    checkRegression(evidence),
    checkGate(evidence),
    checkAllowedFiles(evidence, recipe),
    checkGithubDir(evidence),
    checkTests(evidence),
    pkg.result,
    checkLockfile(evidence, added),
    checkSize(evidence),
    tierReasons.length > 0
      ? { id: "review_rules", status: "review", detail: tierReasons.join("; ") }
      : { id: "review_rules", status: "pass", detail: "no rule asks for a human" }
  ];

  const has = (status: string) => checks.some((c) => c.status === status);
  return { verdict: has("block") ? "block" : has("review") ? "review" : "pass", checks };
}
