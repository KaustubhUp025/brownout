import YAML from "yaml";
import { ChangeSet } from "./types.js";

export interface CheckWorkflowsResult {
  violations: string[];
  tierReasons: string[];
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function isDeepEqual(a: any, b: any): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function checkWorkflowRules(changeSet: ChangeSet): CheckWorkflowsResult {
  const violations: string[] = [];
  const tierReasons: string[] = [];

  const workflowFiles = [
    ...Object.keys(changeSet.added),
    ...Object.keys(changeSet.modified),
    ...changeSet.deleted
  ].filter(
    (f) => f.startsWith(".github/workflows/") && (f.endsWith(".yml") || f.endsWith(".yaml"))
  );

  for (const file of workflowFiles) {
    if (changeSet.added[file] !== undefined) {
      violations.push(`Adding new workflow file '${file}' is forbidden.`);
      continue;
    }

    if (changeSet.deleted.includes(file)) {
      violations.push(`Deleting workflow file '${file}' is forbidden.`);
      continue;
    }

    const curYamlStr = changeSet.modified[file];
    if (curYamlStr === undefined) continue;

    tierReasons.push(`Workflow file '${file}' modified`);

    // We need base content for comparison, but here in changeSet modified we parse curYamlStr.
    // Base content will be parsed in index.ts or passed in options.
  }

  return { violations, tierReasons };
}

export function checkWorkflowYamlDiff(
  file: string,
  baseYamlStr: string,
  curYamlStr: string
): { violations: string[]; tierReasons: string[] } {
  const violations: string[] = [];
  const tierReasons: string[] = [];

  if (curYamlStr.includes("continue-on-error")) {
    violations.push(`Adding 'continue-on-error' in workflow file '${file}' is forbidden.`);
  }

  if (curYamlStr.includes("secrets") && !baseYamlStr.includes("secrets")) {
    violations.push(`Modifying workflow secrets in '${file}' is forbidden.`);
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let baseYaml: any = null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let curYaml: any = null;

  try {
    baseYaml = baseYamlStr ? YAML.parse(baseYamlStr) : null;
  } catch (err) {
    violations.push(`Failed to parse base workflow YAML in '${file}': ${String(err)}`);
    return { violations, tierReasons };
  }

  try {
    curYaml = curYamlStr ? YAML.parse(curYamlStr) : null;
  } catch (err) {
    violations.push(`Failed to parse workflow YAML in '${file}': ${String(err)}`);
    return { violations, tierReasons };
  }

  if (!curYaml || typeof curYaml !== "object") {
    violations.push(`Invalid workflow YAML structure in '${file}'.`);
    return { violations, tierReasons };
  }

  if (!baseYaml || typeof baseYaml !== "object") {
    violations.push(`Cannot create new workflow file '${file}'.`);
    return { violations, tierReasons };
  }

  if (curYamlStr.includes("continue-on-error")) {
    violations.push(`Adding 'continue-on-error' in workflow file '${file}' is forbidden.`);
  }

  if (curYamlStr.includes("secrets") && !baseYamlStr.includes("secrets")) {
    violations.push(`Modifying workflow secrets in '${file}' is forbidden.`);
  }

  const structuralTopKeys = ["on", "permissions", "env", "defaults", "concurrency"];
  for (const key of structuralTopKeys) {
    if (!isDeepEqual(baseYaml[key], curYaml[key])) {
      violations.push(`Modifying workflow top-level '${key}' in '${file}' is forbidden.`);
    }
  }

  const baseJobKeys = Object.keys(baseYaml.jobs || {});
  const curJobKeys = Object.keys(curYaml.jobs || {});

  if (!isDeepEqual(baseJobKeys, curJobKeys)) {
    violations.push(`Adding, removing, or reordering jobs in workflow file '${file}' is forbidden.`);
  }

  const structuralJobKeys = [
    "runs-on",
    "permissions",
    "env",
    "defaults",
    "concurrency",
    "if",
    "continue-on-error",
    "secrets",
    "strategy",
    "services"
  ];

  for (const jobKey of curJobKeys) {
    const baseJob = baseYaml.jobs[jobKey] || {};
    const curJob = curYaml.jobs[jobKey] || {};

    for (const key of structuralJobKeys) {
      if (!isDeepEqual(baseJob[key], curJob[key])) {
        if (key === "continue-on-error") {
          violations.push(`Adding or modifying 'continue-on-error' in job '${jobKey}' of '${file}' is forbidden.`);
        } else {
          violations.push(`Modifying '${key}' in job '${jobKey}' of '${file}' is forbidden.`);
        }
      }
    }

    const baseSteps: any[] = Array.isArray(baseJob.steps) ? baseJob.steps : [];
    const curSteps: any[] = Array.isArray(curJob.steps) ? curJob.steps : [];

    if (baseSteps.length !== curSteps.length) {
      if (curYamlStr.includes("continue-on-error") && !baseYamlStr.includes("continue-on-error")) {
        violations.push(`Adding 'continue-on-error' in workflow file '${file}' is forbidden.`);
      } else {
        violations.push(`Adding, removing, or reordering steps in job '${jobKey}' of '${file}' is forbidden.`);
      }
      continue;
    }

    const structuralStepKeys = [
      "uses",
      "if",
      "continue-on-error",
      "env",
      "name",
      "id",
      "working-directory",
      "shell",
      "timeout-minutes",
      "secrets"
    ];

    for (let i = 0; i < curSteps.length; i++) {
      const baseStep = baseSteps[i] || {};
      const curStep = curSteps[i] || {};

      if (typeof curStep.uses === "string" && curStep.uses.includes("@")) {
        const parts = curStep.uses.split("@");
        const ref = parts[parts.length - 1];
        if (!/^[a-fA-F0-9]{40}$/.test(ref)) {
          violations.push(
            `Action '${curStep.uses}' in step ${i + 1} of job '${jobKey}' in '${file}' is not pinned to a 40-character hex commit SHA.`
          );
        }
      }

      for (const key of structuralStepKeys) {
        if (!isDeepEqual(baseStep[key], curStep[key])) {
          if (key === "continue-on-error") {
            violations.push(`Adding or modifying 'continue-on-error' in step ${i + 1} of job '${jobKey}' in '${file}' is forbidden.`);
          } else {
            violations.push(`Modifying '${key}' in step ${i + 1} of job '${jobKey}' in '${file}' is forbidden.`);
          }
        }
      }

      if (!isDeepEqual(baseStep.run, curStep.run)) {
        tierReasons.push(`Workflow step 'run' modified in '${file}' (job '${jobKey}', step ${i + 1})`);
      }

      if (!isDeepEqual(baseStep.with, curStep.with)) {
        tierReasons.push(`Workflow step 'with' modified in '${file}' (job '${jobKey}', step ${i + 1})`);
      }
    }
  }

  return { violations, tierReasons };
}
