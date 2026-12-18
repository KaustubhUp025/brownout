import YAML from "yaml";
import { WorkflowFile } from "../github/gh.js";
import { Ledger } from "../store/ledger.js";

const JOB_ID_REGEX = /^[A-Za-z_][A-Za-z0-9_-]*$/;

export interface ParsedJob {
  id: string;
  name?: string;
  workflowPath: string;
  runsOn: string | null;
  runsOnRaw: any;
  usesActions: string[];
  setupInputs: Record<string, string>;
  runCommands: string[];
  matrix?: Record<string, any>;
}

export interface ParsedWorkflow {
  name?: string;
  path: string;
  jobs: ParsedJob[];
}

function resolveMatrixValue(val: any, matrix?: Record<string, any>): string | null {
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
  let doc: any = {};
  try {
    doc = YAML.parse(content) || {};
  } catch {
    doc = {};
  }

  const workflowName = doc.name;
  const rawJobs = doc.jobs || {};
  const jobs: ParsedJob[] = [];

  for (const [jobId, jobObj] of Object.entries<any>(rawJobs)) {
    if (!jobObj || typeof jobObj !== "object") continue;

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

    const matrix = jobObj.strategy?.matrix || undefined;
    const runsOnRaw = jobObj["runs-on"];
    const runsOn = resolveMatrixValue(runsOnRaw, matrix);

    const usesActions: string[] = [];
    const setupInputs: Record<string, string> = {};
    const runCommands: string[] = [];

    const steps = Array.isArray(jobObj.steps) ? jobObj.steps : [];
    for (const step of steps) {
      if (!step || typeof step !== "object") continue;

      if (step.uses && typeof step.uses === "string") {
        usesActions.push(step.uses);
      }

      if (step.run && typeof step.run === "string") {
        runCommands.push(step.run);
      }

      if (step.with && typeof step.with === "object") {
        for (const inputName of ["node-version", "python-version", "ruby-version", "java-version", "go-version"]) {
          if (step.with[inputName] !== undefined) {
            const rawVal = step.with[inputName];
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
      name: jobObj.name || jobId,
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
