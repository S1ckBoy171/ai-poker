import { connection } from "next/server";
import { ownPageOnly } from "@/lib/guard";
import { listTournaments, matchErrorResponse, startTournament } from "@/lib/match-store";

/** Your recent tournaments, newest first, with their standings. */
export async function GET(req: Request) {
  await connection(); // always read the DB at request time
  const userId = await ownPageOnly(req);
  if (userId instanceof Response) {
    return userId;
  }
  return Response.json({ tournaments: await listTournaments(userId) });
}

/**
 * Start an agent vs agent tournament. Body: { seats: ({ kind: "agent", agentId } | { kind: "model", provider, model,
 * effort, name? })[], stack, bb, blindsUpEvery, handCap, turnSeconds, reveal }, or { rematch: <tournament id> }.
 */
export async function POST(req: Request) {
  const userId = await ownPageOnly(req);
  if (userId instanceof Response) {
    return userId;
  }
  try {
    return Response.json(await startTournament(userId, await req.json().catch(() => null)), { status: 201 });
  } catch (error) {
    return matchErrorResponse(error);
  }
}
