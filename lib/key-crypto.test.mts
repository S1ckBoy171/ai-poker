// Run: npm test (Node's built-in test runner, no framework)
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { beforeEach, describe, test } from "node:test";
import { decryptKey, encryptKey, isEncrypted, resetKeyCache } from "./key-crypto.ts";

const KEY = "sk-ant-api03-example-key-1234";

describe("API keys at rest", () => {
  beforeEach(() => {
    process.env.KEY_ENCRYPTION_KEY = randomBytes(32).toString("base64");
    resetKeyCache();
  });

  test("a saved key round-trips, and the stored text doesn't contain it", () => {
    const stored = encryptKey(KEY, "user-1", "anthropic");
    assert(isEncrypted(stored));
    assert(!stored.includes(KEY));
    assert(!stored.includes("1234"));
    assert.equal(decryptKey(stored, "user-1", "anthropic"), KEY);
  });

  test("the same key encrypts differently each time", () => {
    assert.notEqual(encryptKey(KEY, "user-1", "anthropic"), encryptKey(KEY, "user-1", "anthropic"));
  });

  test("a row moved to another account or key id doesn't decrypt", () => {
    const stored = encryptKey(KEY, "user-1", "anthropic");
    assert.equal(decryptKey(stored, "user-2", "anthropic"), undefined);
    assert.equal(decryptKey(stored, "user-1", "seat:0"), undefined);
  });

  test("a tampered row or a different encryption key doesn't decrypt", () => {
    const stored = encryptKey(KEY, "user-1", "anthropic");
    const parts = stored.split(".");
    parts[3] = Buffer.from("tampered").toString("base64url");
    assert.equal(decryptKey(parts.join("."), "user-1", "anthropic"), undefined);

    process.env.KEY_ENCRYPTION_KEY = randomBytes(32).toString("base64");
    resetKeyCache();
    assert.equal(decryptKey(stored, "user-1", "anthropic"), undefined);
  });

  test("a key saved before encryption reads back as it is", () => {
    assert(!isEncrypted(KEY));
    assert.equal(decryptKey(KEY, "user-1", "anthropic"), KEY);
  });

  test("without KEY_ENCRYPTION_KEY the key is derived from BETTER_AUTH_SECRET", () => {
    delete process.env.KEY_ENCRYPTION_KEY;
    process.env.BETTER_AUTH_SECRET = "test-secret";
    resetKeyCache();
    const stored = encryptKey(KEY, "user-1", "anthropic");
    assert.equal(decryptKey(stored, "user-1", "anthropic"), KEY);
  });

  test("a KEY_ENCRYPTION_KEY of the wrong length is refused", () => {
    process.env.KEY_ENCRYPTION_KEY = randomBytes(16).toString("base64");
    resetKeyCache();
    assert.throws(() => encryptKey(KEY, "user-1", "anthropic"), /32 bytes/);
  });
});
