import fs from "node:fs";
import path from "node:path";
import { BoundaryResult, CheckBoundaryOptions } from "./types.js";
import { walkAndDiffTrees } from "./treeWalk.js";
import { checkPathRules } from "./pathRules.js";
import { checkWorkflowRules, checkWorkflowYamlDiff } from "./workflowRules.js";
import { checkPackageJsonRules } from "./packageJsonRules.js";
import { regenerateLockfile, auditLockfile } from "./lockfileRules.js";
import { checkTestRules } from "./testRules.js";
import { checkSecretRules } from "./secretRules.js";
import { resolveInside, safeReadFile } from "../util/safePath.js";
import { DEFAULT_RECIPE } from "../recipes/recipes.js";
import { addedToolProblems } from "../recipes/addedTool.js";

export * from "./types.js";
export * from "./treeWalk.js";
export * from "./pathRules.js";
export * from "./workflowRules.js";
export * from "./packageJsonRules.js";
export * from "./lockfileRules.js";
export * from "./testRules.js";
export * from "./secretRules.js";

export async function checkBoundary(
  options: CheckBoundaryOptions
): Promise<BoundaryResult> {
  const { snapshotDir, workDir, fixSurface = [], recipe = DEFAULT_RECIPE, allowTestRegistry = false, lockfileRegenerator, expectedVersion } = options;

  const violations: string[] = [];
  const tierReasons: string[] = [];

  // 1. Tree walk (Node lstat, diff snapshot vs work)
  const treeWalkRes = walkAndDiffTrees(snapshotDir, workDir);
  violations.push(...treeWalkRes.violations);

  const { changeSet } = treeWalkRes;

  if (treeWalkRes.violations.length > 0) {
    return {
      ok: false,
      violations: Array.from(new Set(violations)),
      tier: "auto",
      tierReasons: [],
      changeSet,
      regeneratedLockfile: ""
    };
  }

  // 2. Path rules & Blast radius
  const pathRes = checkPathRules(changeSet, snapshotDir, fixSurface, recipe);
  violations.push(...pathRes.violations);
  tierReasons.push(...pathRes.tierReasons);

  // 3. Workflow rules
  const workflowFileCheck = checkWorkflowRules(changeSet);
  violations.push(...workflowFileCheck.violations);
  tierReasons.push(...workflowFileCheck.tierReasons);

  const workflowFiles = [
    ...Object.keys(changeSet.added),
    ...Object.keys(changeSet.modified)
  ].filter(
    (f) => f.startsWith(".github/workflows/") && (f.endsWith(".yml") || f.endsWith(".yaml"))
  );

  for (const file of workflowFiles) {
    let baseYamlStr = "";
    try {
      const snapAbs = resolveInside(snapshotDir, file);
      if (fs.existsSync(snapAbs)) {
        baseYamlStr = safeReadFile(snapAbs);
      }
    } catch (err: unknown) {
      baseYamlStr = "";
    }

    const curYamlStr = changeSet.added[file] ?? changeSet.modified[file] ?? "";
    const yamlDiffRes = checkWorkflowYamlDiff(file, baseYamlStr, curYamlStr);
    violations.push(...yamlDiffRes.violations);
    tierReasons.push(...yamlDiffRes.tierReasons);
  }

  // 4. package.json rules
  let basePkgStr = "";
  try {
    const snapPkgAbs = resolveInside(snapshotDir, "package.json");
    if (fs.existsSync(snapPkgAbs)) {
      basePkgStr = safeReadFile(snapPkgAbs);
    }
  } catch (err: unknown) {
    basePkgStr = "";
  }

  const curPkgStr = changeSet.added["package.json"] ?? changeSet.modified["package.json"];
  if (curPkgStr !== undefined) {
    const pkgRes = checkPackageJsonRules(basePkgStr, curPkgStr);
    violations.push(...pkgRes.violations);
    tierReasons.push(...pkgRes.tierReasons);
  }

  // 5. Lockfile discard, regenerate & audit
  let baseLockfileStr = "";
  try {
    const snapLockAbs = resolveInside(snapshotDir, "package-lock.json");
    if (fs.existsSync(snapLockAbs)) {
      baseLockfileStr = safeReadFile(snapLockAbs);
    }
  } catch (err: unknown) {
    baseLockfileStr = "";
  }

  const approvedPkgStr = curPkgStr ?? basePkgStr;
  let regeneratedLockfile = "";

  if (recipe.regeneratesNpmLockfile && approvedPkgStr && violations.length === 0) {
    try {
      regeneratedLockfile = await regenerateLockfile({
        approvedPkgStr,
        baseLockfileStr,
        allowTestRegistry,
        regenerator: lockfileRegenerator
      });
    } catch (err: any) {
      const sanitizedErr = String(err?.message || err);
      violations.push(`lockfile.regeneration-failed: ${sanitizedErr}`);
    }

    if (regeneratedLockfile) {
      const lockAuditRes = auditLockfile(
        baseLockfileStr,
        regeneratedLockfile,
        basePkgStr,
        allowTestRegistry
      );
      violations.push(...lockAuditRes.violations);
    }
  }

  // 5b. The recipe that adds a tool: exactly that one entry, in package.json and in the lockfile.
  if (recipe.id === "removed-npm-tool") {
    violations.push(
      ...addedToolProblems({
        basePackageJson: basePkgStr,
        headPackageJson: approvedPkgStr,
        baseLockfile: baseLockfileStr,
        headLockfile: regeneratedLockfile,
        expectedVersion
      })
    );
  }

  // 6. Test rules
  const testRes = checkTestRules(changeSet, snapshotDir);
  violations.push(...testRes.violations);
  tierReasons.push(...testRes.tierReasons);

  // 7. Secret rules
  const secretRes = checkSecretRules(changeSet, snapshotDir);
  violations.push(...secretRes.violations);

  const uniqueViolations = Array.from(new Set(violations));
  const uniqueTierReasons = Array.from(new Set(tierReasons));
  const isOk = uniqueViolations.length === 0;
  const tier: "auto" | "human-review" = uniqueTierReasons.length > 0 ? "human-review" : "auto";

  return {
    ok: isOk,
    violations: uniqueViolations,
    tier,
    tierReasons: uniqueTierReasons,
    changeSet,
    regeneratedLockfile
  };
}
