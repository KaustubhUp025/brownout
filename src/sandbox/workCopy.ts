import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { Ledger } from "../store/ledger.js";
import { resolveInside } from "../util/safePath.js";

const execFileAsync = promisify(execFile);

export function extractTarBuffer(tarBuf: Buffer, destDir: string): void {
  fs.mkdirSync(destDir, { recursive: true });
  let offset = 0;
  let paxPath: string | null = null;

  while (offset + 512 <= tarBuf.length) {
    const header = tarBuf.subarray(offset, offset + 512);
    offset += 512;

    if (header.every((b) => b === 0)) {
      break;
    }

    const rawName = header.subarray(0, 100).toString("utf8").replace(/\0.*$/, "");
    const rawPrefix = header.subarray(345, 500).toString("utf8").replace(/\0.*$/, "");
    const modeStr = header.subarray(100, 108).toString("utf8").replace(/\0.*$/, "").trim();
    const sizeStr = header.subarray(124, 136).toString("utf8").replace(/\0.*$/, "").trim();
    const typeflag = String.fromCharCode(header[156]);

    const mode = parseInt(modeStr, 8) || 0o644;
    const size = parseInt(sizeStr, 8) || 0;

    const dataBlockCount = Math.ceil(size / 512);
    const dataSize = dataBlockCount * 512;
    const fileData = tarBuf.subarray(offset, offset + size);
    offset += dataSize;

    if (typeflag === "x" || typeflag === "g") {
      const paxStr = fileData.toString("utf8");
      const lines = paxStr.split("\n");
      for (const line of lines) {
        const spaceIdx = line.indexOf(" ");
        if (spaceIdx !== -1) {
          const eqIdx = line.indexOf("=", spaceIdx);
          if (eqIdx !== -1) {
            const key = line.substring(spaceIdx + 1, eqIdx);
            const val = line.substring(eqIdx + 1);
            if (key === "path") {
              paxPath = val;
            }
          }
        }
      }
      continue;
    }

    let itemPath = paxPath || (rawPrefix ? `${rawPrefix}/${rawName}` : rawName);
    paxPath = null;

    itemPath = itemPath.replace(/^\//, "");
    if (!itemPath || itemPath === ".") continue;

    const absDest = resolveInside(destDir, itemPath);

    if (typeflag === "5" || itemPath.endsWith("/")) {
      fs.mkdirSync(absDest, { recursive: true });
    } else if (typeflag === "2") {
      const linkTarget = header.subarray(157, 257).toString("utf8").replace(/\0.*$/, "");
      fs.mkdirSync(path.dirname(absDest), { recursive: true });
      try {
        fs.symlinkSync(linkTarget, absDest);
      } catch {
        fs.writeFileSync(absDest, linkTarget, { mode });
      }
    } else if (typeflag === "0" || typeflag === "\0" || typeflag === "") {
      fs.mkdirSync(path.dirname(absDest), { recursive: true });
      fs.writeFileSync(absDest, fileData, { mode });
    }
  }
}

export interface PrepareWorkCopyOptions {
  cleanDir: string;
  baseSha: string;
  targetDir: string;
  ledger?: Ledger;
}

export interface WorkCopyDirs {
  snapshotDir: string;
  workDir: string;
}

export async function prepareWorkCopy(options: PrepareWorkCopyOptions): Promise<WorkCopyDirs> {
  const { cleanDir, baseSha, targetDir, ledger } = options;

  const snapshotDir = resolveInside(targetDir, "snapshot");
  const workDir = resolveInside(targetDir, "work");

  const cleanDirGit = cleanDir.replace(/\\/g, "/");

  let baseCommit = baseSha;
  try {
    await execFileAsync("git", ["cat-file", "-e", baseSha], { cwd: cleanDirGit });
  } catch {
    try {
      const { stdout: headOut } = await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: cleanDirGit });
      baseCommit = headOut.trim();
    } catch {
      baseCommit = "HEAD";
    }
  }

  fs.mkdirSync(targetDir, { recursive: true });
  const tempArchiveFile = path.join(targetDir, `archive-${Date.now()}-${Math.random().toString(36).substring(2)}.tar`);

  try {
    await execFileAsync("git", ["archive", "--format=tar", `--output=${tempArchiveFile.replace(/\\/g, "/")}`, baseCommit], {
      cwd: cleanDirGit
    });

    const tarBuf = fs.readFileSync(tempArchiveFile);

    fs.rmSync(snapshotDir, { recursive: true, force: true });
    fs.rmSync(workDir, { recursive: true, force: true });

    extractTarBuffer(tarBuf, snapshotDir);
    extractTarBuffer(tarBuf, workDir);

    ledger?.append("work_copy", "prepared", { targetDir, baseSha });

    return { snapshotDir, workDir };
  } finally {
    if (fs.existsSync(tempArchiveFile)) {
      try {
        fs.unlinkSync(tempArchiveFile);
      } catch {
        // ignore failure if unlinking
      }
    }
  }
}

export function copyDirectory(src: string, dest: string): void {
  fs.mkdirSync(dest, { recursive: true });
  const entries = fs.readdirSync(src, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirectory(srcPath, destPath);
    } else if (entry.isSymbolicLink()) {
      const linkTarget = fs.readlinkSync(srcPath);
      try {
        fs.symlinkSync(linkTarget, destPath);
      } catch {
        fs.copyFileSync(srcPath, destPath);
      }
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

export function cleanWorkCopy(snapshotDir: string, workDir: string, ledger?: Ledger): void {
  fs.rmSync(workDir, { recursive: true, force: true });
  if (fs.existsSync(snapshotDir)) {
    copyDirectory(snapshotDir, workDir);
  }
  ledger?.append("sandbox.cleaned", "cleaned", { workDir });
}
