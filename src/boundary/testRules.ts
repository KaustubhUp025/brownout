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
  return evaluateTestRules(changeSet, getSnapshotTestFiles(snapshotDir), (file) => {
    try {
      return safeReadFile(resolveInside(snapshotDir, file));
    } catch {
      return null;
    }
  });
}

/** The test rules over in-memory base contents. `readBase` returns null for a file that is not in the base. */
export function evaluateTestRules(
  changeSet: ChangeSet,
  baseTestFiles: string[],
  readBase: (file: string) => string | null
): CheckTestsResult {
  const violations: string[] = [];
  const tierReasons: string[] = [];

  const deletedFiles = changeSet.deleted;
  for (const file of deletedFiles) {
    if (isTestFilePath(file)) {
      violations.push(`Deleting test file '${file}' is forbidden.`);
    }
  }

  for (const file of baseTestFiles) {
    const content = readBase(file);
    if (content === null) continue;
    const baseCount = countTestCases(content);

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
      const baseContent = readBase(file);
      const baseHadIt = baseContent !== null && /\.(skip|only)\s*\(|\b(xit|xdescribe)\s*\(/.test(baseContent);

      if (!baseHadIt) {
        violations.push(
          `Adding '.skip', '.only', 'xit', or 'xdescribe' in test file '${file}' is forbidden.`
        );
      }
    }
  }

  return { violations, tierReasons };
}
