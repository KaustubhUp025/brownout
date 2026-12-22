// How Brownout calls a model itself: a bare provider, no tools, and an `llm.call` record around each request.
import { createProviderFromModel, ModelProvider } from "@future-agi/omega-core";
import { listPriceOf } from "../config/modelPrices.js";
import type { Ledger } from "../store/ledger.js";

export function createBareProvider(modelSpec: string, apiKey: string): ModelProvider {
  // What is asked about is untrusted text: no server tools and no gateway. The empty env stops
  // Omega from reading ANTHROPIC_* variables, such as a base URL that would get the key.
  return createProviderFromModel(modelSpec, { apiKey, env: {}, providerDefaults: false, oneKey: false });
}

export interface ModelQuestion {
  provider: ModelProvider;
  modelSpec: string;
  agentId: string;
  agentName: string;
  system: string;
  user: string;
  attempt: number;
  ledger?: Ledger;
}

export async function askModel({ provider, modelSpec, agentId, agentName, system, user, attempt, ledger }: ModelQuestion) {
  ledger?.append("llm.call", "started", { attempt });
  const response = await provider.generate({
    agent: { id: agentId, name: agentName, instructions: system, model: modelSpec },
    messages: [
      { role: "system", content: system },
      { role: "user", content: user }
    ],
    tools: [],
    modalities: ["text"]
  });
  // Only a call with no reported cost gets a calculated one; the ledger keeps the two apart.
  const calculated = listPriceOf(modelSpec, response.usage);
  ledger?.append("llm.call", "finished", {
    attempt,
    costUsd: response.usage?.costUsd,
    inputTokens: response.usage?.inputTokens,
    outputTokens: response.usage?.outputTokens,
    listPriceUsd: calculated?.listPriceUsd,
    priceSource: calculated?.priceSource
  });
  return response;
}
