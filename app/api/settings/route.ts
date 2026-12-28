import { connection } from "next/server";
import { KEY_ID, normalize, type Config } from "@/lib/config";
import { getConfig, keyHints, saveSettings } from "@/lib/db";
import { ownPageOnly } from "@/lib/guard";
import { spendToday } from "@/lib/spend-cap";
import type { SpendToday } from "@/lib/spend-rules";
import { rateLimit } from "@/lib/rate-limit";

const MAX_KEY_LENGTH = 400;

// keys: id -> masked hint; spend: AI spend on this account today (UTC) and the daily cap
export type SettingsResponse = { config: Config; keys: Record<string, string>; spend: SpendToday };

async function settingsFor(userId: string): Promise<SettingsResponse> {
  return { config: await getConfig(userId), keys: await keyHints(userId), spend: await spendToday(userId) };
}

export async function GET(req: Request) {
  await connection(); // always read the DB at request time
  const userId = await ownPageOnly(req);
  if (userId instanceof Response) {
    return userId;
  }
  return Response.json(await settingsFor(userId));
}

/** Body: { config?, keys?: { [id]: "new key" | null to delete } } - omitted keys stay unchanged. */
export async function PUT(req: Request) {
  const userId = await ownPageOnly(req);
  if (userId instanceof Response) {
    return userId;
  }
  const limited = await rateLimit(userId, "settings");
  if (limited) {
    return limited;
  }
  const body: unknown = await req.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return Response.json({ error: "bad request" }, { status: 400 });
  }

  const { config, keys } = body as { config?: unknown; keys?: unknown };
  const keyEdits = Object.entries((keys ?? {}) as Record<string, unknown>);
  const isValidEdit = ([id, key]: [string, unknown]) => {
    const validKey = key === null || (typeof key === "string" && key.length <= MAX_KEY_LENGTH);
    return KEY_ID.test(id) && validKey;
  };
  const badEdit = keyEdits.find((edit) => !isValidEdit(edit));
  if (badEdit) {
    return Response.json({ error: `bad key ${badEdit[0]}` }, { status: 400 });
  }

  // A blank key deletes it, like null.
  const cleanedEdits = keyEdits.map(([id, key]): [string, string | null] => {
    const trimmed = typeof key === "string" ? key.trim() : "";
    return [id, trimmed || null];
  });
  await saveSettings(userId, config ? normalize(config) : undefined, cleanedEdits);
  return Response.json(await settingsFor(userId));
}
