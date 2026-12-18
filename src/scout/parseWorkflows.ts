import YAML from "yaml";
import { WorkflowFile } from "../github/gh.js";
import { Ledger } from "../store/ledger.js";

const JOB_ID_REGEX = /^[A-Za-z_][A-Za-z0-9_-]*$/;

export interface ParsedJob {
  id: string;
  name?: string;
  workflowPath: string;
  runsOn: string | null;
  runsOnRaw: unknown;
  usesActions: string[];
  setupInputs: Record<string, string>;
  runCommands: string[];
  matrix?: Record<string, unknown>;
}

export interface ParsedWorkflow {
  name?: string;
  path: string;
  jobs: ParsedJob[];
}

function resolveMatrixValue(val: unknown, matrix?: Record<string, unknown>): string | null {
  if (typeof val === "string") {
    const match = val.match(/\$\{\{\s*matrix\.([\w-]+)\s*\}\}/);
    if (match && matrix) {
      const key = match[1];
      const matrixVal = matrix[key];
      if (typeof matrixVal === "string") {
        return matrixVal;
      }
      if (Array.isArray(matrixVal) && matrixVal.length > 0 && typeof matrixVal[0] === "string") {
        return matrixVal[0];
      }
    }
    return val;
  }
  if (Array.isArray(val) && val.length > 0) {
    return resolveMatrixValue(val[0], matrix);
  }
  return null;
}

export function parseWorkflowYaml(content: string, path: string, ledger?: Ledger): ParsedWorkflow {
  let doc: Record<string, unknown> = {};
  try {
    doc = (YAML.parse(content) as Record<string, unknown>) || {};
  } catch {
    doc = {};
  }

  const workflowName = typeof doc.name === "string" ? doc.name : undefined;
  const rawJobs = (doc.jobs as Record<string, unknown>) || {};
  const jobs: ParsedJob[] = [];

  for (const [jobId, jobObjRaw] of Object.entries(rawJobs)) {
    if (!jobObjRaw || typeof jobObjRaw !== "object") continue;
    const jobObj = jobObjRaw as Record<string, unknown>;

    if (!JOB_ID_REGEX.test(jobId)) {
      if (ledger) {
        ledger.append("parser", "warning", {
          path,
          jobId,
          reason: `Skipped job with invalid job ID '${jobId}'`
        });
      }
      continue;
    }

    const strategy = jobObj.strategy as Record<string, unknown> | undefined;
    const matrix = (strategy?.matrix as Record<string, unknown>) || undefined;
    const runsOnRaw = jobObj["runs-on"];
    const runsOn = resolveMatrixValue(runsOnRaw, matrix);

    const usesActions: string[] = [];
    const setupInputs: Record<string, string> = {};
    const runCommands: string[] = [];

    const steps = Array.isArray(jobObj.steps) ? jobObj.steps : [];
    for (const stepRaw of steps) {
      if (!stepRaw || typeof stepRaw !== "object") continue;
      const step = stepRaw as Record<string, unknown>;

      if (step.uses && typeof step.uses === "string") {
        usesActions.push(step.uses);
      }

      if (step.run && typeof step.run === "string") {
        runCommands.push(step.run);
      }

      if (step.with && typeof step.with === "object") {
        const stepWith = step.with as Record<string, unknown>;
        for (const inputName of ["node-version", "python-version", "ruby-version", "java-version", "go-version"]) {
          if (stepWith[inputName] !== undefined) {
            const rawVal = stepWith[inputName];
            const resolvedVal = resolveMatrixValue(rawVal, matrix);
            if (resolvedVal) {
              setupInputs[inputName] = String(resolvedVal);
            }
          }
        }
      }
    }

    jobs.push({
      id: jobId,
      name: (typeof jobObj.name === "string" ? jobObj.name : undefined) || jobId,
      workflowPath: path,
      runsOn,
      runsOnRaw,
      usesActions,
      setupInputs,
      runCommands,
      matrix
    });
  }

  return {
    name: workflowName,
    path,
    jobs
  };
}

export function parseWorkflows(files: WorkflowFile[], ledger?: Ledger): ParsedWorkflow[] {
  return files.map((file) => parseWorkflowYaml(file.content, file.path, ledger));
}
