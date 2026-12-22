// List prices of the models Brownout itself calls. Calculated from tokens, not billed.
import { MODEL_NAME } from "./model.js";

/** Where the list price was read, and when. */
export const PRICE_SOURCE = "https://platform.claude.com/docs/en/models/haiku-5-5/overview (read 2026-12-22)";

interface Price {
  /** A prompt of up to this many tokens is priced by `low`; a longer one by `high`. */
  stepTokens: number;
  low: { inputPerMillionUsd: number; outputPerMillionUsd: number };
  high: { inputPerMillionUsd: number; outputPerMillionUsd: number };
}

export const MODEL_PRICES: Record<string, Price> = {
  [MODEL_NAME]: {
    stepTokens: 100_000,
    low: { inputPerMillionUsd: 0.1, outputPerMillionUsd: 0.5 },
    high: { inputPerMillionUsd: 0.5, outputPerMillionUsd: 2.5 }
  }
};

export interface PricedUsage {
  costUsd?: number;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadInputTokens?: number;
  cacheWriteInputTokens?: number;
}

export interface ListPrice {
  listPriceUsd: number;
  priceSource: string;
}

const isCount = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0;
const above0 = (value: unknown) => typeof value === "number" && value > 0;

/** `anthropic:claude-haiku-5-5` and `claude-haiku-5-5` are the same model. */
const modelName = (model: string) => model.slice(Math.max(model.lastIndexOf(":"), model.lastIndexOf("/")) + 1);

/**
 * The list price of one call, or nothing: when the provider reported a cost, when the model has no price,
 * when a token count is missing or not a whole number of 0 or more, or when cache tokens were used, which
 * this formula does not price.
 */
export function listPriceOf(model: string, usage: PricedUsage | undefined): ListPrice | undefined {
  if (!usage || above0(usage.costUsd)) return undefined;
  if (above0(usage.cacheReadInputTokens) || above0(usage.cacheWriteInputTokens)) return undefined;
  const { inputTokens, outputTokens } = usage;
  if (!isCount(inputTokens) || !isCount(outputTokens)) return undefined;
  const price = Object.hasOwn(MODEL_PRICES, modelName(model)) ? MODEL_PRICES[modelName(model)] : undefined;
  if (!price) return undefined;
  const rate = inputTokens > price.stepTokens ? price.high : price.low;
  const usd = (inputTokens * rate.inputPerMillionUsd + outputTokens * rate.outputPerMillionUsd) / 1e6;
  // Without the noise of binary fractions.
  return { listPriceUsd: Math.round(usd * 1e10) / 1e10, priceSource: PRICE_SOURCE };
}
