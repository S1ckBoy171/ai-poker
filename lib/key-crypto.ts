// Server-only: API keys are encrypted at rest with AES-256-GCM. A stored key reads "v1.<iv>.<tag>.<ciphertext>"
// (base64url), and the account and key id it belongs to are bound in as associated data, so a row copied onto another
// account or key id doesn't decrypt. The encryption key comes from KEY_ENCRYPTION_KEY (32 bytes, base64); without it,
// one is derived from BETTER_AUTH_SECRET, so changing that secret then makes saved keys unreadable.
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

const VERSION = "v1";
const IV_BYTES = 12;

let cached: Buffer | undefined;

function encryptionKey(): Buffer {
  if (cached) {
    return cached;
  }
  const configured = process.env.KEY_ENCRYPTION_KEY;
  if (configured) {
    const key = Buffer.from(configured, "base64");
    if (key.length !== 32) {
      throw new Error("KEY_ENCRYPTION_KEY must be 32 bytes, base64 encoded (openssl rand -base64 32).");
    }
    cached = key;
    return key;
  }
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret) {
    throw new Error("Set KEY_ENCRYPTION_KEY (or BETTER_AUTH_SECRET) to store API keys.");
  }
  cached = Buffer.from(hkdfSync("sha256", secret, "agent-holdem", "api-key-encryption", 32));
  return cached;
}

/** What the ciphertext is tied to: the account and the key's id ("anthropic", "seat:3"...). */
const boundTo = (userId: string, id: string) => Buffer.from(`${userId}\n${id}`);

/** True for a value written by encryptKey (anything else is a key saved before encryption, in plaintext). */
export const isEncrypted = (stored: string) => stored.startsWith(`${VERSION}.`);

export function encryptKey(plain: string, userId: string, id: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  cipher.setAAD(boundTo(userId, id));
  const ciphertext = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return [VERSION, iv, cipher.getAuthTag(), ciphertext].map((part) => (typeof part === "string" ? part : part.toString("base64url"))).join(".");
}

/** The saved key in plaintext; a key saved before encryption is returned as it is. Undefined if it can't be decrypted. */
export function decryptKey(stored: string, userId: string, id: string): string | undefined {
  if (!isEncrypted(stored)) {
    return stored;
  }
  const parts = stored.split(".");
  if (parts.length !== 4) {
    return undefined; // not something encryptKey wrote
  }
  const [, iv, tag, ciphertext] = parts.map((part) => Buffer.from(part, "base64url"));
  try {
    const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), iv);
    decipher.setAAD(boundTo(userId, id));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch {
    return undefined; // the encryption key changed, or the row was tampered with
  }
}

/** For tests: forget the encryption key read from the environment. */
export function resetKeyCache() {
  cached = undefined;
}
