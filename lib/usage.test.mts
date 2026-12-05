// Run: npm test
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { NO_SPEND, addSpend, describeSpend, estimateCost, formatCost, formatTokens, isSpend, sumSpend } from "./usage.ts";

describe("estimated cost", () => {
  test("list price per million tokens, input and output priced apart", () => {
    // claude-opus-5-5: $4 in, $20 out
    assert.equal(estimateCost("anthropic", "claude-opus-5-5", { inputTokens: 1_000_000, outputTokens: 0 }), 4);
    assert.equal(estimateCost("anthropic", "claude-opus-5-5", { inputTokens: 2000, outputTokens: 500 }), 0.018);
    // gpt-6-luna: $0.10 in, $0.50 out
    assert.equal(estimateCost("openai", "gpt-6-luna", { inputTokens: 1_000_000, outputTokens: 1_000_000 }), 0.6);
  });

  test("a dated model id uses its family's price, and the longest family wins", () => {
    assert.equal(estimateCost("anthropic", "claude-haiku-4-5-20251001", { inputTokens: 1_000_000, outputTokens: 0 }), 1);
    // "claude-opus-5-5" must not be priced as "claude-opus-5"
    assert.equal(estimateCost("anthropic", "claude-opus-5-5", { inputTokens: 1_000_000, outputTokens: 0 }), 4);
    assert.equal(estimateCost("anthropic", "claude-opus-5", { inputTokens: 1_000_000, outputTokens: 0 }), 5);
  });

  test("the provider's own figure wins; unknown models and OpenRouter without a figure have no price", () => {
    assert.equal(estimateCost("openrouter", "x-ai/grok-4.7", { inputTokens: 10, outputTokens: 10, reportedCost: 0.0123 }), 0.0123);
    assert.equal(estimateCost("openrouter", "x-ai/grok-4.7", { inputTokens: 10, outputTokens: 10 }), null);
    assert.equal(estimateCost("openai", "some-new-model", { inputTokens: 10, outputTokens: 10 }), null);
  });
});

describe("adding up spend", () => {
  test("calls add up, and calls without a price are counted apart", () => {
    let spend = addSpend(NO_SPEND, { inputTokens: 1000, outputTokens: 100, cost: 0.01 });
    spend = addSpend(spend, { inputTokens: 500, outputTokens: 50, cost: null });
    assert.deepEqual(spend, { calls: 2, inputTokens: 1500, outputTokens: 150, cost: 0.01, unpriced: 1 });
    assert.deepEqual(sumSpend([spend, spend]), { calls: 4, inputTokens: 3000, outputTokens: 300, cost: 0.02, unpriced: 2 });
  });

  test("a saved spend is checked before it is trusted", () => {
    assert.equal(isSpend({ calls: 1, inputTokens: 2, outputTokens: 3, cost: 0.1, unpriced: 0 }), true);
    assert.equal(isSpend({ calls: 1, inputTokens: 2, outputTokens: 3, cost: -1, unpriced: 0 }), false);
    assert.equal(isSpend({ calls: "1" }), false);
    assert.equal(isSpend(undefined), false);
  });
});

describe("showing spend", () => {
  test("tokens and dollars read at a glance", () => {
    assert.equal(formatTokens(950), "950");
    assert.equal(formatTokens(3140), "3.1k");
    assert.equal(formatTokens(48_200), "48k");
    assert.equal(formatTokens(2_500_000), "2.5M");
    assert.equal(formatCost(0), "$0");
    assert.equal(formatCost(0.00003), "<$0.0001");
    assert.equal(formatCost(0.0042), "~$0.0042");
    assert.equal(formatCost(1.234), "~$1.23");
  });

  test("a line for Table talk, saying when some calls have no price", () => {
    const priced = { calls: 2, inputTokens: 3140, outputTokens: 240, cost: 0.0042, unpriced: 0 };
    assert.equal(describeSpend(priced), "~$0.0042 · 3.1k tokens in, 240 out");
    assert.equal(describeSpend({ ...priced, unpriced: 1 }), "~$0.0042 · 3.1k tokens in, 240 out · 1 call unpriced");
    assert.equal(describeSpend({ ...priced, cost: 0, unpriced: 2 }), "cost unknown · 3.1k tokens in, 240 out · 2 calls unpriced");
  });
});
