import { botTable, standUp } from "@/lib/match-store";
import { ownPageOnly } from "@/lib/guard";
import { rateLimit } from "@/lib/rate-limit";

/** Your Bots table: the match in progress (with any changed settings applied), or a new one. */
export async function GET(req: Request) {
  const userId = await ownPageOnly(req);
  if (userId instanceof Response) {
    return userId;
  }
  return Response.json(await botTable(userId));
}

/** A new game at your Bots table, from your current settings. */
export async function POST(req: Request) {
  const userId = await ownPageOnly(req);
  if (userId instanceof Response) {
    return userId;
  }
  const limited = await rateLimit(userId, "newMatch");
  if (limited) {
    return limited;
  }
  return Response.json(await botTable(userId, true));
}

/** Stand up: the Bots match ends and is forgotten. */
export async function DELETE(req: Request) {
  const userId = await ownPageOnly(req);
  if (userId instanceof Response) {
    return userId;
  }
  await standUp(userId);
  return Response.json({ ok: true });
}
