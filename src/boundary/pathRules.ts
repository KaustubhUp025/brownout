import path from "node:path";
import fs from "node:fs";
import { ChangeSet } from "./types.js";
import { FixSurfaceItem } from "../diagnoser/fixSurface.js";
import { DEFAULT_RECIPE, FixRecipe } from "../recipes/recipes.js";
import { resolveInside, safeReadFile } from "../util/safePath.js";

export function isExecutableConfigPath(filePath: string): boolean {
  const norm = filePath.replace(/\\/g, "/");
  const baseName = path.basename(norm);
  if (norm.startsWith(".git/") || norm === ".git" || norm.includes("/.git/")) {
    return true;
  }
  if (baseName === ".gitattributes" || baseName === ".gitmodules" || baseName === ".npmrc" || baseName === "Makefile") {
    return true;
  }
  if (baseName === ".yarnrc" || baseName.startsWith(".yarnrc.")) {
    return true;
  }
  if (norm.startsWith(".husky/") || norm === ".husky" || norm.includes("/.husky/")) {
    return true;
  }
  if (norm.endsWith(".sh")) {
    return true;
  }
  if (norm.startsWith(".github/") || norm.includes("/.github/")) {
    return true;
  }
  return false;
}

export function isBaselineOrSnapshotFile(filePath: string): boolean {
  const norm = filePath.replace(/\\/g, "/");
  if (isExecutableConfigPath(norm)) {
    return false;
  }
  return (
    norm.endsWith(".snap") ||
    norm.includes("__snapshots__") ||
    norm.endsWith(".baseline")
  );
}

export function isTestFilePath(filePath: string): boolean {
  const norm = filePath.replace(/\\/g, "/");
  if (isExecutableConfigPath(norm)) {
    return false;
  }
  return (
    norm.startsWith("test/") ||
    norm.startsWith("tests/") ||
    norm.startsWith("__tests__/") ||
    norm.includes("/test/") ||
    norm.includes("/tests/") ||
    norm.includes("/__tests__/")
  );
}

export interface CheckPathsResult {
  violations: string[];
  tierReasons: string[];
  approvedFiles: string[];
}

/** Which changed paths are allowed. Pure: looks at names only. */
export function classifyChangedPaths(
  files: string[],
  fixSurface: FixSurfaceItem[] = [],
  recipe: FixRecipe = DEFAULT_RECIPE
): CheckPathsResult {
  const violations: string[] = [];
  const tierReasons: string[] = [];
  const approvedFiles: string[] = [];

  const allowedPaths = new Set<string>(recipe.editableFiles(fixSurface));

  for (const file of files) {
    const normFile = file.replace(/\\/g, "/");

    if (normFile.startsWith(".github/") || normFile.includes("/.github/")) {
      violations.push(`workflow.agent-edit-forbidden: Any change under .github/ is forbidden ('${file}').`);
      continue;
    }

    if (isExecutableConfigPath(normFile)) {
      violations.push(`File '${file}' is a denied configuration or executable path.`);
      continue;
    }

    const snapshotFile = recipe.allowsSnapshots && isBaselineOrSnapshotFile(normFile);
    if (allowedPaths.has(normFile) || snapshotFile) {
      approvedFiles.push(normFile);
      if (snapshotFile) {
        tierReasons.push(`Snapshot or baseline file modified: '${normFile}'`);
      }
    } else {
      violations.push(`File '${file}' is not in the allowed fix surface.`);
    }
  }

  return { violations, tierReasons, approvedFiles: Array.from(new Set(approvedFiles)) };
}

export function checkPathRules(
  changeSet: ChangeSet,
  snapshotDir: string,
  fixSurface: FixSurfaceItem[] = [],
  recipe: FixRecipe = DEFAULT_RECIPE
): CheckPathsResult {
  const allChangedFiles = [
    ...Object.keys(changeSet.added),
    ...Object.keys(changeSet.modified),
    ...changeSet.deleted
  ];
  const { violations, tierReasons, approvedFiles } = classifyChangedPaths(allChangedFiles, fixSurface, recipe);

  const nonLockFiles = allChangedFiles.filter(
    (f) => f.replace(/\\/g, "/") !== "package-lock.json"
  );

  if (nonLockFiles.length > 10) {
    violations.push(`Too many changed files: ${nonLockFiles.length} (max 10 allowed).`);
  }

  let totalLines = 0;
  for (const file of nonLockFiles) {
    const normFile = file.replace(/\\/g, "/");
    if (changeSet.added[normFile] !== undefined) {
      const lines = changeSet.added[normFile].split(/\r?\n/).length;
      totalLines += lines;
    } else if (changeSet.modified[normFile] !== undefined) {
      let snapLines: string[] = [];
      try {
        const snapAbs = resolveInside(snapshotDir, normFile);
        if (fs.existsSync(snapAbs)) {
          snapLines = safeReadFile(snapAbs).split(/\r?\n/);
        }
      } catch (err: unknown) {
        snapLines = [];
      }
      const curLines = changeSet.modified[normFile].split(/\r?\n/);

      let addedLines = 0;
      let deletedLines = 0;
      const snapSet = new Set(snapLines);
      const curSet = new Set(curLines);
      for (const line of curLines) {
        if (!snapSet.has(line)) addedLines++;
      }
      for (const line of snapLines) {
        if (!curSet.has(line)) deletedLines++;
      }
      totalLines += addedLines + deletedLines;
    } else if (changeSet.deleted.includes(normFile)) {
      try {
        const snapAbs = resolveInside(snapshotDir, normFile);
        if (fs.existsSync(snapAbs)) {
          totalLines += safeReadFile(snapAbs).split(/\r?\n/).length;
        }
      } catch (err: unknown) {
        // file unreadable in snapshot, count stays same
      }
    }
  }

  if (totalLines > 2000) {
    violations.push(`Too many changed lines: ${totalLines} (max 2,000 allowed).`);
  }

  return { violations, tierReasons, approvedFiles };
}
