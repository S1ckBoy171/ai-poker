// Run: npm test (Node's built-in test runner, no framework)
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { beforeEach, describe, test } from "node:test";
import { decryptKey, encryptKey, isEncrypted, keySetupProblem, openKey, resetKeyCache } from "./key-crypto.ts";

const KEY = "sk-ant-api03-example-key-1234";

describe("API keys at rest", () => {
  beforeEach(() => {
    process.env.KEY_ENCRYPTION_KEY = randomBytes(32).toString("base64");
    delete process.env.KEY_ENCRYPTION_KEY_PREVIOUS;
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

  test("keys saved with the key derived from BETTER_AUTH_SECRET still open once KEY_ENCRYPTION_KEY is set, marked for rewriting", () => {
    delete process.env.KEY_ENCRYPTION_KEY;
    process.env.BETTER_AUTH_SECRET = "test-secret";
    resetKeyCache();
    const old = encryptKey(KEY, "user-1", "anthropic");

    process.env.KEY_ENCRYPTION_KEY = randomBytes(32).toString("base64");
    resetKeyCache();
    assert.deepEqual(openKey(old, "user-1", "anthropic"), { plain: KEY, stale: true });
    const rewritten = encryptKey(KEY, "user-1", "anthropic");
    assert.deepEqual(openKey(rewritten, "user-1", "anthropic"), { plain: KEY, stale: false });
  });

  test("rotating: KEY_ENCRYPTION_KEY_PREVIOUS still opens keys saved with the old key", () => {
    const oldKey = process.env.KEY_ENCRYPTION_KEY;
    const stored = encryptKey(KEY, "user-1", "anthropic");
    process.env.KEY_ENCRYPTION_KEY = randomBytes(32).toString("base64");
    process.env.KEY_ENCRYPTION_KEY_PREVIOUS = oldKey;
    resetKeyCache();
    assert.deepEqual(openKey(stored, "user-1", "anthropic"), { plain: KEY, stale: true });

    delete process.env.KEY_ENCRYPTION_KEY_PREVIOUS;
    resetKeyCache();
    assert.deepEqual(openKey(stored, "user-1", "anthropic"), { plain: undefined, stale: false });
  });

  test("plaintext keys from before encryption are marked for rewriting", () => {
    assert.deepEqual(openKey(KEY, "user-1", "anthropic"), { plain: KEY, stale: true });
  });
});

describe("key setup check at server start", () => {
  const good = randomBytes(32).toString("base64");

  test("production needs KEY_ENCRYPTION_KEY; friends mode and development only warn", () => {
    assert.equal(keySetupProblem({ NODE_ENV: "production", BETTER_AUTH_SECRET: "s" })?.level, "error");
    assert.match(keySetupProblem({ NODE_ENV: "production" })?.message ?? "", /openssl rand -base64 32/);
    assert.equal(keySetupProblem({ NODE_ENV: "production", FRIENDS_ONLY: "1" })?.level, "warning");
    assert.equal(keySetupProblem({ NODE_ENV: "development" })?.level, "warning");
    assert.equal(keySetupProblem({ NODE_ENV: "production", KEY_ENCRYPTION_KEY: good }), null);
  });

  test("a malformed key is an error anywhere", () => {
    const short = randomBytes(16).toString("base64");
    assert.equal(keySetupProblem({ NODE_ENV: "development", KEY_ENCRYPTION_KEY: short })?.level, "error");
    assert.equal(keySetupProblem({ NODE_ENV: "production", KEY_ENCRYPTION_KEY: good, KEY_ENCRYPTION_KEY_PREVIOUS: short })?.level, "error");
  });
});
