import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { assertRepoAllowed } from "../config.js";
import { Ledger } from "../store/ledger.js";
import { resolveInside } from "../util/safePath.js";
import { prepareWorkCopy, WorkCopyDirs } from "../sandbox/workCopy.js";

const execFileAsync = promisify(execFile);

export interface PrepareWorkspaceOptions {
  repo: string;
  baseSha: string;
  sha7: string;
  component: string;
  to: string;
  runKey: string;
  stateDir?: string;
  ledger?: Ledger;
}

export interface PreparedWorkspace extends WorkCopyDirs {
  cleanDir: string;
  branchName: string;
}

import { slug } from "../util/slug.js";
export { slug };

/** Renames the workspace of a run, keeping it. Returns the new path, or undefined if there is none. */
export function archiveWorkspace(runKey: string, stamp: string, stateDir = ".brownout-state"): string | undefined {
  const dir = path.resolve(process.cwd(), stateDir, "work", slug(runKey));
  if (!fs.existsSync(dir)) {
    return undefined;
  }
  const archivedDir = `${dir}.${stamp}.old`;
  fs.renameSync(dir, archivedDir);
  return archivedDir;
}

export async function prepareWorkspace(
  options: PrepareWorkspaceOptions
): Promise<PreparedWorkspace> {
  const { repo, baseSha, sha7, component, to, runKey, stateDir = ".brownout-state", ledger } = options;

  if (!repo.startsWith("file://") && !path.isAbsolute(repo) && !repo.endsWith(".git")) {
    assertRepoAllowed(repo, ledger);
  }

  const branchName = `tm/fix/${sha7}/${component}-${to}`;
  const runSlug = slug(runKey);
  const rawCleanDir = path.join(stateDir, "work", runSlug, "clean");
  const targetDir = path.join(stateDir, "work", runSlug);
  let cleanDir: string;
  try {
    cleanDir = resolveInside(process.cwd(), rawCleanDir);
  } catch (err: unknown) {
    cleanDir = path.resolve(process.cwd(), rawCleanDir);
  }

  const gitDir = path.join(cleanDir, ".git");
  const exists = fs.existsSync(gitDir);
  const cleanDirGit = cleanDir.replace(/\\/g, "/");

  fs.rmSync(path.resolve(cleanDir, "..", ".fake_tirion_75_used"), { force: true });
  fs.rmSync(path.resolve(cleanDir, "..", ".fake_tirion_invocations"), { force: true });
  fs.rmSync(path.join(cleanDir, ".fake_tirion_75_used"), { force: true });
  fs.rmSync(path.join(cleanDir, ".fake_tirion_invocations"), { force: true });

  if (exists) {
    const { stdout: statusOut } = await execFileAsync("git", ["status", "--porcelain"], { cwd: cleanDirGit });
    if (statusOut.trim().length > 0) {
      try {
        await execFileAsync("git", ["reset", "--hard", baseSha], { cwd: cleanDirGit });
      } catch (err: unknown) {
        await execFileAsync("git", ["reset", "--hard", "HEAD"], { cwd: cleanDirGit });
      }
      await execFileAsync("git", ["clean", "-fd"], { cwd: cleanDirGit });
      ledger?.append("workspace", "dirty_tree_reset", { cleanDir, baseSha });
    }
    try {
      await execFileAsync("git", ["checkout", "-B", branchName, baseSha], { cwd: cleanDirGit });
    } catch (err: unknown) {
      await execFileAsync("git", ["checkout", "-B", branchName, "HEAD"], { cwd: cleanDirGit });
    }
    ledger?.append("workspace", "resume.reused", { cleanDir, branchName, baseSha });
  } else {
    fs.mkdirSync(path.dirname(cleanDir), { recursive: true });

    let cloneUrl: string;
    if (fs.existsSync(repo)) {
      fs.mkdirSync(cleanDir, { recursive: true });
      const srcGit = fs.existsSync(path.join(repo, ".git")) ? path.join(repo, ".git") : repo;
      fs.cpSync(srcGit, path.join(cleanDir, ".git"), { recursive: true });
      const repoUrl = repo.replace(/\\/g, "/");
      await execFileAsync("git", ["config", "--local", "core.bare", "false"], { cwd: cleanDirGit }).catch((err: unknown) => {
        ledger?.append("workspace.git_config_error", "warn", { error: String(err) });
      });
      await execFileAsync("git", ["remote", "set-url", "origin", repoUrl], { cwd: cleanDirGit }).catch(async () => {
        await execFileAsync("git", ["remote", "add", "origin", repoUrl], { cwd: cleanDirGit }).catch(() => {});
      });
      try {
        await execFileAsync("git", ["checkout", "-B", branchName, baseSha], { cwd: cleanDirGit });
      } catch (err: unknown) {
        await execFileAsync("git", ["checkout", "-B", branchName, "HEAD"], { cwd: cleanDirGit });
      }
      await execFileAsync("git", ["reset", "--hard", "HEAD"], { cwd: cleanDirGit });
    } else if (path.isAbsolute(repo)) {
      cloneUrl = repo.replace(/\\/g, "/");
      ledger?.append("workspace", "cloning", { repo, cloneUrl, cleanDir });
      await execFileAsync("git", ["clone", cloneUrl, cleanDirGit]);
      await execFileAsync("git", ["checkout", "-B", branchName, baseSha], { cwd: cleanDirGit });
    } else if (repo.startsWith("file://") || repo.endsWith(".git")) {
      cloneUrl = repo;
      ledger?.append("workspace", "cloning", { repo, cloneUrl, cleanDir });
      await execFileAsync("git", ["clone", cloneUrl, cleanDirGit]);
      await execFileAsync("git", ["checkout", "-B", branchName, baseSha], { cwd: cleanDirGit });
    } else {
      cloneUrl = `https://github.com/${repo}.git`;
      ledger?.append("workspace", "cloning", { repo, cloneUrl, cleanDir });
      await execFileAsync("git", ["clone", cloneUrl, cleanDirGit]);
      await execFileAsync("git", ["checkout", "-B", branchName, baseSha], { cwd: cleanDirGit });
    }

    ledger?.append("workspace", "cloned", { cleanDir, branchName, baseSha });
  }

  const { snapshotDir, workDir } = await prepareWorkCopy({
    cleanDir,
    baseSha,
    targetDir: path.resolve(process.cwd(), targetDir),
    ledger
  });

  return { cleanDir, snapshotDir, workDir, branchName };
}
