// The fix recipes Brownout knows. A closed list in code: no plugins, no configuration file, nothing read from a target
// repo. A recipe holds every rule that depends on the kind of fix, so that a new kind cannot forget one.
import type { Diagnosis } from "../crew/diagnoserWorkflow.js";
import type { FixSurfaceItem } from "../diagnoser/fixSurface.js";

export type RecipeId = "npm-upgrade" | "removed-npm-tool";

export interface FixRecipe {
  id: RecipeId;
  /** The kind of fix surface item this recipe can fix. */
  surfaceKind: FixSurfaceItem["kind"];
  /** The exact paths the fix may change. Names only: it looks at no file. */
  editableFiles(fixSurface: FixSurfaceItem[]): string[];
  /** True when the boundary regenerates and audits `package-lock.json` for this kind of fix. */
  regeneratesNpmLockfile: boolean;
  /** True when the fix may change snapshot and baseline files (with a reason for a human). */
  allowsSnapshots: boolean;
  /** The best answer the Guard may give. */
  maxVerdict: "pass" | "review";
}

const NPM_UPGRADE: FixRecipe = {
  id: "npm-upgrade",
  surfaceKind: "dependency",
  editableFiles: (fixSurface) =>
    Array.from(new Set([...fixSurface.map((item) => item.path.replace(/\\/g, "/")), "package.json", "package-lock.json"])),
  regeneratesNpmLockfile: true,
  allowsSnapshots: true,
  maxVerdict: "pass"
};

/**
 * Declares the one tool that an old image provided. A new dependency is a decision for a human: the best answer is
 * `review`, never `pass`. It may change exactly `package.json` and `package-lock.json`.
 */
const REMOVED_NPM_TOOL: FixRecipe = {
  id: "removed-npm-tool",
  surfaceKind: "npm-script",
  editableFiles: () => ["package.json", "package-lock.json"],
  regeneratesNpmLockfile: true,
  allowsSnapshots: false,
  maxVerdict: "review"
};

const RECIPES: ReadonlyMap<string, FixRecipe> = new Map([
  [NPM_UPGRADE.id, NPM_UPGRADE],
  [REMOVED_NPM_TOOL.id, REMOVED_NPM_TOOL]
]);

/** The recipe of every migration result that names none: all files made before recipes, and `brownout pin`. */
export const DEFAULT_RECIPE: FixRecipe = NPM_UPGRADE;

/** The recipe with this id, or undefined for an unknown one (a Map has no inherited keys, so `__proto__` is unknown). */
export function recipeById(id: string): FixRecipe | undefined {
  return typeof id === "string" ? RECIPES.get(id) : undefined;
}

/** Why no dependency change can fix this, or undefined when the fix surface has a dependency item or nothing. */
export function noDependencyReason(diagnosis?: Diagnosis): string | undefined {
  const fixSurface = diagnosis?.fixSurface ?? [];
  if (fixSurface.length === 0 || fixSurface.some((f) => f.kind === "dependency")) return undefined;
  const items = fixSurface.map((f) => `${f.path}:${f.line} (${f.kind})`).join(", ");
  return `Only a workflow change could fix this: the fix surface has no dependency item, only ${items}.`;
}

/** Why this entry is not enough evidence to pay for a Tirion run, or undefined when it is. */
function unusableReason(diagnosis?: Diagnosis): string | undefined {
  if (!diagnosis?.component || diagnosis.component === "unknown") return "the component is unknown";
  if (diagnosis.needsHuman) return "it is marked as needing a human";
  if (!Array.isArray(diagnosis.fixSurface) || diagnosis.fixSurface.length === 0) return "the fix surface is empty";
  return noDependencyReason(diagnosis);
}

export type RecipeChoice = { recipe: FixRecipe; reason?: undefined } | { recipe?: undefined; reason: string };

/** True for the one diagnosis the recipe `removed-npm-tool` fixes: `tsc` called by npm scripts, a version found. */
function isRemovedNpmTool(diagnosis?: Diagnosis): boolean {
  const surface = diagnosis?.fixSurface;
  return (
    diagnosis?.kind === "removed-tool" &&
    !diagnosis.needsHuman &&
    Array.isArray(surface) &&
    surface.length > 0 &&
    surface.every((item) => item.kind === "npm-script" && item.path.replace(/\\/g, "/") === "package.json") &&
    diagnosis.candidatePackage === "typescript" &&
    typeof diagnosis.candidateVersion === "string" &&
    /^\d+\.\d+\.\d+$/.test(diagnosis.candidateVersion)
  );
}

/** The recipe that fixes this diagnosis, or the reason why there is none. */
export function recipeFor(diagnosis?: Diagnosis): RecipeChoice {
  if (isRemovedNpmTool(diagnosis)) return { recipe: REMOVED_NPM_TOOL };
  const reason = unusableReason(diagnosis);
  return reason === undefined ? { recipe: NPM_UPGRADE } : { reason };
}

/**
 * The recipe a migration result names. A result without the field (every file made before recipes, and `pin`) is
 * `npm-upgrade`. Any other value that is no known id, an empty string or a non-string included, is a problem.
 */
export function migrationRecipe(
  migration: { recipe?: unknown },
  lookup: (id: string) => FixRecipe | undefined = recipeById
): { recipe: FixRecipe; problem?: undefined } | { recipe?: undefined; problem: string } {
  const named: unknown = migration.recipe;
  if (named === undefined) return { recipe: DEFAULT_RECIPE };
  const recipe = typeof named === "string" ? lookup(named) : undefined;
  if (recipe) return { recipe };
  const shown = typeof named === "string" ? JSON.stringify(named.slice(0, 40)) : typeof named;
  return { problem: `unknown fix recipe ${shown}` };
}
