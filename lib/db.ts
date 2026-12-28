// Server-only Postgres store via Prisma. Settings, API keys, hands and built agents belong to one account (userId) each.
import { PrismaPg } from "@prisma/adapter-pg";
import { AGENT_LIMIT, type AgentInput, type AgentLayout, type AgentSummary, type SavedAgent } from "./built-agents";
import { normalize, type Config, type Effort, type Provider } from "./config";
import { PrismaClient, type Prisma } from "./generated/prisma/client";
import { decryptKey, encryptKey, openKey } from "./key-crypto";
import type { HandRecord } from "./poker";
import { report } from "./monitor";

// One client per process; dev hot reload would otherwise open a new pool on every edit.
const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };
export const prisma = (globalForPrisma.prisma ??= new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
}));

type KeyRow = { userId: string; id: string; key: string };

/** A saved key row in plaintext (see lib/key-crypto.ts); undefined when it can't be decrypted. */
const plainKey = (row: KeyRow | null | undefined) => (row ? decryptKey(row.key, row.userId, row.id) : undefined);

/**
 * Once per server process, before the first key is read: encrypt keys saved before encryption came in, and re-encrypt
 * keys saved with an older encryption key (see lib/key-crypto.ts) with the current one. Each row is only rewritten if
 * it still holds what was read, so a key saved meanwhile is left alone. Keys no known encryption key opens are counted
 * in the server log, since that means KEY_ENCRYPTION_KEY or BETTER_AUTH_SECRET changed.
 */
let legacyKeysEncrypted: Promise<void> | undefined;
function encryptLegacyKeys(): Promise<void> {
  legacyKeysEncrypted ??= (async () => {
    const rows = await prisma.apiKey.findMany();
    let unreadable = 0;
    for (const row of rows) {
      const { plain, stale } = openKey(row.key, row.userId, row.id);
      if (plain === undefined) {
        unreadable++;
      } else if (stale) {
        await prisma.apiKey.updateMany({
          where: { userId: row.userId, id: row.id, key: row.key },
          data: { key: encryptKey(plain, row.userId, row.id) },
        });
      }
    }
    if (unreadable) {
      console.error(
        `${unreadable} saved API key(s) can't be decrypted: KEY_ENCRYPTION_KEY or BETTER_AUTH_SECRET has changed. ` +
          "Put the old KEY_ENCRYPTION_KEY in KEY_ENCRYPTION_KEY_PREVIOUS (or restore the old BETTER_AUTH_SECRET) and restart, or have those players save their keys again.",
      );
    }
  })().catch((error) => {
    legacyKeysEncrypted = undefined; // try again on the next read
    void report("could not encrypt saved API keys", error);
  });
  return legacyKeysEncrypted;
}

export async function getConfig(userId: string): Promise<Config> {
  const row = await prisma.settings.findUnique({ where: { userId } });
  return normalize(row?.config);
}

export async function getKey(userId: string, id: string): Promise<string | undefined> {
  await encryptLegacyKeys();
  return plainKey(await prisma.apiKey.findUnique({ where: { userId_id: { userId, id } } }));
}

/** A key typed into the request (trimmed, at most 400 characters), or else this account's saved key for the provider. */
export async function typedOrSavedKey(userId: string, provider: string, typed: unknown): Promise<string | undefined> {
  const typedKey = typeof typed === "string" ? typed.trim().slice(0, 400) : "";
  return typedKey || (await getKey(userId, provider));
}

/** The seat's own key if it has one, else the provider key - both from this account only. */
export async function getAgentKey(userId: string, seat: number, provider: string): Promise<string | undefined> {
  await encryptLegacyKeys();
  const seatKeyId = `seat:${seat}`;
  const rows = await prisma.apiKey.findMany({ where: { userId, id: { in: [seatKeyId, provider] } } });
  const seatKey = plainKey(rows.find((row) => row.id === seatKeyId));
  const providerKey = plainKey(rows.find((row) => row.id === provider));
  return seatKey ?? providerKey;
}

/** Which keys this account has set, as masked hints - raw keys never leave the server. A key that can't be decrypted shows as unreadable. */
export async function keyHints(userId: string): Promise<Record<string, string>> {
  await encryptLegacyKeys();
  const rows = await prisma.apiKey.findMany({ where: { userId } });
  return Object.fromEntries(
    rows.map((row) => {
      const plain = plainKey(row);
      return [row.id, plain === undefined ? "unreadable, save it again" : `••••${plain.slice(-4)}`];
    }),
  );
}

/** Save this account's config (if given) and key edits atomically; a null key deletes it. */
export async function saveSettings(userId: string, config: Config | undefined, keys: [string, string | null][]) {
  const configWrites = [];
  if (config) {
    configWrites.push(prisma.settings.upsert({ where: { userId }, create: { userId, config }, update: { config } }));
  }
  const keyWrites = keys.map(([id, key]) => {
    if (key === null) {
      return prisma.apiKey.deleteMany({ where: { userId, id } });
    }
    const stored = encryptKey(key, userId, id);
    return prisma.apiKey.upsert({
      where: { userId_id: { userId, id } },
      create: { userId, id, key: stored },
      update: { key: stored },
    });
  });
  await prisma.$transaction([...configWrites, ...keyWrites]);
}

/** Store finished hands, each in one account's history; a repeat save of the same account + game + hand number is ignored. */
export async function saveHands(hands: { userId: string; gameId: string; hand: HandRecord }[]) {
  await prisma.hand.createMany({
    data: hands.map(({ userId, gameId, hand }) => ({ userId, gameId, number: hand.number, data: hand as unknown as Prisma.InputJsonObject })),
    skipDuplicates: true,
  });
}

export async function recentHands(userId: string, limit = 200) {
  const rows = await prisma.hand.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: limit });
  return rows.map((row) => ({ gameId: row.gameId, at: row.createdAt, hand: row.data as unknown as HandRecord }));
}

// ---- built agents ----

type AgentRow = Prisma.AgentGetPayload<object>;

/** Rows only ever hold agents that passed checkAgentInput, so their provider, effort and layout are known to be valid. */
function toSavedAgent(row: AgentRow): SavedAgent {
  return {
    id: row.id,
    name: row.name,
    prompt: row.prompt,
    provider: row.provider as Provider,
    model: row.model,
    effort: row.effort as Effort,
    layout: row.layout as unknown as AgentLayout,
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Prisma's error code for a failed query: P2002 = a unique field is taken, P2025 = the row to change doesn't exist. */
const prismaErrorCode = (error: unknown) => (error as { code?: unknown } | null)?.code;

const agentData = (input: AgentInput) => ({ ...input, layout: input.layout as unknown as Prisma.InputJsonObject });

export async function listAgents(userId: string): Promise<AgentSummary[]> {
  const rows = await prisma.agent.findMany({ where: { userId }, orderBy: { updatedAt: "desc" } });
  return rows.map((row) => {
    const { id, name, provider, model, effort, updatedAt } = toSavedAgent(row);
    return { id, name, provider, model, effort, updatedAt };
  });
}

export async function getAgent(userId: string, id: string): Promise<SavedAgent | null> {
  const row = await prisma.agent.findFirst({ where: { id, userId } });
  return row && toSavedAgent(row);
}

/** Those of `ids` that are this account's agents, in full (prompts included). */
export async function getAgentsByIds(userId: string, ids: string[]): Promise<SavedAgent[]> {
  const rows = await prisma.agent.findMany({ where: { userId, id: { in: ids } } });
  return rows.map(toSavedAgent);
}

export async function createAgent(userId: string, input: AgentInput): Promise<SavedAgent | "limit" | "duplicate name"> {
  // ponytail: two creates at the same moment can both pass this count; a serializable transaction closes that if it matters
  const count = await prisma.agent.count({ where: { userId } });
  if (count >= AGENT_LIMIT) {
    return "limit";
  }
  try {
    return toSavedAgent(await prisma.agent.create({ data: { userId, ...agentData(input) } }));
  } catch (error) {
    if (prismaErrorCode(error) === "P2002") {
      return "duplicate name";
    }
    throw error;
  }
}

export async function updateAgent(userId: string, id: string, input: AgentInput): Promise<SavedAgent | "not found" | "duplicate name"> {
  try {
    return toSavedAgent(await prisma.agent.update({ where: { id, userId }, data: agentData(input) }));
  } catch (error) {
    const code = prismaErrorCode(error);
    if (code === "P2025") {
      return "not found";
    }
    if (code === "P2002") {
      return "duplicate name";
    }
    throw error;
  }
}

/** True if this account had the agent and it is now gone. */
export async function deleteAgent(userId: string, id: string): Promise<boolean> {
  const { count } = await prisma.agent.deleteMany({ where: { id, userId } });
  return count > 0;
}
