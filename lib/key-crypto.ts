// Server-only: API keys are encrypted at rest with AES-256-GCM. A stored key reads "v1.<iv>.<tag>.<ciphertext>"
// (base64url), and the account and key id it belongs to are bound in as associated data, so a row copied onto another
// account or key id doesn't decrypt.
//
// The encryption key comes from KEY_ENCRYPTION_KEY (32 bytes, base64), which a production server must have (see
// keySetupProblem). Without it, in development, one is derived from BETTER_AUTH_SECRET, which means changing that
// secret makes saved keys unreadable. Keys still readable with an older encryption key are re-encrypted with the
// current one (lib/db.ts): one derived from BETTER_AUTH_SECRET once KEY_ENCRYPTION_KEY is set, and
// KEY_ENCRYPTION_KEY_PREVIOUS while rotating to a new KEY_ENCRYPTION_KEY.
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

const VERSION = "v1";
const IV_BYTES = 12;
export const MAKE_KEY = "openssl rand -base64 32";

type Env = Record<string, string | undefined>;

/** A configured 32-byte key, or undefined when the variable is unset; throws when it is set but malformed. */
function configuredKey(name: string, env: Env): Buffer | undefined {
  const value = env[name]?.trim();
  if (!value) {
    return undefined;
  }
  const key = Buffer.from(value, "base64");
  if (key.length !== 32) {
    throw new Error(`${name} must be 32 bytes, base64 encoded (${MAKE_KEY}).`);
  }
  return key;
}

const derivedKey = (secret: string) => Buffer.from(hkdfSync("sha256", secret, "agent-holdem", "api-key-encryption", 32));

/**
 * What's wrong with the key setup, if anything. "error" stops a production server from starting (instrumentation.ts);
 * "warning" is logged. Friends mode (`npm run friends`) has no key routes, so it only gets the warning.
 */
export function keySetupProblem(env: Env = process.env): { level: "error" | "warning"; message: string } | null {
  try {
    configuredKey("KEY_ENCRYPTION_KEY", env);
    configuredKey("KEY_ENCRYPTION_KEY_PREVIOUS", env);
  } catch (error) {
    return { level: "error", message: (error as Error).message };
  }
  if (env.KEY_ENCRYPTION_KEY?.trim()) {
    return null;
  }
  const consequence = "saved API keys are encrypted with a key derived from BETTER_AUTH_SECRET, so changing that secret would make every saved key unreadable";
  if (env.NODE_ENV === "production" && !env.FRIENDS_ONLY) {
    return {
      level: "error",
      message: `KEY_ENCRYPTION_KEY is not set. Without it ${consequence}. Make one with \`${MAKE_KEY}\` and add it to the server's environment; keys saved so far are moved over to it automatically.`,
    };
  }
  return { level: "warning", message: `KEY_ENCRYPTION_KEY is not set: ${consequence}. Fine for local development; set it (\`${MAKE_KEY}\`) before going online.` };
}

type Keys = { current: Buffer; older: Buffer[] };
let cached: Keys | undefined;

/** The key new rows are encrypted with, and older ones that rows may still be encrypted with. */
function keys(): Keys {
  if (cached) {
    return cached;
  }
  const env = process.env;
  const configured = configuredKey("KEY_ENCRYPTION_KEY", env);
  const previous = configuredKey("KEY_ENCRYPTION_KEY_PREVIOUS", env);
  const secret = env.BETTER_AUTH_SECRET;
  if (!configured && !secret) {
    throw new Error("Set KEY_ENCRYPTION_KEY (or BETTER_AUTH_SECRET) to store API keys.");
  }
  const derived = secret ? derivedKey(secret) : undefined;
  const current = configured ?? derived!;
  const older = [previous, derived].filter((key): key is Buffer => !!key && !key.equals(current));
  cached = { current, older };
  return cached;
}

/** What the ciphertext is tied to: the account and the key's id ("anthropic", "seat:3"...). */
const boundTo = (userId: string, id: string) => Buffer.from(`${userId}\n${id}`);

/** True for a value written by encryptKey (anything else is a key saved before encryption, in plaintext). */
export const isEncrypted = (stored: string) => stored.startsWith(`${VERSION}.`);

export function encryptKey(plain: string, userId: string, id: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", keys().current, iv);
  cipher.setAAD(boundTo(userId, id));
  const ciphertext = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return [VERSION, iv, cipher.getAuthTag(), ciphertext].map((part) => (typeof part === "string" ? part : part.toString("base64url"))).join(".");
}

function decryptWith(key: Buffer, parts: Buffer[], userId: string, id: string): string | undefined {
  const [iv, tag, ciphertext] = parts;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(boundTo(userId, id));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch {
    return undefined;
  }
}

/**
 * A stored key opened: `plain` is undefined when no known encryption key opens it (the key changed, or the row was
 * tampered with). `stale` is true when the row should be rewritten with the current key: it was saved before
 * encryption, or with an older encryption key.
 */
export function openKey(stored: string, userId: string, id: string): { plain: string | undefined; stale: boolean } {
  if (!isEncrypted(stored)) {
    return { plain: stored, stale: true };
  }
  const parts = stored.split(".");
  if (parts.length !== 4) {
    return { plain: undefined, stale: false }; // not something encryptKey wrote
  }
  const buffers = parts.slice(1).map((part) => Buffer.from(part, "base64url"));
  const { current, older } = keys();
  const plain = decryptWith(current, buffers, userId, id);
  if (plain !== undefined) {
    return { plain, stale: false };
  }
  for (const key of older) {
    const old = decryptWith(key, buffers, userId, id);
    if (old !== undefined) {
      return { plain: old, stale: true };
    }
  }
  return { plain: undefined, stale: false };
}

/** The saved key in plaintext; a key saved before encryption is returned as it is. Undefined if it can't be decrypted. */
export function decryptKey(stored: string, userId: string, id: string): string | undefined {
  return openKey(stored, userId, id).plain;
}

/** For tests: forget the encryption keys read from the environment. */
export function resetKeyCache() {
  cached = undefined;
}
