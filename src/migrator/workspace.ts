import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import { assertRepoAllowed } from "../config.js";
import { Ledger } from "../store/ledger.js";
import { resolveInside } from "../util/safePath.js";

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

export function slug(key: string): string {
  const clean = key.replace(/[^a-zA-Z0-9._-]/g, "_");
  if (clean.length > 40) {
    let hash = 0;
    for (let i = 0; i < key.length; i++) {
      hash = (hash << 5) - hash + key.charCodeAt(i);
      hash |= 0;
    }
    const hashStr = Math.abs(hash).toString(36);
    return `${clean.slice(0, 30)}_${hashStr}`;
  }
  return clean;
}

export async function prepareWorkspace(
  options: PrepareWorkspaceOptions
): Promise<{ repoDir: string; branchName: string }> {
  const { repo, baseSha, sha7, component, to, runKey, stateDir = ".brownout-state", ledger } = options;

  if (!repo.startsWith("file://") && !path.isAbsolute(repo) && !repo.endsWith(".git")) {
    assertRepoAllowed(repo, ledger);
  }

  const branchName = `tm/fix/${sha7}/${component}-${to}`;
  const rawRepoDir = path.join(stateDir, "work", slug(runKey), "repo");
  let repoDir: string;
  try {
    repoDir = resolveInside(process.cwd(), rawRepoDir);
  } catch {
    repoDir = path.resolve(process.cwd(), rawRepoDir);
  }

  const gitDir = path.join(repoDir, ".git");
  const exists = fs.existsSync(gitDir);
  const repoDirGit = repoDir.replace(/\\/g, "/");

  fs.rmSync(path.resolve(repoDir, "..", ".fake_tirion_75_used"), { force: true });
  fs.rmSync(path.resolve(repoDir, "..", ".fake_tirion_invocations"), { force: true });
  fs.rmSync(path.join(repoDir, ".fake_tirion_75_used"), { force: true });
  fs.rmSync(path.join(repoDir, ".fake_tirion_invocations"), { force: true });

  if (exists) {
    const { stdout: statusOut } = await execFileAsync("git", ["status", "--porcelain"], { cwd: repoDirGit });
    if (statusOut.trim().length > 0) {
      try {
        await execFileAsync("git", ["reset", "--hard", baseSha], { cwd: repoDirGit });
      } catch {
        await execFileAsync("git", ["reset", "--hard", "HEAD"], { cwd: repoDirGit });
      }
      await execFileAsync("git", ["clean", "-fd"], { cwd: repoDirGit });
      ledger?.append("workspace", "dirty_tree_reset", { repoDir, baseSha });
    }
    try {
      await execFileAsync("git", ["checkout", "-B", branchName, baseSha], { cwd: repoDirGit });
    } catch {
      await execFileAsync("git", ["checkout", "-B", branchName, "HEAD"], { cwd: repoDirGit });
    }
    ledger?.append("workspace", "resume.reused", { repoDir, branchName, baseSha });
  } else {
    fs.mkdirSync(path.dirname(repoDir), { recursive: true });

    let cloneUrl: string;
    if (fs.existsSync(repo)) {
      fs.mkdirSync(repoDir, { recursive: true });
      fs.cpSync(repo, path.join(repoDir, ".git"), { recursive: true });
      await execFileAsync("git", ["config", "--local", "core.bare", "false"], { cwd: repoDirGit }).catch(() => {});
      try {
        await execFileAsync("git", ["checkout", "-B", branchName, baseSha], { cwd: repoDirGit });
      } catch {
        await execFileAsync("git", ["checkout", "-B", branchName, "HEAD"], { cwd: repoDirGit });
      }
      await execFileAsync("git", ["reset", "--hard", "HEAD"], { cwd: repoDirGit });
      ledger?.append("workspace", "cloned", { repoDir, branchName, baseSha });
      return { repoDir, branchName };
    } else if (path.isAbsolute(repo)) {
      cloneUrl = repo.replace(/\\/g, "/");
    } else if (repo.startsWith("file://") || repo.endsWith(".git")) {
      cloneUrl = repo;
    } else {
      cloneUrl = `https://github.com/${repo}.git`;
    }

    ledger?.append("workspace", "cloning", { repo, cloneUrl, repoDir });
    await execFileAsync("git", ["clone", cloneUrl, repoDirGit]);
    await execFileAsync("git", ["checkout", "-B", branchName, baseSha], { cwd: repoDirGit });
    ledger?.append("workspace", "cloned", { repoDir, branchName, baseSha });
  }

  return { repoDir, branchName };
}
