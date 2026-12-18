import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import YAML from "yaml";
import { FixSurfaceItem } from "../diagnoser/fixSurface.js";

const execFileAsync = promisify(execFile);

export interface PrecheckOptions {
  repoDir: string;
  baseSha: string;
  fixSurface?: FixSurfaceItem[];
}

export interface PrecheckResult {
  ok: boolean;
  violations: string[];
  approvedFiles?: string[];
}

export function parseSemverTuple(vStr: string): [number, number, number] | null {
  const cleaned = vStr.replace(/^[\^~>=<v\s]+/, "").trim();
  const match = /^(\d+)\.(\d+)(?:\.(\d+))?/.exec(cleaned);
  if (!match) return null;
  const major = parseInt(match[1], 10);
  const minor = parseInt(match[2], 10);
  const patch = match[3] ? parseInt(match[3], 10) : 0;
  return [major, minor, patch];
}

export function compareSemverTuples(a: [number, number, number], b: [number, number, number]): number {
  if (a[0] !== b[0]) return a[0] - b[0];
  if (a[1] !== b[1]) return a[1] - b[1];
  return a[2] - b[2];
}

export function isExecutableConfig(filePath: string): boolean {
  const norm = filePath.replace(/\\/g, "/");
  const baseName = path.basename(norm);
  if (norm.startsWith(".github/") || norm.includes("/.github/")) {
    return true;
  }
  if (norm.startsWith(".husky/") || norm === ".husky" || norm.includes("/.husky/")) {
    return true;
  }
  if (baseName === ".npmrc" || baseName === "Makefile") {
    return true;
  }
  if (baseName === ".yarnrc" || baseName.startsWith(".yarnrc.")) {
    return true;
  }
  if (norm.endsWith(".sh")) {
    return true;
  }
  return false;
}

export function isTestFile(filePath: string): boolean {
  const norm = filePath.replace(/\\/g, "/");
  if (isExecutableConfig(norm)) {
    return false;
  }
  return (
    norm.startsWith("test/") ||
    norm.startsWith("tests/") ||
    norm.startsWith("__tests__/") ||
    norm.includes("/test/") ||
    norm.includes("/tests/") ||
    norm.includes("/__tests__/")
  );
}

export function isBaselineOrSnapshot(filePath: string): boolean {
  const norm = filePath.replace(/\\/g, "/");
  if (isExecutableConfig(norm)) {
    return false;
  }
  return (
    isTestFile(norm) ||
    ((norm.startsWith("test/") ||
      norm.startsWith("tests/") ||
      norm.startsWith("__tests__/") ||
      norm.includes("/test/") ||
      norm.includes("/tests/") ||
      norm.includes("/__tests__/")) &&
      (norm.endsWith(".snap") || norm.includes("__snapshots__")))
  );
}

export async function precheck(options: PrecheckOptions): Promise<PrecheckResult> {
  const { repoDir, baseSha, fixSurface = [] } = options;
  const violations: string[] = [];
  const repoDirGit = repoDir.replace(/\\/g, "/");

  try {
    await execFileAsync("git", ["add", "-N", "."], { cwd: repoDirGit });
  } catch {}

  let baseCommit = baseSha;
  try {
    await execFileAsync("git", ["cat-file", "-e", baseSha], { cwd: repoDirGit });
  } catch {
    try {
      const { stdout: headOut } = await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: repoDirGit });
      baseCommit = headOut.trim();
    } catch {
      baseCommit = "HEAD";
    }
  }

  let nameStatusOut = "";
  try {
    const res = await execFileAsync("git", ["diff", "--name-status", baseCommit], { cwd: repoDirGit });
    nameStatusOut = res.stdout;
  } catch (err: unknown) {
    violations.push(`Failed to run git diff against base SHA ${baseSha}: ${String(err)}`);
    return { ok: false, violations, approvedFiles: [] };
  }

  try {
    const statusRes = await execFileAsync("git", ["status", "--porcelain"], { cwd: repoDirGit });
    for (const line of statusRes.stdout.trim().split(/\r?\n/).filter(Boolean)) {
      if (line.startsWith("?? ")) {
        const untrackedFile = line.slice(3).trim();
        if (!nameStatusOut.includes(untrackedFile)) {
          nameStatusOut += `\nA\t${untrackedFile}`;
        }
      }
    }
  } catch {}

  const nameStatusLines = nameStatusOut.trim().split(/\r?\n/).filter(Boolean);
  const changedFiles: string[] = [];
  const statusMap = new Map<string, string>();

  for (const line of nameStatusLines) {
    const parts = line.split(/\s+/);
    const status = parts[0];
    const file = parts[parts.length - 1];
    changedFiles.push(file);
    statusMap.set(file, status);

    const normFile = file.replace(/\\/g, "/");
    if ((status.startsWith("A") || status.startsWith("?")) && normFile.startsWith(".github/workflows")) {
      violations.push(`Adding new file under '.github/workflows' is forbidden.`);
    }
  }

  const allowedPaths = new Set<string>();
  for (const item of fixSurface) {
    allowedPaths.add(item.path.replace(/\\/g, "/"));
  }
  allowedPaths.add("package-lock.json");

  const approvedFiles: string[] = [];
  for (const file of changedFiles) {
    const normFile = file.replace(/\\/g, "/");
    if (allowedPaths.has(normFile) || isBaselineOrSnapshot(normFile)) {
      approvedFiles.push(file);
    } else {
      violations.push(`File '${file}' is not in the allowed fix surface.`);
    }
  }

  const nonLockFiles = changedFiles.filter(
    (f) => f.replace(/\\/g, "/") !== "package-lock.json"
  );
  if (nonLockFiles.length > 10) {
    violations.push(`Too many changed files: ${nonLockFiles.length} (max 10 allowed).`);
  }

  try {
    const numstatRes = await execFileAsync(
      "git",
      ["diff", "--numstat", baseCommit, "--", ".", ":(exclude)package-lock.json"],
      { cwd: repoDirGit }
    );
    let totalLines = 0;
    for (const line of numstatRes.stdout.trim().split(/\r?\n/).filter(Boolean)) {
      const [added, deleted] = line.split(/\s+/);
      if (added !== "-" && deleted !== "-") {
        totalLines += parseInt(added, 10) + parseInt(deleted, 10);
      }
    }
    if (totalLines > 2000) {
      violations.push(`Too many changed lines: ${totalLines} (max 2,000 allowed).`);
    }
  } catch {
    // ignore diff numstat error
  }

  for (const [file, status] of statusMap.entries()) {
    if (isTestFile(file)) {
      if (status.startsWith("D") || status.startsWith("R")) {
        violations.push(`Deleting or renaming test file '${file}' is forbidden.`);
      }
    }
  }

  for (const file of changedFiles) {
    if (isTestFile(file) && !statusMap.get(file)?.startsWith("D")) {
      let baseContent = "";
      try {
        const baseRes = await execFileAsync("git", ["show", `${baseCommit}:${file}`], { cwd: repoDirGit });
        baseContent = baseRes.stdout;
      } catch {
        baseContent = "";
      }

      const curPath = path.join(repoDir, file);
      const curContent = fs.existsSync(curPath) ? fs.readFileSync(curPath, "utf8") : "";

      const countTests = (text: string) => (text.match(/\b(test|it)\s*\(/g) ?? []).length;
      const baseCount = countTests(baseContent);
      const curCount = countTests(curContent);

      if (curCount < baseCount) {
        violations.push(`Reducing or removing test cases in '${file}' is forbidden (${baseCount} -> ${curCount}).`);
      }
    }
  }

  let fullDiff = "";
  try {
    const diffRes = await execFileAsync("git", ["diff", baseCommit], { cwd: repoDirGit });
    fullDiff = diffRes.stdout;
  } catch {
    fullDiff = "";
  }

  const diffLines = fullDiff.split(/\r?\n/);
  let currentFile = "";

  for (const line of diffLines) {
    if (line.startsWith("--- a/") || line.startsWith("+++ b/")) {
      if (line.startsWith("+++ b/")) {
        currentFile = line.slice(6).trim();
      }
      continue;
    }

    if (line.startsWith("+") && !line.startsWith("+++")) {
      const addedContent = line.slice(1);

      if (/continue-on-error/i.test(addedContent)) {
        violations.push("Adding 'continue-on-error' is forbidden.");
      }
      if (/if\s*:\s*('false'|"false"|false)\b/i.test(addedContent)) {
        violations.push("Adding 'if: false' is forbidden.");
      }
      if (/secrets\b/i.test(addedContent) || /secrets\s*[\.\[:]/i.test(addedContent) || /\${{\s*secrets/i.test(addedContent)) {
        violations.push("Modifying workflow secrets is forbidden.");
      }

      if (currentFile.startsWith(".github/workflows/")) {
        if (/^\s*runs-on\s*:/i.test(addedContent)) {
          violations.push("Modifying 'runs-on' label in workflow files is forbidden.");
        }
        if (/uses\s*:\s*.*setup-/i.test(addedContent)) {
          violations.push("Modifying 'setup-*' action version in workflow files is forbidden.");
        }
        if (/^\s*on\s*:/i.test(addedContent)) {
          violations.push("Modifying workflow triggers ('on:') is forbidden.");
        }
        if (/^\s*permissions\s*:/i.test(addedContent)) {
          violations.push("Modifying workflow 'permissions' is forbidden.");
        }
        if (/pull_request_target/i.test(addedContent)) {
          violations.push("Modifying 'pull_request_target' trigger is forbidden.");
        }
      }
    }
  }

  for (const file of changedFiles) {
    const normFile = file.replace(/\\/g, "/");
    if (normFile.startsWith(".github/workflows/") && (normFile.endsWith(".yml") || normFile.endsWith(".yaml"))) {
      let baseYamlStr = "";
      try {
        const baseRes = await execFileAsync("git", ["show", `${baseCommit}:${file}`], { cwd: repoDirGit });
        baseYamlStr = baseRes.stdout;
      } catch {
        baseYamlStr = "";
      }
      const curPath = path.join(repoDir, file);
      const curYamlStr = fs.existsSync(curPath) ? fs.readFileSync(curPath, "utf8") : "";

      if (curYamlStr) {
        try {
          const baseYaml = baseYamlStr ? YAML.parse(baseYamlStr) : null;
          const curYaml = YAML.parse(curYamlStr);

          checkWorkflowYamlSecurity(baseYaml, curYaml, violations);
        } catch (err) {
          violations.push(`Failed to parse workflow YAML in '${file}': ${String(err)}`);
        }
      }
    }
  }

  if (changedFiles.some((f) => f.replace(/\\/g, "/") === "package.json")) {
    let basePkgStr = "";
    try {
      const basePkgRes = await execFileAsync("git", ["show", `${baseCommit}:package.json`], { cwd: repoDirGit });
      basePkgStr = basePkgRes.stdout;
    } catch {
      basePkgStr = "";
    }

    const curPkgPath = path.join(repoDir, "package.json");
    const curPkgStr = fs.existsSync(curPkgPath) ? fs.readFileSync(curPkgPath, "utf8") : "";

    if (curPkgStr) {
      try {
        const basePkg = basePkgStr ? JSON.parse(basePkgStr) : {};
        const curPkg = JSON.parse(curPkgStr);

        if (JSON.stringify(basePkg.scripts ?? {}) !== JSON.stringify(curPkg.scripts ?? {})) {
          violations.push("Modifying 'scripts' in package.json is forbidden.");
        }

        const depSections = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"];

        for (const sec of depSections) {
          const baseDeps = basePkg[sec] ?? {};
          const curDeps = curPkg[sec] ?? {};

          for (const [pkgName, baseVerRaw] of Object.entries(baseDeps)) {
            if (typeof baseVerRaw === "string" && curDeps[pkgName] && typeof curDeps[pkgName] === "string") {
              const curVerRaw = curDeps[pkgName] as string;
              const baseTuple = parseSemverTuple(baseVerRaw);
              const curTuple = parseSemverTuple(curVerRaw);

              if (baseTuple && curTuple) {
                if (compareSemverTuples(curTuple, baseTuple) < 0) {
                  violations.push(
                    `Version downgrade detected for '${pkgName}' in package.json: ${baseVerRaw} -> ${curVerRaw}.`
                  );
                }
              }
            }
          }
        }
      } catch {
        // ignore parse errors
      }
    }
  }

  const uniqueViolations = Array.from(new Set(violations));
  return {
    ok: uniqueViolations.length === 0,
    violations: uniqueViolations,
    approvedFiles: uniqueViolations.length === 0 ? approvedFiles : []
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function checkWorkflowYamlSecurity(baseYaml: any, curYaml: any, violations: string[]): void {
  if (!curYaml || typeof curYaml !== "object") return;

  if (baseYaml && JSON.stringify(baseYaml.on) !== JSON.stringify(curYaml.on)) {
    violations.push("Modifying workflow triggers ('on:') is forbidden.");
  }
  if (JSON.stringify(curYaml.on)?.includes("pull_request_target") && (!baseYaml?.on || !JSON.stringify(baseYaml.on).includes("pull_request_target"))) {
    violations.push("Modifying 'pull_request_target' trigger is forbidden.");
  }

  if (baseYaml && JSON.stringify(baseYaml.permissions) !== JSON.stringify(curYaml.permissions)) {
    violations.push("Modifying workflow 'permissions' is forbidden.");
  }

  const curJobs = curYaml.jobs || {};
  const baseJobs = baseYaml?.jobs || {};

  for (const [jobKey, curJob] of Object.entries<any>(curJobs)) {
    const baseJob = baseJobs[jobKey];

    if (baseJob && JSON.stringify(baseJob["runs-on"]) !== JSON.stringify(curJob["runs-on"])) {
      violations.push("Modifying 'runs-on' label in workflow files is forbidden.");
    }

    if (baseJob && JSON.stringify(baseJob.permissions) !== JSON.stringify(curJob.permissions)) {
      violations.push("Modifying workflow 'permissions' is forbidden.");
    }

    if (curJob["continue-on-error"] !== undefined && (!baseJob || JSON.stringify(baseJob["continue-on-error"]) !== JSON.stringify(curJob["continue-on-error"]))) {
      violations.push("Adding 'continue-on-error' is forbidden.");
    }

    if (baseJob && JSON.stringify(baseJob.if) !== JSON.stringify(curJob.if)) {
      violations.push("Modifying workflow job 'if' condition is forbidden.");
    }

    if (baseJob && JSON.stringify(baseJob.env) !== JSON.stringify(curJob.env)) {
      violations.push("Modifying workflow job env is forbidden.");
    }

    const curSteps: any[] = Array.isArray(curJob.steps) ? curJob.steps : [];
    const baseSteps: any[] = baseJob && Array.isArray(baseJob.steps) ? baseJob.steps : [];

    for (let i = 0; i < curSteps.length; i++) {
      const curStep = curSteps[i];
      const baseStep = baseSteps[i];

      if (curStep["continue-on-error"] !== undefined && (!baseStep || JSON.stringify(baseStep["continue-on-error"]) !== JSON.stringify(curStep["continue-on-error"]))) {
        violations.push("Adding 'continue-on-error' is forbidden.");
      }

      if (curStep.if !== undefined) {
        if (!baseStep || JSON.stringify(baseStep.if) !== JSON.stringify(curStep.if)) {
          if (curStep.if === false || curStep.if === "false" || curStep.if === "'false'" || curStep.if === '"false"') {
            violations.push("Adding 'if: false' is forbidden.");
          } else {
            violations.push("Modifying step 'if' condition is forbidden.");
          }
        }
      }

      if (curStep.uses !== undefined && (!baseStep || baseStep.uses !== curStep.uses)) {
        if (curStep.uses.includes("setup-") || (baseStep?.uses && baseStep.uses.includes("setup-"))) {
          violations.push("Modifying 'setup-*' action version in workflow files is forbidden.");
        } else {
          violations.push("Modifying action 'uses' in workflow files is forbidden.");
        }
      }

      if (curStep.with !== undefined && (!baseStep || JSON.stringify(baseStep.with) !== JSON.stringify(curStep.with))) {
        if (curStep.uses?.includes("setup-") || baseStep?.uses?.includes("setup-")) {
          violations.push("Modifying 'setup-*' action version in workflow files is forbidden.");
        }
      }

      if (baseStep && JSON.stringify(baseStep.env) !== JSON.stringify(curStep.env)) {
        violations.push("Modifying step env in workflow files is forbidden.");
      }
    }
  }
}
