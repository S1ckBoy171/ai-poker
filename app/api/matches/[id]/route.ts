import { commandMatch, matchErrorResponse, parseCommand, readMatch } from "@/lib/match-store";
import { ownPageOnly } from "@/lib/guard";
import { rateLimit } from "@/lib/rate-limit";

/** The match as you may see it: never the deck, and others' hole cards only with reveal on or at showdown. */
export async function GET(req: Request, ctx: RouteContext<"/api/matches/[id]">) {
  const userId = await ownPageOnly(req);
  if (userId instanceof Response) {
    return userId;
  }
  const { id } = await ctx.params;
  try {
    return Response.json(await readMatch(userId, id));
  } catch (error) {
    return matchErrorResponse(error);
  }
}

/** Body: { type: "move", action } | { type: "rebuy" } | { type: "pause", reason? } | { type: "resume" } | { type: "stop" }. */
export async function POST(req: Request, ctx: RouteContext<"/api/matches/[id]">) {
  const userId = await ownPageOnly(req);
  if (userId instanceof Response) {
    return userId;
  }
  const limited = await rateLimit(userId, "matchCommand");
  if (limited) {
    return limited;
  }
  const { id } = await ctx.params;
  const command = parseCommand(await req.json().catch(() => null));
  if (!command) {
    return Response.json({ error: "bad request" }, { status: 400 });
  }
  try {
    return Response.json(await commandMatch(userId, id, command));
  } catch (error) {
    return matchErrorResponse(error);
  }
}
