import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ModelProvider } from "@future-agi/omega-core";
import { describe, expect, it } from "vitest";
import { listPriceOf, PRICE_SOURCE } from "../src/config/modelPrices.js";
import { MODEL_SPEC } from "../src/config/model.js";
import { renderTask } from "../src/migrator/taskTemplate.js";
import { nightCost, UNKNOWN_COST_USD } from "../src/night/cost.js";
import { buildDocument } from "../src/report/document.js";
import { collectFacts } from "../src/report/facts.js";
import { Ledger } from "../src/store/ledger.js";
import { askModel } from "../src/util/modelCall.js";

const MODEL = "claude-haiku-5-5";

describe("list price of a model call", () => {
  it("prices 4,829 input and 1,350 output tokens at $0.0011579", () => {
    expect(listPriceOf(MODEL, { inputTokens: 4829, outputTokens: 1350 })).toEqual({
      listPriceUsd: 0.0011579,
      priceSource: PRICE_SOURCE
    });
    expect(PRICE_SOURCE).toContain("https://platform.claude.com/docs/en/models/haiku-5-5/overview");
    expect(PRICE_SOURCE).toContain("2026-12-22");
  });

  it("knows the model by its spec too", () => {
    expect(listPriceOf(MODEL_SPEC, { inputTokens: 50_000, outputTokens: 0 })?.listPriceUsd).toBe(0.005);
  });

  it("uses the two price steps at exactly 100,000 and at 100,001 input tokens", () => {
    expect(listPriceOf(MODEL, { inputTokens: 100_000, outputTokens: 1_000_000 })?.listPriceUsd).toBeCloseTo(0.51, 9);
    expect(listPriceOf(MODEL, { inputTokens: 100_001, outputTokens: 1_000_000 })?.listPriceUsd).toBeCloseTo(2.5500005, 9);
  });

  it("lets a reported cost win", () => {
    expect(listPriceOf(MODEL, { costUsd: 0.01, inputTokens: 10, outputTokens: 10 })).toBeUndefined();
    expect(listPriceOf(MODEL, { costUsd: 0, inputTokens: 50_000, outputTokens: 0 })?.listPriceUsd).toBe(0.005);
  });

  it("gives no price for an unknown model, or missing, negative or fractional tokens", () => {
    expect(listPriceOf("claude-other", { inputTokens: 1, outputTokens: 1 })).toBeUndefined();
    expect(listPriceOf("constructor", { inputTokens: 1, outputTokens: 1 })).toBeUndefined();
    expect(listPriceOf(MODEL, undefined)).toBeUndefined();
    expect(listPriceOf(MODEL, { outputTokens: 1 })).toBeUndefined();
    expect(listPriceOf(MODEL, { inputTokens: 1 })).toBeUndefined();
    expect(listPriceOf(MODEL, { inputTokens: -1, outputTokens: 1 })).toBeUndefined();
    expect(listPriceOf(MODEL, { inputTokens: 1, outputTokens: -1 })).toBeUndefined();
    expect(listPriceOf(MODEL, { inputTokens: 1.5, outputTokens: 1 })).toBeUndefined();
    expect(listPriceOf(MODEL, { inputTokens: Number.NaN, outputTokens: 1 })).toBeUndefined();
  });

  it("gives no price when cache tokens were read or written", () => {
    expect(listPriceOf(MODEL, { inputTokens: 10, outputTokens: 10, cacheReadInputTokens: 1 })).toBeUndefined();
    expect(listPriceOf(MODEL, { inputTokens: 10, outputTokens: 10, cacheWriteInputTokens: 1 })).toBeUndefined();
    expect(listPriceOf(MODEL, { inputTokens: 10, outputTokens: 10, cacheReadInputTokens: 0, cacheWriteInputTokens: 0 })).toBeDefined();
  });
});

describe("askModel records the price", () => {
  const ask = async (usage: object | undefined, modelSpec = MODEL_SPEC) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "brownout-modelprice-"));
    const ledger = new Ledger({ runId: "m", runsDir: root });
    const provider = { generate: async () => ({ content: "ok", usage }) } as unknown as ModelProvider;
    await askModel({ provider, modelSpec, agentId: "a", agentName: "a", system: "s", user: "u", attempt: 1, ledger });
    return ledger.read().find((r) => r.step === "llm.call" && r.event === "finished")!.data as Record<string, unknown>;
  };

  it("records a calculated price when no cost is reported", async () => {
    const data = await ask({ inputTokens: 4829, outputTokens: 1350 });
    expect(data).toMatchObject({ listPriceUsd: 0.0011579, priceSource: PRICE_SOURCE, inputTokens: 4829, outputTokens: 1350 });
  });

  it("records a reported cost as before, without a price", async () => {
    const data = await ask({ costUsd: 0.002, inputTokens: 4829, outputTokens: 1350 });
    expect(data.costUsd).toBe(0.002);
    expect(data.listPriceUsd).toBeUndefined();
    expect(data.priceSource).toBeUndefined();
  });

  it("records neither without tokens, with an unknown model or with cache tokens", async () => {
    for (const data of [
      await ask(undefined),
      await ask({ inputTokens: 5 }),
      await ask({ inputTokens: 5, outputTokens: 5 }, "anthropic:claude-other"),
      await ask({ inputTokens: 5, outputTokens: 5, cacheReadInputTokens: 2 })
    ]) {
      expect(data.listPriceUsd).toBeUndefined();
      expect(data.priceSource).toBeUndefined();
    }
  });
});

describe("a calculated price in the night's cost", () => {
  const record = (step: string, event: string, data: object) => ({ ts: "2026-12-22T00:00:00.000Z", runId: "m", step, event, data });
  const call = (extra: object) => [
    record("llm.call", "started", { attempt: 1 }),
    record("llm.call", "finished", { attempt: 1, inputTokens: 4829, outputTokens: 1350, ...extra })
  ];

  it("keeps the numbers of recordedUsd, unknownRuns and countedUsd the same with and without it", () => {
    const without = nightCost(call({}));
    const withPrice = nightCost(call({ listPriceUsd: 0.0011579, priceSource: PRICE_SOURCE }));
    expect(without).toEqual({ recordedUsd: 0, unknownRuns: 1, countedUsd: UNKNOWN_COST_USD });
    const { calculatedUsd, ...rest } = withPrice;
    expect(rest).toEqual(without);
    expect(calculatedUsd).toBe(0.0011579);
  });

  it("does not count a price beside a reported cost", () => {
    const cost = nightCost(call({ costUsd: 0.01, listPriceUsd: 0.5 }));
    expect(cost).toEqual({ recordedUsd: 0.01, unknownRuns: 0, countedUsd: 0.01 });
  });

  it("names it as calculated in the report, apart from the recorded cost", () => {
    const records = [
      record("night", "night.started", { maxUsd: 1 }),
      ...call({ listPriceUsd: 0.0011579, priceSource: PRICE_SOURCE }),
      record("night", "night.finished", {})
    ];
    const facts = collectFacts("n1", { records, invalidLines: [] } as never, os.tmpdir());
    const lines = buildDocument(facts).map((b) => JSON.stringify(b));
    expect(lines.some((l) => l.includes("Recorded cost: $0.0000"))).toBe(true);
    expect(lines.some((l) => l.includes("Calculated from tokens at list price: $0.0012"))).toBe(true);
    const plain = collectFacts("n1", { records: records.map((r) => ({ ...r, data: { ...r.data, listPriceUsd: undefined } })), invalidLines: [] } as never, os.tmpdir());
    expect(JSON.stringify(buildDocument(plain))).not.toContain("list price");
  });
});

describe("task text", () => {
  it("tells the agent once to run one command at a time", () => {
    const text = renderTask({ component: "x" } as never);
    const sentence = "Run one command at a time: a command with `&&`, `||`, `;` or `|` is refused and ends the run.";
    expect(text.split(sentence)).toHaveLength(2);
    expect(text.indexOf(sentence)).toBeLessThan(text.indexOf("Copy commands like"));
  });
});
