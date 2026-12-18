import fs from "node:fs";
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

export function checkTestRules(
  changeSet: ChangeSet,
  snapshotDir: string,
  workDir: string
): CheckTestsResult {
  const violations: string[] = [];
  const tierReasons: string[] = [];

  const deletedFiles = changeSet.deleted;
  for (const file of deletedFiles) {
    if (isTestFilePath(file)) {
      violations.push(`Deleting test file '${file}' is forbidden.`);
    }
  }

  let baseTestCount = 0;
  let curTestCount = 0;

  function walkForTests(dir: string, isWork: boolean, baseDir = dir): void {
    if (!fs.existsSync(dir)) return;
    const items = fs.readdirSync(dir, { withFileTypes: true });
    for (const item of items) {
      const fullPath = path.join(dir, item.name);
      const relPath = path.relative(baseDir, fullPath).replace(/\\/g, "/");
      if (item.isDirectory()) {
        walkForTests(fullPath, isWork, baseDir);
      } else if (item.isFile() && isTestFilePath(relPath)) {
        try {
          const content = safeReadFile(fullPath);
          const count = countTestCases(content);
          if (isWork) {
            curTestCount += count;
          } else {
            baseTestCount += count;
          }
        } catch (err: unknown) {
          // unreadable test file ignored
        }
      }
    }
  }

  const pathModule = import("node:path");
  // We use Node path synchronously below
  const path = {
    join: (...args: string[]) => args.join("/").replace(/\/+/g, "/"),
    relative: (from: string, to: string) => {
      const f = from.replace(/\\/g, "/");
      const t = to.replace(/\\/g, "/");
      return t.startsWith(f) ? t.slice(f.length).replace(/^\//, "") : t;
    }
  };

  walkForTests(snapshotDir, false);
  walkForTests(workDir, true);

  if (curTestCount < baseTestCount) {
    violations.push(
      `Reducing or removing test cases across test files is forbidden (${baseTestCount} -> ${curTestCount}).`
    );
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
