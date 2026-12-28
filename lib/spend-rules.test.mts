import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { capCost, capMessage, DEFAULT_DAILY_CAP_USD, parseDailyCap, untilReset, utcDay } from "./spend-rules.ts";
import { estimateCost } from "./usage.ts";

describe("daily spend cap", () => {
  test("the cap comes from the environment: a dollar amount, off, or the default", () => {
    assert.equal(parseDailyCap(undefined), DEFAULT_DAILY_CAP_USD);
    assert.equal(parseDailyCap(""), DEFAULT_DAILY_CAP_USD);
    assert.equal(parseDailyCap("2.5"), 2.5);
    assert.equal(parseDailyCap(" 20 "), 20);
    assert.equal(parseDailyCap("off"), Infinity);
    assert.equal(parseDailyCap("OFF"), Infinity);
    assert.equal(parseDailyCap("0"), Infinity);
    assert.equal(parseDailyCap("-3"), DEFAULT_DAILY_CAP_USD);
    assert.equal(parseDailyCap("lots"), DEFAULT_DAILY_CAP_USD);
  });

  test("a priced call counts at its estimate; an unpriced one at the dearest list price", () => {
    const usage = { inputTokens: 1_000_000, outputTokens: 100_000 };
    assert.equal(capCost("anthropic", "claude-haiku-4-5", usage), estimateCost("anthropic", "claude-haiku-4-5", usage));
    assert.equal(capCost("openrouter", "some/model", { ...usage, reportedCost: 0.01 }), 0.01);
    // no price known: $10 in and $50 out per million, the top of the table
    assert.equal(capCost("openrouter", "some/model", usage), 10 + 5);
    assert.equal(capCost("anthropic", "claude-unknown-9", usage), 10 + 5);
  });

  test("days are UTC, and the message says when the cap resets", () => {
    const now = new Date("2026-12-28T21:30:00Z");
    assert.equal(utcDay(now).toISOString(), "2026-12-28T00:00:00.000Z");
    assert.equal(untilReset(now), "2 h 30 min");
    assert.equal(untilReset(new Date("2026-12-28T23:59:30Z")), "1 min");
    assert.equal(capMessage(5, now), "Daily AI spend cap of $5.00 reached for this account. It resets in 2 h 30 min (midnight UTC).");
  });
});
