import { matchErrorResponse, stepMatch } from "@/lib/match-store";
import { ownPageOnly } from "@/lib/guard";
import { rateLimit } from "@/lib/rate-limit";

/**
 * Move the match forward one step: deal the next hand once it is due, or play the AI turn that is up, with real
 * (paid) calls on this account's keys. The watching page calls this in a loop; with no page open the match waits.
 * Closing the page cancels the model call in flight.
 */
export async function POST(req: Request, ctx: RouteContext<"/api/matches/[id]/step">) {
  const userId = await ownPageOnly(req);
  if (userId instanceof Response) {
    return userId;
  }
  const limited = await rateLimit(userId, "matchStep");
  if (limited) {
    return limited;
  }
  const { id } = await ctx.params;
  try {
    return Response.json(await stepMatch(userId, id, req.signal));
  } catch (error) {
    return matchErrorResponse(error);
  }
}
