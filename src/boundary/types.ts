import { FixSurfaceItem } from "../diagnoser/fixSurface.js";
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
  allowTestRegistry?: boolean;
  fakeLockfileContent?: string;
  regenerator?: LockfileRegenerator;
}
