import crypto from "node:crypto";
import { createProviderFromModel, ModelProvider } from "@future-agi/omega-core";
import { ImageShiftManifest } from "../scout/scoreRisk.js";
import { CheckpointStore } from "../store/checkpointStore.js";
import { Ledger } from "../store/ledger.js";
import { sanitizeTerminalOutput, validateComponent } from "../util/sanitize.js";
import { MODEL_KEY_ENV, MODEL_SPEC } from "../config/model.js";

export interface LlmDiagnosis {
  component: string;
  kind: string;
  confidence: number;
  evidenceLines: string[];
  explanation: string;
  needsBisect?: boolean;
  error?: string;
}

export interface RunLlmFallbackOptions {
  jobName: string;
  excerpt: string;
  manifest: ImageShiftManifest;
  store?: CheckpointStore;
  ledger?: Ledger;
  provider?: ModelProvider;
  modelSpec?: string;
  /** Asked before every model call; `false` stops the call, for example when a budget is used up. */
  beforeModelCall?: () => boolean;
}

function unresolved(explanation: string, error?: string): LlmDiagnosis {
  return { component: "unknown", kind: "unknown", confidence: 0, evidenceLines: [], explanation, needsBisect: true, error };
}

export function computeLlmCacheKey(jobName: string, excerpt: string): string {
  const hash = crypto.createHash("sha256").update(`${jobName}:${excerpt}`).digest("hex");
  return `llm_diag:${hash}`;
}

export async function runLlmFallback({
  jobName,
  excerpt,
  manifest,
  store,
  ledger,
  provider,
  modelSpec = MODEL_SPEC,
  beforeModelCall
}: RunLlmFallbackOptions): Promise<LlmDiagnosis> {
  const cacheKey = computeLlmCacheKey(jobName, excerpt);

  if (store) {
    const cached = store.load<LlmDiagnosis>(cacheKey);
    if (cached && typeof cached.component === "string" && Array.isArray(cached.evidenceLines)) {
      return cached;
    }
  }

  const apiKey = process.env[MODEL_KEY_ENV]?.trim();
  let modelProvider = provider;
  if (!modelProvider && apiKey) {
    // This reads untrusted CI logs: no server tools and no gateway. The empty env stops
    // Omega from reading ANTHROPIC_* variables, such as a base URL that would get the key.
    modelProvider = createProviderFromModel(modelSpec, {
      apiKey,
      env: {},
      providerDefaults: false,
      oneKey: false
    });
  }

  const systemPrompt = `You are an expert CI/CD environment engineer. Analyze the provided GitHub Actions failing log excerpt and runner image manifest.
Identify which tool, dependency, or package must change to fix the breakage (the OS image upgrade is the given context, so NEVER name an OS such as "ubuntu" or "windows" or "macos" as the component; name the specific tool, package, or dependency that must change).
Answer STRICTLY in JSON format with no markdown wrappers or code fences:
{
  "component": "<tool-or-package-name>",
  "kind": "<os-support|removed-tool|default-changed|version-upgrade|unknown>",
  "confidence": <number between 0 and 1>,
  "evidenceLines": ["<verbatim line from excerpt>", ...],
  "explanation": "<short explanation>"
}`;

  const userPrompt = `Failing Job: ${jobName}
Image Shift: ${manifest.from} -> ${manifest.to}

Log Excerpt:
${excerpt}

Manifest Changes:
${JSON.stringify(manifest.changes, null, 2)}`;

  let response;
  let lastError: unknown = modelProvider
    ? undefined
    : new Error(`${MODEL_KEY_ENV} is not set, so the model cannot be called`);
  const maxAttempts = 3;

  for (let attempt = 1; modelProvider && attempt <= maxAttempts; attempt++) {
    if (beforeModelCall && !beforeModelCall()) {
      if (attempt === 1) return unresolved("The model was not called: the budget was reached");
      break;
    }
    try {
      ledger?.append("llm.call", "started", { attempt });
      response = await modelProvider.generate({
        agent: {
          id: "diagnoser_llm_agent",
          name: "Diagnoser LLM Agent",
          instructions: systemPrompt,
          model: modelSpec
        },
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt }
        ],
        tools: [],
        modalities: ["text"]
      });
      lastError = undefined;
      ledger?.append("llm.call", "finished", {
        attempt,
        costUsd: response.usage?.costUsd,
        inputTokens: response.usage?.inputTokens,
        outputTokens: response.usage?.outputTokens
      });
      break;
    } catch (err: unknown) {
      lastError = err;
      if (attempt < maxAttempts) {
        const delay = Math.min(100 * Math.pow(2, attempt - 1), 1000);
        await new Promise((r) => setTimeout(r, delay));
      }
    }
  }

  if (lastError !== undefined || !response) {
    const rawMsg = lastError instanceof Error ? lastError.message : String(lastError);
    const errMsg = sanitizeTerminalOutput(apiKey ? rawMsg.replaceAll(apiKey, "[REDACTED]") : rawMsg);
    if (ledger) {
      ledger.append("llm.error", "failed", { error: errMsg });
    }
    // Never cache a failed call!
    return unresolved(`LLM execution error: ${errMsg}`, errMsg);
  }

  const content = typeof response.content === "string" ? response.content : JSON.stringify(response.content);

  let rawResult: LlmDiagnosis;
  try {
    const cleanedContent = content.replace(/^```json\s*/i, "").replace(/```\s*$/, "").trim();
    rawResult = JSON.parse(cleanedContent) as LlmDiagnosis;
  } catch {
    rawResult = {
      component: "unknown",
      kind: "unknown",
      confidence: 0,
      evidenceLines: [],
      explanation: `Failed to parse LLM response JSON: ${content}`,
      needsBisect: true
    };
  }

  // Anti-hallucination check: every evidenceLines entry must appear verbatim in excerpt
  const logLines = excerpt.split(/\r?\n/).map((l) => l.trim());
  const validEvidence: string[] = [];

  if (Array.isArray(rawResult.evidenceLines)) {
    for (const line of rawResult.evidenceLines) {
      const trimmedLine = line.trim();
      if (trimmedLine && logLines.some((logLine) => logLine.includes(trimmedLine))) {
        validEvidence.push(line);
      }
    }
  }

  let finalDiagnosis: LlmDiagnosis;
  if (validEvidence.length === 0) {
    finalDiagnosis = {
      component: "unknown",
      kind: "unknown",
      confidence: 0,
      evidenceLines: [],
      explanation: rawResult.explanation ? `${rawResult.explanation} (LLM evidence failed verbatim check)` : "LLM evidence failed verbatim check",
      needsBisect: true
    };
  } else {
    const numConf = Number(rawResult.confidence);
    const clampedConf = Number.isNaN(numConf) || !Number.isFinite(numConf) ? 0 : Math.min(1, Math.max(0, numConf));
    const validatedComp = validateComponent(rawResult.component, ledger);

    finalDiagnosis = {
      ...rawResult,
      component: validatedComp,
      confidence: clampedConf,
      evidenceLines: validEvidence,
      needsBisect: validatedComp === "unknown" || rawResult.kind === "unknown"
    };
  }

  if (store && finalDiagnosis.component !== "unknown" && !finalDiagnosis.error) {
    store.save(cacheKey, finalDiagnosis);
  }

  return finalDiagnosis;
}
