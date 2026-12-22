import { FixSurfaceItem } from "../diagnoser/fixSurface.js";
import type { FixRecipe } from "../recipes/recipes.js";
import { LockfileRegenerator } from "./lockfileRules.js";

export interface ChangeSet {
  added: Record<string, string>;
  modified: Record<string, string>;
  deleted: string[];
}

export interface BoundaryResult {
  ok: boolean;
  violations: string[];
  tier: "auto" | "human-review";
  tierReasons: string[];
  changeSet: ChangeSet;
  regeneratedLockfile?: string;
}

export interface CheckBoundaryOptions {
  snapshotDir: string;
  workDir: string;
  fixSurface?: FixSurfaceItem[];
  /** The kind of fix being checked; `npm-upgrade` when not given. The migrator and the remediation always pass it. */
  recipe?: FixRecipe;
  allowTestRegistry?: boolean;
  /** The exact version the recipe `removed-npm-tool` must declare: the candidate's. Read by no other recipe. */
  expectedVersion?: string;
  lockfileRegenerator?: LockfileRegenerator;
}
