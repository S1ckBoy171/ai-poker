import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { AlertThrottle, alertText, errorFields, logLine, safeFields } from "./monitor-rules.ts";

describe("error monitoring", () => {
  test("a log line is one JSON object with the time, level, event and fields", () => {
    const line = logLine("error", "request failed", { path: "/api/match", status: 500 }, new Date("2026-12-28T10:00:00Z"));
    assert.ok(!line.includes("\n"));
    assert.deepEqual(JSON.parse(line), { time: "2026-12-28T10:00:00.000Z", level: "error", event: "request failed", path: "/api/match", status: 500 });
  });

  test("secret-looking fields never reach a line, and long values are cut", () => {
    const fields = safeFields({ apiKey: "sk-ant-123", key: "x", password: "p", cookie: "c", authorization: "Bearer", model: "m".repeat(900), note: undefined });
    assert.deepEqual(Object.keys(fields), ["model"]);
    assert.equal((fields.model as string).length, 500);
  });

  test("errors become fields: message, name, provider status, Next digest and the top of the stack", () => {
    const error = Object.assign(new Error("rate limited"), { status: 429, digest: "abc123" });
    const fields = errorFields(error);
    assert.equal(fields.error, "rate limited");
    assert.equal(fields.errorName, "Error");
    assert.equal(fields.status, 429);
    assert.equal(fields.digest, "abc123");
    assert.ok(String(fields.stack).split("\n").length <= 12);
    assert.deepEqual(errorFields("plain text"), { error: "plain text" });
  });

  test("the alert says what failed and where, and how many were held back", () => {
    assert.equal(
      alertText("request failed", { error: "db down", path: "/api/settings", digest: "d1" }, 0),
      "🚨 Agent Hold'em: request failed db down (at /api/settings, digest d1)",
    );
    assert.equal(alertText("uncaught exception", { error: "boom" }, 4), "🚨 Agent Hold'em: uncaught exception boom +4 more like it since the last alert");
  });

  test("alerts are throttled per kind of event, and the held-back ones are counted into the next", () => {
    const throttle = new AlertThrottle(60_000);
    assert.deepEqual(throttle.take("a", 0), { send: true, suppressed: 0 });
    assert.deepEqual(throttle.take("a", 1000), { send: false, suppressed: 0 });
    assert.deepEqual(throttle.take("a", 2000), { send: false, suppressed: 0 });
    assert.deepEqual(throttle.take("b", 2000), { send: true, suppressed: 0 }, "another kind isn't held back");
    assert.deepEqual(throttle.take("a", 61_000), { send: true, suppressed: 2 });
    assert.deepEqual(throttle.take("a", 200_000), { send: true, suppressed: 0 });
  });
});
