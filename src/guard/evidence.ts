// Reads the guard's evidence from GitHub. Deciding happens in decide.ts.
import type { CanaryResult } from "../canary/canary.js";
import type { MigrationResult } from "../crew/migratorWorkflow.js";
import type { CompareFile, GitHubClient } from "../github/gh.js";
import type { VerificationResult } from "../verifier/types.js";
import { DiffFile, GuardEvidence } from "./types.js";

export interface ReadEvidenceOptions {
  gh: GitHubClient;
  migration: MigrationResult;
  verification: VerificationResult;
  canary: CanaryResult;
}

interface Side {
  sha: string;
  modes: Map<string, string>;
}

/** Content of a regular file at a commit, or null when it is absent or not a regular file. */
async function readRegular(gh: GitHubClient, repo: string, side: Side, path: string): Promise<string | null> {
  const mode = side.modes.get(path);
  if (mode !== "100644" && mode !== "100755") return null;
  return gh.readFile(repo, side.sha, path);
}

/** A rename or copy counts as the new path added, and a rename also as the old path removed. */
function changedPaths(file: CompareFile): Array<{ path: string; additions: number; deletions: number }> {
  const current = { path: file.filename, additions: file.additions, deletions: file.deletions };
  return file.status === "renamed" && file.previousFilename
    ? [{ path: file.previousFilename, additions: 0, deletions: 0 }, current]
    : [current];
}

export async function readGuardEvidence(options: ReadEvidenceOptions): Promise<GuardEvidence> {
  const { gh, migration, verification, canary } = options;
  const { repo, prNumber } = migration;

  const pr = await gh.getPullRequest(repo, prNumber);
  const comparison = await gh.compareCommits(repo, migration.baseSha, verification.fixSha);
  const base: Side = { sha: migration.baseSha, modes: await gh.listFileModes(repo, migration.baseSha) };
  const head: Side = { sha: verification.fixSha, modes: await gh.listFileModes(repo, verification.fixSha) };

  const files: DiffFile[] = [];
  for (const changed of comparison.files.flatMap(changedPaths)) {
    const baseMode = base.modes.get(changed.path);
    const headMode = head.modes.get(changed.path);
    files.push({
      ...changed,
      status: headMode === undefined ? "removed" : baseMode === undefined ? "added" : "modified",
      baseMode,
      headMode,
      baseContent: await readRegular(gh, repo, base, changed.path),
      headContent: await readRegular(gh, repo, head, changed.path)
    });
  }

  return {
    migration,
    verification,
    canary,
    pr: { state: pr.state ?? "unknown", headSha: pr.head.sha, baseSha: pr.base?.sha ?? "", baseRef: pr.base?.ref },
    diff: { mergeBaseSha: comparison.mergeBaseSha, truncated: comparison.truncated, files },
    basePackageJson: await readRegular(gh, repo, base, "package.json"),
    headPackageJson: await readRegular(gh, repo, head, "package.json"),
    baseLockfile: await readRegular(gh, repo, base, "package-lock.json")
  };
}
