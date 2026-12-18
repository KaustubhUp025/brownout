import fs from "node:fs";
import path from "node:path";
import { ChangeSet } from "./types.js";
import { resolveInside, safeReadFileBuffer } from "../util/safePath.js";

export interface TreeWalkResult {
  violations: string[];
  changeSet: ChangeSet;
}

function getAllFiles(dir: string, baseDir = dir): string[] {
  let results: string[] = [];
  if (!fs.existsSync(dir)) return results;
  const list = fs.readdirSync(dir, { withFileTypes: true });
  for (const item of list) {
    const fullPath = path.join(dir, item.name);
    const relPath = path.relative(baseDir, fullPath).replace(/\\/g, "/");
    if (item.isDirectory()) {
      results = results.concat(getAllFiles(fullPath, baseDir));
    } else {
      results.push(relPath);
    }
  }
  return results;
}

export function walkAndDiffTrees(snapshotDir: string, workDir: string): TreeWalkResult {
  const violations: string[] = [];
  const added: Record<string, string> = {};
  const modified: Record<string, string> = {};
  const deleted: string[] = [];

  const workFiles = getAllFiles(workDir);
  const snapshotFiles = new Set(getAllFiles(snapshotDir));

  for (const relFile of workFiles) {
    const workAbs = resolveInside(workDir, relFile);
    let lstat: fs.Stats;
    try {
      lstat = fs.lstatSync(workAbs);
    } catch (err: unknown) {
      continue;
    }

    if (
      lstat.isSymbolicLink() ||
      lstat.isFIFO() ||
      lstat.isSocket() ||
      lstat.isCharacterDevice() ||
      lstat.isBlockDevice() ||
      (!lstat.isFile() && !lstat.isDirectory())
    ) {
      violations.push(`Non-regular file detected at '${relFile}'.`);
      continue;
    }

    if (!lstat.isFile()) continue;

    if (lstat.size > 1024 * 1024) {
      violations.push(`File '${relFile}' exceeds 1MB size limit (${lstat.size} bytes).`);
    }

    const snapAbs = snapshotFiles.has(relFile) ? resolveInside(snapshotDir, relFile) : null;
    let snapLstat: fs.Stats | null = null;
    if (snapAbs && fs.existsSync(snapAbs)) {
      try {
        snapLstat = fs.lstatSync(snapAbs);
      } catch (err: unknown) {
        snapLstat = null;
      }
    }

    const isWorkExec = (lstat.mode & 0o111) !== 0;
    const isSnapExec = snapLstat ? (snapLstat.mode & 0o111) !== 0 : false;
    if (isWorkExec && !isSnapExec) {
      violations.push(`New executable bits on '${relFile}' are forbidden.`);
    }

    if (snapLstat && !snapLstat.isFile()) {
      violations.push(`Non-regular file in snapshot detected at '${relFile}'.`);
      continue;
    }

    let buf: Buffer;
    try {
      buf = safeReadFileBuffer(workAbs);
    } catch (err: any) {
      violations.push(`Failed to read file '${relFile}': ${err?.message ?? String(err)}`);
      continue;
    }

    if (buf.includes(0)) {
      violations.push(`Binary content (NUL byte) detected in '${relFile}'.`);
    }

    const content = buf.toString("utf8");

    if (!snapshotFiles.has(relFile)) {
      added[relFile] = content;
    } else if (snapAbs && snapLstat?.isFile()) {
      let snapBuf: Buffer;
      try {
        snapBuf = safeReadFileBuffer(snapAbs);
      } catch (err: any) {
        violations.push(`Failed to read snapshot file '${relFile}': ${err?.message ?? String(err)}`);
        continue;
      }
      if (!buf.equals(snapBuf)) {
        modified[relFile] = content;
      }
    }
  }

  for (const relFile of snapshotFiles) {
    const workAbs = resolveInside(workDir, relFile);
    if (!fs.existsSync(workAbs)) {
      deleted.push(relFile);
    }
  }

  return {
    violations,
    changeSet: { added, modified, deleted }
  };
}
