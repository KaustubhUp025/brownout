// A content hash of the agent's work copy on the host, to tell whether anything changed between two commands.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { listTreeFiles } from "../boundary/treeWalk.js";
import { safeReadFileBuffer } from "../util/safePath.js";

/** Installed packages, and Tirion's own folder, are not the agent's work. */
function isLeftOut(relPath: string, item: fs.Dirent): boolean {
  return item.isDirectory() && (item.name === "node_modules" || relPath === ".tirion");
}

/** By code unit, not by locale, so every machine hashes the same order. */
function byCodeUnit(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

/** A link counts as its target's name: it is never followed. */
function contentOf(file: string): string | Buffer {
  try {
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink()) return `link:${fs.readlinkSync(file)}`;
    if (!stat.isFile()) return "special";
    return crypto.createHash("sha256").update(safeReadFileBuffer(file)).digest();
  } catch {
    return "unreadable";
  }
}

export function hashWorkCopy(workDir: string): string {
  const hash = crypto.createHash("sha256");
  try {
    for (const relPath of listTreeFiles(workDir, isLeftOut).sort(byCodeUnit)) {
      hash.update(`${relPath}\0`).update(contentOf(path.join(workDir, relPath))).update("\0");
    }
  } catch {
    // A tree that cannot be listed, as while folders are being removed, counts as changed.
    return crypto.randomUUID();
  }
  return hash.digest("hex");
}
