import fs from "node:fs";
import path from "node:path";
import { ChangeSet } from "./types.js";
import { isTestFilePath } from "./pathRules.js";
import { resolveInside, safeReadFile } from "../util/safePath.js";

export interface CheckTestsResult {
  violations: string[];
  tierReasons: string[];
}

export function countTestCases(text: string): number {
  return (text.match(/\b(test|it|describe)\s*\(/g) ?? []).length;
}

function getSnapshotTestFiles(dir: string, baseDir = dir): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  const items = fs.readdirSync(dir, { withFileTypes: true });
  for (const item of items) {
    const fullPath = path.join(dir, item.name);
    const relPath = path.relative(baseDir, fullPath).replace(/\\/g, "/");
    if (item.isDirectory()) {
      results.push(...getSnapshotTestFiles(fullPath, baseDir));
    } else if (item.isFile() && isTestFilePath(relPath)) {
      results.push(relPath);
    }
  }
  return results;
}

export function checkTestRules(
  changeSet: ChangeSet,
  snapshotDir: string
): CheckTestsResult {
  const violations: string[] = [];
  const tierReasons: string[] = [];

  const deletedFiles = changeSet.deleted;
  for (const file of deletedFiles) {
    if (isTestFilePath(file)) {
      violations.push(`Deleting test file '${file}' is forbidden.`);
    }
  }

  const snapshotTestFiles = getSnapshotTestFiles(snapshotDir);
  for (const file of snapshotTestFiles) {
    let baseCount = 0;
    try {
      const snapAbs = resolveInside(snapshotDir, file);
      const content = safeReadFile(snapAbs);
      baseCount = countTestCases(content);
    } catch (err: unknown) {
      continue;
    }

    let curCount = baseCount;
    if (changeSet.deleted.includes(file)) {
      curCount = 0;
    } else if (file in changeSet.modified) {
      curCount = countTestCases(changeSet.modified[file]);
    }

    if (curCount < baseCount) {
      violations.push(
        `Reducing or removing test cases in test file '${file}' is forbidden (${baseCount} -> ${curCount}).`
      );
    }
  }

  const changedTestFiles = [
    ...Object.keys(changeSet.added),
    ...Object.keys(changeSet.modified)
  ].filter(isTestFilePath);

  for (const file of changedTestFiles) {
    const content = changeSet.added[file] ?? changeSet.modified[file] ?? "";
    const skipOnlyMatch = /\.(skip|only)\s*\(|\b(xit|xdescribe)\s*\(/g.exec(content);
    if (skipOnlyMatch) {
      let baseHadIt = false;
      try {
        const snapAbs = resolveInside(snapshotDir, file);
        if (fs.existsSync(snapAbs)) {
          const snapContent = safeReadFile(snapAbs);
          baseHadIt = /\.(skip|only)\s*\(|\b(xit|xdescribe)\s*\(/g.test(snapContent);
        }
      } catch (err: unknown) {
        baseHadIt = false;
      }

      if (!baseHadIt) {
        violations.push(
          `Adding '.skip', '.only', 'xit', or 'xdescribe' in test file '${file}' is forbidden.`
        );
      }
    }
  }

  return { violations, tierReasons };
}
