import path from "node:path";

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
