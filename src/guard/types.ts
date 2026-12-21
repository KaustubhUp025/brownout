import type { CanaryResult } from "../canary/canary.js";
import type { MigrationResult } from "../crew/migratorWorkflow.js";
import type { VerificationResult } from "../verifier/types.js";

export interface DiffFile {
  path: string;
  status: "added" | "modified" | "removed";
  additions: number;
  deletions: number;
  /** Null when the file is not on that side, or is not a regular file. */
  baseContent: string | null;
  headContent: string | null;
  /** Git file mode; absent when the file is not on that side. */
  baseMode?: string;
  headMode?: string;
}

export interface GuardEvidence {
  migration: MigrationResult;
  verification: VerificationResult;
  canary: CanaryResult;
  /** The fix PR as GitHub reports it now. */
  pr: { state: string; headSha: string; baseSha: string; baseRef?: string };
  /** The real diff between the base and the verified fix SHA. */
  diff: { mergeBaseSha: string; truncated: boolean; files: DiffFile[] };
  basePackageJson: string | null;
  headPackageJson: string | null;
  baseLockfile: string | null;
}

export type CheckStatus = "pass" | "review" | "block";

export interface GuardCheck {
  id: string;
  status: CheckStatus;
  detail: string;
}

export interface GuardDecision {
  verdict: CheckStatus;
  checks: GuardCheck[];
}
