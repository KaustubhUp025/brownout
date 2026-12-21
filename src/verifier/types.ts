import type { JobExecutionResult } from "../canary/canary.js";
import type { FailedCondition, GateResult, SonarIssue } from "./sonar.js";

export type ImageLane = "old" | "new";

export interface VerificationCommit {
  sha: string;
  branch: string;
  prNumber: number;
  prUrl: string;
}

export interface VerificationRun {
  id: number;
  name: string;
  headSha: string;
  status: string;
  conclusion: string | null;
  url: string;
}

export interface VerificationResult {
  repo: string;
  prNumber: number;
  prUrl: string;
  baseSha: string;
  fixSha: string;
  sha7: string;
  from: string;
  to: string;
  commits: Record<ImageLane, VerificationCommit>;
  runs: Record<ImageLane, VerificationRun[]>;
  jobs: Record<ImageLane, JobExecutionResult[]>;
  gate: GateResult;
  /** Set when the gate is not OK: the open issues and failed conditions, as read from SonarQube. */
  sonarIssues?: SonarIssue[];
  failedConditions?: FailedCondition[];
  sonarReadError?: string;
  startedAt: string;
  completedAt: string;
}
