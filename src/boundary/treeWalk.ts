import fs from "node:fs";
import path from "node:path";
import { ChangeSet } from "./types.js";
import { resolveInside, safeReadFileBuffer } from "../util/safePath.js";

export interface TreeWalkResult {
  violations: string[];
  changeSet: ChangeSet;
}

function hasSnapshotEntry(snapshotDir: string, relPath: string): boolean {
  try {
    fs.lstatSync(path.join(snapshotDir, relPath));
    return true;
  } catch {
    return false;
  }
}

/**
 * Every entry below `dir` that is not a folder, relative to it and with `/`. Links are listed, never followed.
 * An entry that `skip` accepts is left out, a folder with all that is in it.
 */
export function listTreeFiles(
  dir: string,
  skip: (relPath: string, item: fs.Dirent) => boolean = () => false,
  baseDir = dir
): string[] {
  let results: string[] = [];
  if (!fs.existsSync(dir)) return results;
  const list = fs.readdirSync(dir, { withFileTypes: true });
  for (const item of list) {
    const fullPath = path.join(dir, item.name);
    const relPath = path.relative(baseDir, fullPath).replace(/\\/g, "/");
    if (skip(relPath, item)) continue;

    if (item.isDirectory()) {
      results = results.concat(listTreeFiles(fullPath, skip, baseDir));
    } else {
      results.push(relPath);
    }
  }
  return results;
}

/** The work copy's files, without the folders that the sandbox adds at its root. */
function listWorkFiles(workDir: string, snapshotDir: string): string[] {
  return listTreeFiles(
    workDir,
    (relPath, item) =>
      (relPath === "node_modules" || relPath === ".tirion") &&
      item.isDirectory() &&
      !hasSnapshotEntry(snapshotDir, relPath)
  );
}

export function walkAndDiffTrees(snapshotDir: string, workDir: string): TreeWalkResult {
  const violations: string[] = [];
  const added: Record<string, string> = {};
  const modified: Record<string, string> = {};
  const deleted: string[] = [];

  const workFiles = listWorkFiles(workDir, snapshotDir);
  const snapshotFiles = new Set(listTreeFiles(snapshotDir));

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

    let isByteIdentical = false;
    if (snapAbs && snapLstat?.isFile()) {
      try {
        const snapBuf = safeReadFileBuffer(snapAbs);
        if (buf.equals(snapBuf)) {
          isByteIdentical = true;
        }
      } catch (err: any) {
        violations.push(`Failed to read snapshot file '${relFile}': ${err?.message ?? String(err)}`);
        continue;
      }
    }

    if (!isByteIdentical) {
      if (lstat.size > 1024 * 1024) {
        violations.push(`File '${relFile}' exceeds 1MB size limit (${lstat.size} bytes).`);
      }

      if (buf.includes(0)) {
        violations.push(`Binary content (NUL byte) detected in '${relFile}'.`);
      }

      const content = buf.toString("utf8");

      if (!snapshotFiles.has(relFile)) {
        added[relFile] = content;
      } else {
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
