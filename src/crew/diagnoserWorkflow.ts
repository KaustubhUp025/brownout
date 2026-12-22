import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  AgentWorkflowRunner,
  JsonObject,
  ModelProvider,
  OmegaRuntime,
  ToolRegistry,
  defineWorkflow,
  inputStep,
  outputStep,
  tool,
  toolStep
} from "@future-agi/omega-core";
import { CanaryJobComparison, CanaryResult, extractLogExcerpt } from "../canary/canary.js";
import { assertRepoAllowed } from "../config.js";
import { matchManifest, ManifestMatch } from "../diagnoser/matchManifest.js";
import {
  candidateLabel,
  findFixSurface,
  findRemovedToolFixSurface,
  FixSurfaceItem,
  FixSurfaceResult,
  normalizeComponent
} from "../diagnoser/fixSurface.js";
import { runLlmFallback, LlmDiagnosis } from "../diagnoser/llmFallback.js";
import { matchSignatures, REMOVED_NPM_TOOLS, SignatureMatch } from "../diagnoser/signatures.js";
import { GitHubClient, GhCliClient } from "../github/gh.js";
import { ImageShiftManifest } from "../scout/scoreRisk.js";
import { CheckpointStore, OmegaEvent, omegaCheckpointSaver } from "../store/checkpointStore.js";
import { Ledger } from "../store/ledger.js";
import { createWorkflowRunner } from "./omegaRunner.js";
import { resolveInside } from "../util/safePath.js";
import { findOldToolVersion } from "../diagnoser/oldToolVersion.js";
import { portablePath } from "../util/localPaths.js";
import { sanitizeLines, sanitizeTerminalOutput, validateComponent } from "../util/sanitize.js";

function safeResolvePath(filepath: string): string {
  try {
    return resolveInside(process.cwd(), filepath);
  } catch {
    return resolveInside(os.tmpdir(), filepath);
  }
}

/** The job id in a job's own URL, accepted only for a job of `repo` in the exact form GitHub gives. */
function jobIdFromUrl(url: unknown, repo: string): number | undefined {
  const prefix = `https://github.com/${repo}/actions/runs/`;
  if (typeof url !== "string" || !url.startsWith(prefix)) return undefined;
  const id = Number(/^[0-9]+\/job\/([0-9]+)$/.exec(url.slice(prefix.length))?.[1]);
  return Number.isSafeInteger(id) ? id : undefined;
}

export interface DiagnosisFile {
  repo: string;
  baseSha: string;
  sha7: string;
  from: string;
  to: string;
  canaryResultPath?: string;
  diagnoses: Diagnosis[];
}

export interface Diagnosis {
  workflow: string;
  job: string;
  failedStep?: string;
  component: string;
  kind: string;
  method: "signature" | "manifest" | "llm";
  confidence: number;
  evidence: string[];
  manifestRef?: string;
  signatureId?: string;
  sourceUrl?: string;
  fixSurface: FixSurfaceItem[];
  /** The package `candidateVersion` is a version of. */
  candidatePackage?: string;
  candidateVersion?: string;
  needsBisect?: boolean;
  /** Set when the job had no log excerpt, so nothing could be diagnosed, or when no automatic fix may start. */
  needsHuman?: boolean;
  /** One plain sentence on why the fix surface is what it is, or why a human is needed. */
  reason?: string;
  markdownSummary?: string;
}

export interface DiagnoserWorkflowInput {
  canaryPath: string;
  method: "auto" | "llm";
  manifestPath: string;
  runKey: string;
  runsDir: string;
}

export interface CreateDiagnoserToolsOptions {
  gh: GitHubClient;
  ledger: Ledger;
  store: CheckpointStore;
  provider?: ModelProvider;
  modelSpec?: string;
  beforeModelCall?: () => boolean;
  onToolStart?: (toolName: string) => void | Promise<void>;
  /** The fetch that reads the npm registry; `fetch` by default, a fake in tests. */
  fetchFn?: typeof fetch;
}

export interface DiagnoserJobData {
  workflowName: string;
  jobName: string;
  failedStep?: string;
  excerpt: string;
  jobComparison: CanaryJobComparison;
}

export function createDiagnoserTools({
  gh,
  ledger,
  store,
  provider,
  modelSpec,
  beforeModelCall,
  onToolStart,
  fetchFn = fetch
}: CreateDiagnoserToolsOptions) {
  const loadCanaryResult = tool({
    name: "load_canary_result",
    description: "Load canary result JSON and runner manifest",
    inputSchema: { canaryPath: "string", manifestPath: "string" },
    execute: async (input: Record<string, unknown>) => {
      const rawCanaryPath = String(input.canaryPath);
      const rawManifestPath = String(input.manifestPath || "data/image-shifts/ubuntu-24.04_to_ubuntu-26.04.json");

      ledger.append("load_canary_result", "started", { canaryPath: rawCanaryPath, manifestPath: rawManifestPath });
      if (onToolStart) await onToolStart("load_canary_result");

      const canaryPath = safeResolvePath(rawCanaryPath);
      const canaryRaw = fs.readFileSync(canaryPath, "utf8");
      const canaryResult = JSON.parse(canaryRaw) as CanaryResult;

      assertRepoAllowed(canaryResult.repo, ledger);

      const manifestPath = safeResolvePath(rawManifestPath);
      const manifestRaw = fs.readFileSync(manifestPath, "utf8");
      const manifest = JSON.parse(manifestRaw) as ImageShiftManifest;

      const regressionJobsData: DiagnoserJobData[] = [];

      for (const jobComp of canaryResult.jobs || []) {
        if (jobComp.verdict === "environment-regression") {
          let excerpt = "";
          const logExcerptPath = jobComp.canary?.logExcerptPath;
          if (logExcerptPath && fs.existsSync(logExcerptPath)) {
            excerpt = fs.readFileSync(logExcerptPath, "utf8");
          }

          // Only this job's own log is evidence; never substitute another one.
          if (!excerpt.trim()) {
            const where = { workflow: jobComp.workflowName, job: jobComp.name };
            const jobId = jobIdFromUrl(jobComp.canary?.url, canaryResult.repo);
            excerpt =
              jobId === undefined
                ? ""
                : extractLogExcerpt(await gh.getJobLog(canaryResult.repo, jobId), jobComp.canary?.failedStep);
            if (excerpt.trim()) {
              ledger.append("log.recovered", "completed", { ...where, jobId });
            } else {
              excerpt = "";
              ledger.append("log.missing", "detected", where);
            }
          }

          regressionJobsData.push({
            workflowName: jobComp.workflowName,
            jobName: jobComp.name,
            failedStep: jobComp.canary?.failedStep,
            excerpt,
            jobComparison: jobComp
          });
        }
      }

      ledger.append("load_canary_result", "completed", {
        repo: canaryResult.repo,
        baseSha: canaryResult.baseSha,
        regressionCount: regressionJobsData.length
      });

      return { canaryResult, manifest, regressionJobs: regressionJobsData } as unknown as JsonObject;
    }
  });

  const matchSignaturesStep = tool({
    name: "match_signatures",
    description: "Match log excerpts against known failure signatures",
    inputSchema: { regressionJobs: "array", manifest: "object" },
    execute: async (input: Record<string, unknown>) => {
      const regressionJobs = (input.regressionJobs ?? []) as DiagnoserJobData[];
      const manifest = input.manifest as ImageShiftManifest;

      ledger.append("match_signatures", "started", { jobCount: regressionJobs.length });
      if (onToolStart) await onToolStart("match_signatures");

      const signatureMatches: Record<string, SignatureMatch | null> = {};

      for (const job of regressionJobs) {
        const key = `${job.workflowName}:::${job.jobName}`;
        signatureMatches[key] = matchSignatures(job.excerpt, manifest);
      }

      const matchedCount = Object.values(signatureMatches).filter(Boolean).length;
      ledger.append("match_signatures", "completed", { matchedCount });

      return { signatureMatches } as unknown as JsonObject;
    }
  });

  const matchManifestStep = tool({
    name: "match_manifest",
    description: "Match log excerpts against manifest component names and versions",
    inputSchema: { regressionJobs: "array", manifest: "object", signatureMatches: "object", method: "string" },
    execute: async (input: Record<string, unknown>) => {
      const regressionJobs = (input.regressionJobs ?? []) as DiagnoserJobData[];
      const manifest = input.manifest as ImageShiftManifest;
      const signatureMatches = (input.signatureMatches ?? {}) as Record<string, SignatureMatch | null>;
      const method = String(input.method || "auto");

      ledger.append("match_manifest", "started", { jobCount: regressionJobs.length, method });
      if (onToolStart) await onToolStart("match_manifest");

      const manifestMatches: Record<string, ManifestMatch | null> = {};

      for (const job of regressionJobs) {
        const key = `${job.workflowName}:::${job.jobName}`;
        const hasSig = Boolean(signatureMatches[key]);
        if (!hasSig || method === "llm") {
          manifestMatches[key] = matchManifest(job.excerpt, manifest);
        } else {
          manifestMatches[key] = null;
        }
      }

      const matchedCount = Object.values(manifestMatches).filter(Boolean).length;
      ledger.append("match_manifest", "completed", { matchedCount });

      return { manifestMatches } as unknown as JsonObject;
    }
  });

  const llmFallbackStep = tool({
    name: "llm_fallback",
    description: "Run LLM fallback analysis for jobs without signature/manifest match",
    inputSchema: {
      regressionJobs: "array",
      manifest: "object",
      signatureMatches: "object",
      manifestMatches: "object",
      method: "string"
    },
    execute: async (input: Record<string, unknown>) => {
      const regressionJobs = (input.regressionJobs ?? []) as DiagnoserJobData[];
      const manifest = input.manifest as ImageShiftManifest;
      const signatureMatches = (input.signatureMatches ?? {}) as Record<string, SignatureMatch | null>;
      const manifestMatches = (input.manifestMatches ?? {}) as Record<string, ManifestMatch | null>;
      const method = String(input.method || "auto");

      ledger.append("llm_fallback", "started", { jobCount: regressionJobs.length, method });
      if (onToolStart) await onToolStart("llm_fallback");

      const llmMatches: Record<string, LlmDiagnosis | null> = {};

      for (const job of regressionJobs) {
        const key = `${job.workflowName}:::${job.jobName}`;
        const sigMatch = signatureMatches[key];
        const manMatch = manifestMatches[key];

        // Without a log there is no evidence to give the model, so the job stays unknown.
        const needsLlm = job.excerpt !== "" && (method === "llm" || (!sigMatch && !manMatch));
        if (needsLlm) {
          const llmResult = await runLlmFallback({
            jobName: job.jobName,
            excerpt: job.excerpt,
            manifest,
            store,
            ledger,
            provider,
            modelSpec,
            beforeModelCall
          });
          llmMatches[key] = llmResult;
        } else {
          llmMatches[key] = null;
        }
      }

      const count = Object.values(llmMatches).filter(Boolean).length;
      ledger.append("llm_fallback", "completed", { llmFallbackCount: count });

      return { llmMatches } as unknown as JsonObject;
    }
  });

  const findFixSurfaceStep = tool({
    name: "find_fix_surface",
    description: "Find repository files and lines touching diagnosed component",
    inputSchema: {
      canaryResult: "object",
      regressionJobs: "array",
      signatureMatches: "object",
      manifestMatches: "object",
      llmMatches: "object",
      method: "string"
    },
    execute: async (input: Record<string, unknown>) => {
      const canaryResult = input.canaryResult as CanaryResult;
      const regressionJobs = (input.regressionJobs ?? []) as DiagnoserJobData[];
      const signatureMatches = (input.signatureMatches ?? {}) as Record<string, SignatureMatch | null>;
      const manifestMatches = (input.manifestMatches ?? {}) as Record<string, ManifestMatch | null>;
      const llmMatches = (input.llmMatches ?? {}) as Record<string, LlmDiagnosis | null>;
      const method = String(input.method || "auto");

      ledger.append("find_fix_surface", "started", { repo: canaryResult.repo, baseSha: canaryResult.baseSha });
      if (onToolStart) await onToolStart("find_fix_surface");

      const intermediateDiagnoses: Array<{
        job: DiagnoserJobData;
        component: string;
        kind: string;
        methodUsed: "signature" | "manifest" | "llm";
        confidence: number;
        evidence: string[];
        sourceUrl?: string;
        signatureId?: string;
        needsBisect?: boolean;
      }> = [];

      for (const job of regressionJobs) {
        const key = `${job.workflowName}:::${job.jobName}`;
        const sig = signatureMatches[key];
        const man = manifestMatches[key];
        const llm = llmMatches[key];

        if (method === "llm" && llm) {
          intermediateDiagnoses.push({
            job,
            component: llm.component,
            kind: llm.kind,
            methodUsed: "llm",
            confidence: llm.confidence,
            evidence: llm.evidenceLines,
            needsBisect: llm.needsBisect
          });
        } else if (sig) {
          intermediateDiagnoses.push({
            job,
            component: sig.component,
            kind: sig.kind,
            methodUsed: "signature",
            confidence: sig.confidence,
            evidence: sig.evidence,
            sourceUrl: sig.sourceUrl,
            signatureId: sig.signatureId
          });
        } else if (man) {
          intermediateDiagnoses.push({
            job,
            component: man.component,
            kind: man.kind,
            methodUsed: "manifest",
            confidence: man.confidence,
            evidence: man.evidenceLines,
            sourceUrl: man.sourceUrl
          });
        } else if (llm) {
          intermediateDiagnoses.push({
            job,
            component: llm.component,
            kind: llm.kind,
            methodUsed: "llm",
            confidence: llm.confidence,
            evidence: llm.evidenceLines,
            needsBisect: llm.needsBisect
          });
        } else {
          intermediateDiagnoses.push({
            job,
            component: "unknown",
            kind: "unknown",
            methodUsed: "signature",
            confidence: 0,
            evidence: [],
            needsBisect: true
          });
        }
      }

      const fixSurfaceResults: Record<string, FixSurfaceResult> = {};

      for (const diag of intermediateDiagnoses) {
        const key = `${diag.job.workflowName}:::${diag.job.jobName}`;
        const removedTool = diag.signatureId?.startsWith("removed-tool-")
          ? REMOVED_NPM_TOOLS.get(diag.signatureId.slice("removed-tool-".length))
          : undefined;
        if (removedTool && diag.evidence[0] && diag.component === removedTool) {
          // A removed npm tool: where it is called decides what can fix it, so no dependency is searched.
          fixSurfaceResults[key] = await findRemovedToolFixSurface(
            canaryResult.repo,
            canaryResult.baseSha,
            diag.signatureId!.slice("removed-tool-".length),
            removedTool,
            diag.evidence[0],
            canaryResult.to,
            gh,
            () => findOldToolVersion(canaryResult.repo, diag.job.jobComparison.control, canaryResult.from, gh, fetchFn)
          );
        } else if (diag.component && diag.component !== "unknown") {
          const normComp = await normalizeComponent(
            diag.component,
            diag.evidence,
            canaryResult.repo,
            canaryResult.baseSha,
            gh,
            ledger
          );
          diag.component = normComp;
          fixSurfaceResults[key] = await findFixSurface(canaryResult.repo, canaryResult.baseSha, diag.component, gh, ledger);
        } else {
          fixSurfaceResults[key] = { fixSurface: [] };
        }
      }

      ledger.append("find_fix_surface", "completed", { count: Object.keys(fixSurfaceResults).length });

      return { intermediateDiagnoses, fixSurfaceResults } as unknown as JsonObject;
    }
  });

  const writeDiagnosisStep = tool({
    name: "write_diagnosis",
    description: "Write final diagnosis array and markdown summaries to runs directory",
    inputSchema: {
      canaryResult: "object",
      manifest: "object",
      intermediateDiagnoses: "array",
      fixSurfaceResults: "object",
      runsDir: "string",
      method: "string",
      canaryResultPath: "string"
    },
    execute: async (input: Record<string, unknown>) => {
      const canaryResult = input.canaryResult as CanaryResult;
      const manifest = input.manifest as ImageShiftManifest;
      const intermediateDiagnoses = (input.intermediateDiagnoses ?? []) as Array<{
        job: DiagnoserJobData;
        component: string;
        kind: string;
        methodUsed: "signature" | "manifest" | "llm";
        confidence: number;
        evidence: string[];
        sourceUrl?: string;
        signatureId?: string;
        needsBisect?: boolean;
      }>;
      const fixSurfaceResults = (input.fixSurfaceResults ?? {}) as Record<string, FixSurfaceResult>;
      const runsDir = String(input.runsDir || "runs");

      ledger.append("write_diagnosis", "started", { repo: canaryResult.repo });
      if (onToolStart) await onToolStart("write_diagnosis");

      const finalDiagnoses: Diagnosis[] = [];

      for (const diag of intermediateDiagnoses) {
        const key = `${diag.job.workflowName}:::${diag.job.jobName}`;
        const fixInfo = fixSurfaceResults[key] || { fixSurface: [] };

        const numConf = Number(diag.confidence);
        const clampedConf = Number.isNaN(numConf) || !Number.isFinite(numConf) ? 0 : Math.min(1, Math.max(0, numConf));
        const validComp = validateComponent(diag.component, ledger);

        const safeWf = sanitizeTerminalOutput(diag.job.workflowName);
        const safeJob = sanitizeTerminalOutput(diag.job.jobName);
        const safeComp = sanitizeTerminalOutput(validComp);
        const safeKind = sanitizeTerminalOutput(diag.kind);
        const safeMethod = sanitizeTerminalOutput(diag.methodUsed);
        const safeConf = sanitizeTerminalOutput(`${clampedConf}`);
        const safeFrom = sanitizeTerminalOutput(manifest.from);
        const safeTo = sanitizeTerminalOutput(manifest.to);
        const safeEvidence = diag.evidence.map((e) => sanitizeTerminalOutput(e));
        const noExcerpt = !diag.job.excerpt;
        const needsHuman = noExcerpt || fixInfo.needsHuman === true;
        const safeReason = fixInfo.reason ? sanitizeTerminalOutput(fixInfo.reason) : undefined;

        const fixSurfaceLines = fixInfo.fixSurface.map(
          (fsItem) => `- \`${sanitizeTerminalOutput(fsItem.path)}:${sanitizeTerminalOutput(`${fsItem.line}`)}\` (${sanitizeTerminalOutput(fsItem.kind)}): \`${sanitizeTerminalOutput(fsItem.declared)}\``
        );
        const safeCandidate = candidateLabel({
          candidatePackage: sanitizeTerminalOutput(fixInfo.candidatePackage ?? ""),
          candidateVersion: sanitizeTerminalOutput(fixInfo.candidateVersion ?? "")
        });

        const rawMarkdownSummary = `### Diagnosis: ${safeWf} / ${safeJob}
- **Verdict**: Environment Regression (${safeFrom} -> ${safeTo})
- **Component**: \`${safeComp}\` (\`${safeKind}\`)
- **Method**: ${safeMethod} (confidence: ${safeConf})
- **Evidence**:
${safeEvidence.map((e) => `  > ${e}`).join("\n")}
- **Fix Surface**:
${fixSurfaceLines.length > 0 ? fixSurfaceLines.join("\n") : "  (None found)"}
- **Candidate Version**: ${safeCandidate ?? "N/A"}${safeReason ? `\n- **Reason**: ${safeReason}` : ""}${noExcerpt ? "\n- **Needs a human**: no log excerpt for this job" : needsHuman ? "\n- **Needs a human**: yes" : ""}`;
        const markdownSummary = sanitizeLines(rawMarkdownSummary);

        finalDiagnoses.push({
          workflow: diag.job.workflowName,
          job: diag.job.jobName,
          failedStep: diag.job.failedStep,
          component: validComp,
          kind: diag.kind,
          method: diag.methodUsed,
          confidence: clampedConf,
          evidence: diag.evidence,
          manifestRef: manifest.sourceUrl,
          signatureId: diag.signatureId,
          sourceUrl: diag.sourceUrl,
          fixSurface: fixInfo.fixSurface,
          candidatePackage: fixInfo.candidatePackage,
          candidateVersion: fixInfo.candidateVersion,
          needsBisect: diag.needsBisect,
          needsHuman: needsHuman || undefined,
          reason: fixInfo.reason,
          markdownSummary
        });
      }

      const dateStr = new Date().toISOString().slice(0, 10);
      const sanitizedRepo = canaryResult.repo.replace(/[^a-zA-Z0-9._-]/g, "-");
      const outDir = path.join(runsDir, dateStr);
      fs.mkdirSync(outDir, { recursive: true });

      const method = String(input.method || "auto");
      const canaryResultPath = String(input.canaryResultPath || input.canaryPath || "");
      const filename = method === "llm" ? `diagnosis-${sanitizedRepo}-${canaryResult.sha7}.llm.json` : `diagnosis-${sanitizedRepo}-${canaryResult.sha7}.json`;
      const outFile = path.join(outDir, filename);

      const diagnosisOutput: DiagnosisFile = {
        repo: canaryResult.repo,
        baseSha: canaryResult.baseSha,
        sha7: canaryResult.sha7,
        from: manifest.from,
        to: manifest.to,
        canaryResultPath: canaryResultPath ? portablePath(canaryResultPath) : undefined,
        diagnoses: finalDiagnoses
      };

      fs.writeFileSync(outFile, JSON.stringify(diagnosisOutput, null, 2), "utf8");

      ledger.append("write_diagnosis", "completed", {
        outFile,
        diagnosisCount: finalDiagnoses.length,
        diagnoses: finalDiagnoses.map((d) => ({ job: `${d.workflow} / ${d.job}`, component: d.component, method: d.method }))
      });

      return { ...diagnosisOutput, diagnoses: finalDiagnoses, outFile } as unknown as JsonObject;
    }
  });

  return [
    loadCanaryResult,
    matchSignaturesStep,
    matchManifestStep,
    llmFallbackStep,
    findFixSurfaceStep,
    writeDiagnosisStep
  ];
}

export function buildDiagnoserWorkflow() {
  return defineWorkflow({
    id: "diagnoser-workflow",
    name: "Diagnoser Workflow",
    steps: [
      inputStep(),
      toolStep("load_canary_result", "load_canary_result", {
        arguments: {
          canaryPath: "{{input.canaryPath}}",
          manifestPath: "{{input.manifestPath}}"
        }
      }),
      toolStep("match_signatures", "match_signatures", {
        arguments: {
          regressionJobs: "{{nodes.load_canary_result.content.regressionJobs}}",
          manifest: "{{nodes.load_canary_result.content.manifest}}"
        }
      }),
      toolStep("match_manifest", "match_manifest", {
        arguments: {
          regressionJobs: "{{nodes.load_canary_result.content.regressionJobs}}",
          manifest: "{{nodes.load_canary_result.content.manifest}}",
          signatureMatches: "{{nodes.match_signatures.content.signatureMatches}}",
          method: "{{input.method}}"
        }
      }),
      toolStep("llm_fallback", "llm_fallback", {
        arguments: {
          regressionJobs: "{{nodes.load_canary_result.content.regressionJobs}}",
          manifest: "{{nodes.load_canary_result.content.manifest}}",
          signatureMatches: "{{nodes.match_signatures.content.signatureMatches}}",
          manifestMatches: "{{nodes.match_manifest.content.manifestMatches}}",
          method: "{{input.method}}"
        }
      }),
      toolStep("find_fix_surface", "find_fix_surface", {
        arguments: {
          canaryResult: "{{nodes.load_canary_result.content.canaryResult}}",
          regressionJobs: "{{nodes.load_canary_result.content.regressionJobs}}",
          signatureMatches: "{{nodes.match_signatures.content.signatureMatches}}",
          manifestMatches: "{{nodes.match_manifest.content.manifestMatches}}",
          llmMatches: "{{nodes.llm_fallback.content.llmMatches}}",
          method: "{{input.method}}"
        }
      }),
      toolStep("write_diagnosis", "write_diagnosis", {
        arguments: {
          canaryResult: "{{nodes.load_canary_result.content.canaryResult}}",
          manifest: "{{nodes.load_canary_result.content.manifest}}",
          intermediateDiagnoses: "{{nodes.find_fix_surface.content.intermediateDiagnoses}}",
          fixSurfaceResults: "{{nodes.find_fix_surface.content.fixSurfaceResults}}",
          runsDir: "{{input.runsDir}}",
          method: "{{input.method}}",
          canaryResultPath: "{{input.canaryPath}}"
        }
      }),
      outputStep("output", { inputFrom: "nodes.write_diagnosis.content" })
    ]
  }).workflow;
}

export interface RunDiagnoserWorkflowOptions {
  canaryPath: string;
  method?: "auto" | "llm";
  manifestPath?: string;
  gh?: GitHubClient;
  store: CheckpointStore;
  provider?: ModelProvider;
  modelSpec?: string;
  runKey?: string;
  runsDir?: string;
  beforeModelCall?: () => boolean;
  onToolStart?: (toolName: string) => void | Promise<void>;
  fetchFn?: typeof fetch;
}

export async function runDiagnoserWorkflow({
  canaryPath,
  method = "auto",
  manifestPath = "data/image-shifts/ubuntu-24.04_to_ubuntu-26.04.json",
  gh = new GhCliClient(),
  store,
  provider,
  modelSpec,
  runKey,
  runsDir = "runs",
  beforeModelCall,
  onToolStart,
  fetchFn
}: RunDiagnoserWorkflowOptions) {
  const resolvedCanaryPath = safeResolvePath(canaryPath);
  const rawCanary = fs.readFileSync(resolvedCanaryPath, "utf8");
  const canaryResult = JSON.parse(rawCanary) as CanaryResult;

  assertRepoAllowed(canaryResult.repo);

  const actualRunKey = runKey ?? `diagnoser:${canaryResult.repo}:${canaryResult.sha7}:${method}`;
  const ledger = new Ledger({ runId: actualRunKey, runsDir });
  ledger.append("workflow", "started", { canaryPath, method, manifestPath, repo: canaryResult.repo });

  const toolsList = createDiagnoserTools({ gh, ledger, store, provider, modelSpec, beforeModelCall, onToolStart, fetchFn });
  const runner = createWorkflowRunner({ toolsList, store, runKey: actualRunKey, ledger });
  const workflow = buildDiagnoserWorkflow();

  const result = await runner.run(workflow, {
    input: {
      canaryPath: resolvedCanaryPath,
      method,
      manifestPath,
      runKey: actualRunKey,
      runsDir
    }
  });

  ledger.append("workflow", "completed", { status: result.status });

  const outputObj = result.output as { diagnoses?: Diagnosis[]; outFile?: string } | undefined;
  const diagnoses = outputObj?.diagnoses ?? [];
  const outFile = outputObj?.outFile;

  return {
    runKey: actualRunKey,
    status: result.status,
    diagnoses,
    outFile,
    result
  };
}

export interface ResumeDiagnoserWorkflowOptions {
  runKey: string;
  gh?: GitHubClient;
  store: CheckpointStore;
  provider?: ModelProvider;
  modelSpec?: string;
  runsDir?: string;
  onToolStart?: (toolName: string) => void | Promise<void>;
}

export async function resumeDiagnoserWorkflow({
  runKey,
  gh = new GhCliClient(),
  store,
  provider,
  modelSpec,
  runsDir = "runs",
  onToolStart
}: ResumeDiagnoserWorkflowOptions) {
  const savedData = store.load(runKey);
  if (!savedData || !savedData.checkpoint) {
    throw new Error(`No saved checkpoint found for runKey '${runKey}'`);
  }

  const ledger = new Ledger({ runId: runKey, runsDir });
  ledger.append("workflow", "resumed", { superstep: savedData.checkpoint.superstep });

  const toolsList = createDiagnoserTools({ gh, ledger, store, provider, modelSpec, onToolStart });
  const runner = createWorkflowRunner({ toolsList, store, runKey, ledger });
  const workflow = buildDiagnoserWorkflow();

  const result = await runner.resume(
    workflow,
    { input: savedData.checkpoint.state.input },
    { checkpoint: savedData.checkpoint }
  );

  ledger.append("workflow", "completed", { status: result.status });

  const outputObj = result.output as { diagnoses?: Diagnosis[]; outFile?: string } | undefined;
  const diagnoses = outputObj?.diagnoses ?? [];
  const outFile = outputObj?.outFile;

  return {
    runKey,
    status: result.status,
    diagnoses,
    outFile,
    result
  };
}
