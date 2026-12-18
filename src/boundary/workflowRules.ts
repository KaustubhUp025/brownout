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
    (f) => f.startsWith(".github/") || f.includes("/.github/")
  );

  for (const file of workflowFiles) {
    violations.push(`workflow.agent-edit-forbidden: Any change under .github/ is forbidden ('${file}').`);
  }

  return { violations, tierReasons };
}

const SECRET_SCALAR_REGEXES = [
  /\$\{\{\s*secrets.*?\}}\}/i,
  /secrets\[.*?\]/i,
  /github\.token/i,
  /GITHUB_TOKEN/
];

function collectYamlScalars(obj: unknown, set: Set<string>): void {
  if (typeof obj === "string") {
    set.add(obj);
  } else if (obj && typeof obj === "object") {
    for (const k of Object.keys(obj)) {
      set.add(k);
      collectYamlScalars((obj as Record<string, unknown>)[k], set);
    }
  }
}

function findSecretScalars(yamlStr: string, yamlObj: unknown): string[] {
  const scalars = new Set<string>();
  if (yamlObj) {
    collectYamlScalars(yamlObj, scalars);
  }
  if (typeof yamlStr === "string") {
    for (const line of yamlStr.split(/\r?\n/)) {
      scalars.add(line);
    }
  }
  const found: string[] = [];
  for (const s of scalars) {
    for (const re of SECRET_SCALAR_REGEXES) {
      if (re.test(s)) {
        found.push(s);
        break;
      }
    }
  }
  return found;
}

export function checkWorkflowYamlDiff(
  file: string,
  baseYamlStr: string,
  curYamlStr: string
): { violations: string[]; tierReasons: string[] } {
  const violations: string[] = [];
  const tierReasons: string[] = [];

  // Always flag agent workflow edits as a violation
  violations.push(`workflow.agent-edit-forbidden: Any change under .github/ is forbidden ('${file}').`);

  if (curYamlStr.includes("continue-on-error")) {
    violations.push(`Adding 'continue-on-error' in workflow file '${file}' is forbidden.`);
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let baseYaml: any = null;
  let curYaml: any = null;

  try {
    baseYaml = baseYamlStr ? YAML.parse(baseYamlStr) : null;
  } catch {
    // ignore parse error for secret scanning fallback
  }

  try {
    curYaml = curYamlStr ? YAML.parse(curYamlStr) : null;
  } catch {
    // ignore parse error for secret scanning fallback
  }

  const baseSecretScalars = findSecretScalars(baseYamlStr, baseYaml);
  const curSecretScalars = findSecretScalars(curYamlStr, curYaml);
  const newSecretScalars = curSecretScalars.filter((s) => !baseSecretScalars.includes(s));
  if (newSecretScalars.length > 0) {
    violations.push(`Modifying workflow secrets in '${file}' is forbidden.`);
  }

  if (!curYaml || typeof curYaml !== "object") {
    violations.push(`Invalid workflow YAML structure in '${file}'.`);
    return { violations, tierReasons };
  }

  if (!baseYaml || typeof baseYaml !== "object") {
    violations.push(`Cannot create new workflow file '${file}'.`);
    return { violations, tierReasons };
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
        violations.push(`workflow.agent-edit-forbidden: Workflow step 'run' modified in '${file}' (job '${jobKey}', step ${i + 1}).`);
      }

      if (!isDeepEqual(baseStep.with, curStep.with)) {
        violations.push(`workflow.agent-edit-forbidden: Workflow step 'with' modified in '${file}' (job '${jobKey}', step ${i + 1}).`);
      }
    }
  }

  return { violations, tierReasons };
}
