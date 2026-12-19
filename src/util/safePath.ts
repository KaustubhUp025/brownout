import path from "node:path";
import fs from "node:fs";
import os from "node:os";

/**
 * Resolves `candidate` relative to `baseDir` and asserts that the resulting
 * path lies within `baseDir` (or is equal to `baseDir`).
 * Throws an Error if `candidate` escapes `baseDir`.
 */
export function resolveInside(baseDir: string, candidate: string): string {
  const absBase = path.resolve(baseDir);
  const absCandidate = path.resolve(absBase, candidate);

  const relative = path.relative(absBase, absCandidate);

  // If path.relative starts with '..' or is absolute (e.g. cross-drive on Windows), it escaped.
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(`Path traversal denied: '${candidate}' escapes '${baseDir}'`);
  }

  // On Windows, double check drive letter case match
  if (process.platform === "win32") {
    const baseDrive = absBase.split(path.sep)[0].toLowerCase();
    const candidateDrive = absCandidate.split(path.sep)[0].toLowerCase();
    if (baseDrive !== candidateDrive) {
      throw new Error(`Path traversal denied: '${candidate}' is on a different drive than '${baseDir}'`);
    }
  }

  return absCandidate;
}

/** Resolves an input file path that must lie inside the working directory or the temp directory. */
export function resolveInputFile(filePath: string): string {
  try {
    return resolveInside(process.cwd(), filePath);
  } catch {
    return resolveInside(os.tmpdir(), filePath);
  }
}

/**
 * Safely reads a regular file after checking lstat and using O_NOFOLLOW where available.
 */
export function safeReadFile(filePath: string): string {
  const lstat = fs.lstatSync(filePath);
  if (!lstat.isFile()) {
    throw new Error(`Path '${filePath}' is not a regular file.`);
  }
  const flags = process.platform === "win32" ? fs.constants.O_RDONLY : (fs.constants.O_NOFOLLOW | fs.constants.O_RDONLY);
  const fd = fs.openSync(filePath, flags);
  try {
    return fs.readFileSync(fd, "utf8");
  } finally {
    fs.closeSync(fd);
  }
}

export function safeReadFileBuffer(filePath: string): Buffer {
  const lstat = fs.lstatSync(filePath);
  if (!lstat.isFile()) {
    throw new Error(`Path '${filePath}' is not a regular file.`);
  }
  const flags = process.platform === "win32" ? fs.constants.O_RDONLY : (fs.constants.O_NOFOLLOW | fs.constants.O_RDONLY);
  const fd = fs.openSync(filePath, flags);
  try {
    return fs.readFileSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}
