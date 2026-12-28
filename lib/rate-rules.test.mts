import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { describeWindow, limitMessage, RATE_RULES } from "./rate-rules.ts";

describe("rate limit rules", () => {
  test("every rule allows at least one request in a window of at least a minute", () => {
    for (const [name, rule] of Object.entries(RATE_RULES)) {
      assert.ok(rule.max >= 1 && rule.windowSeconds >= 60, name);
    }
  });

  test("windows and messages read naturally", () => {
    assert.equal(describeWindow(60), "minute");
    assert.equal(describeWindow(600), "10 minutes");
    assert.equal(describeWindow(3600), "hour");
    assert.equal(describeWindow(7200), "2 hours");
    assert.equal(limitMessage(RATE_RULES.tableChat, 42), "Too many chat messages and reactions: the limit is 20 per minute. Try again in 42 s.");
    assert.equal(limitMessage(RATE_RULES.newMatch, 125), "Too many new matches: the limit is 30 per hour. Try again in 3 min.");
  });
});
