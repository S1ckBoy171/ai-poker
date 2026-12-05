import { askModel } from "@/lib/agents";
import { PROVIDERS, TURN_SECONDS, isTurnSeconds } from "@/lib/config";
import { getAgent, getKey } from "@/lib/db";
import { ownPageOnly } from "@/lib/guard";
import { checkSeatView } from "@/lib/seat-view";
import { playStrictTurn } from "@/lib/strict-turn";

/**
 * Body: { game, turnSeconds } - the saved agent plays one strict turn at the Bots table, in your seat, with real
 * (paid) calls on this account's key. `game` is the hand as that seat sees it; the server recomputes the legal
 * options from it. The answer is the whole turn: the move (null when the turn ended without one), every attempt
 * and how the turn ended.
 */
export async function POST(req: Request, ctx: RouteContext<"/api/agents/[id]/turn">) {
  const userId = await ownPageOnly(req);
  if (userId instanceof Response) {
    return userId;
  }
  const { id } = await ctx.params;

  const { game: rawGame, turnSeconds } = (await req.json().catch(() => ({}))) as { game?: unknown; turnSeconds?: unknown };
  if (!isTurnSeconds(turnSeconds)) {
    return Response.json({ error: `Pick a turn time of ${TURN_SECONDS.join(", ")} seconds.` }, { status: 400 });
  }
  const game = checkSeatView(rawGame);
  if (!game) {
    return Response.json({ error: "That isn't a hand with your agent to act." }, { status: 400 });
  }
  const agent = await getAgent(userId, id);
  if (!agent) {
    return Response.json({ error: "Your agent was deleted. Pick another one to play." }, { status: 404 });
  }
  const key = await getKey(userId, agent.provider);
  if (!key) {
    return Response.json({ error: `Add your ${PROVIDERS[agent.provider].label} API key first.` }, { status: 400 });
  }

  const result = await playStrictTurn({
    agent,
    prompt: agent.prompt,
    key,
    game,
    turnMs: turnSeconds * 1000,
    signal: req.signal,
    ask: askModel,
  });
  return Response.json(result);
}
