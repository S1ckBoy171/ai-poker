// Server-only: one AI seat's turn in a server-run match, paid for with the match owner's saved keys.
import { askAgent, callModel, type ModelRequest } from "./agents";
import { PROVIDERS, type Effort, type Provider } from "./config";
import { getAgent, getAgentKey, getKey } from "./db";
import { capReached, checkSpendCap, DAILY_CAP_USD, recordSpend } from "./spend-cap";
import { capMessage } from "./spend-rules";
import type { Decision, MatchSeat } from "./matches";
import { warn } from "./monitor";
import { errorFields } from "./monitor-rules";
import { describe, houseBot, parseReply, viewFor, type Game } from "./poker";
import { playStrictTurn, type StrictTurnResult } from "./strict-turn";
import { timeoutMove, turnOptions } from "./turn-rules";
import { addSpend, estimateCost, NO_SPEND, type Spend, type Usage } from "./usage";

const spendToUsage = (spend: Spend): Usage | undefined =>
  spend.calls ? { inputTokens: spend.inputTokens, outputTokens: spend.outputTokens, cost: spend.unpriced ? null : spend.cost } : undefined;

/** Ask the seat for its move. `game` is the whole game; each seat only ever sees its own view of it. */
export async function playSeat(userId: string, seat: MatchSeat, game: Game, signal: AbortSignal): Promise<Decision> {
  const startedAt = Date.now();
  if (seat.kind === "bot") {
    return playBot(userId, seat, game, signal, startedAt);
  }
  if (seat.kind === "agent") {
    const agent = await getAgent(userId, seat.agentId);
    if (!agent) {
      return noMove(game, `${seat.name}: your agent was deleted. Pick another one in the table settings.`, startedAt);
    }
    return playStrict(userId, { ...agent, name: seat.name, turnSeconds: seat.turnSeconds }, game, signal, startedAt);
  }
  if (seat.kind === "strict") {
    return playStrict(userId, seat, game, signal, startedAt);
  }
  throw new Error("a human seat has no AI turn");
}

/** The Bots table's plain models: one call in the loose reply format; the house bot plays when that fails. */
async function playBot(userId: string, seat: Extract<MatchSeat, { kind: "bot" }>, game: Game, signal: AbortSignal, startedAt: number): Promise<Decision> {
  const { agent } = seat;
  const name = game.players[game.turn].name;
  const fallback = (error: string, usage?: Usage, calls = 0): Decision => ({
    action: houseBot(game),
    error: `${name}: ${error} - house bot is playing for them.`,
    usage,
    calls,
    rejected: calls,
    timedOut: false,
    ms: Date.now() - startedAt,
  });
  const key = await getAgentKey(userId, seat.keySeat, agent.provider);
  if (!key) {
    return fallback(`no ${PROVIDERS[agent.provider].label} API key saved`);
  }
  if (await capReached(userId)) {
    return fallback(capMessage(DAILY_CAP_USD).replace(/\.$/, ""));
  }
  try {
    const reply = await askAgent({ agent: { ...agent, name }, key, prompt: describe(game), signal });
    await recordSpend(userId, agent.provider, agent.model, reply.usage);
    const usage: Usage = { inputTokens: reply.usage.inputTokens, outputTokens: reply.usage.outputTokens, cost: estimateCost(agent.provider, agent.model, reply.usage) };
    const parsed = parseReply(reply.text);
    if (!parsed) {
      // the call was still paid for, so its usage stays with the house bot's move
      return fallback(`unreadable reply "${reply.text.slice(0, 60)}"`, usage, 1);
    }
    return { ...parsed, usage, calls: 1, rejected: 0, timedOut: false, ms: Date.now() - startedAt };
  } catch (e) {
    if (signal.aborted) {
      return cancelled(startedAt);
    }
    warn("AI call failed", { seat: "bot", provider: agent.provider, model: agent.model, ...errorFields(e) });
    return fallback((e as Error).message);
  }
}

type StrictPlayer = { name: string; provider: Provider; model: string; effort: Effort; prompt: string; turnSeconds: number };

/** A saved agent, or a tournament seat: the strict-turn rules, retrying with the reason until legal or out of time. */
async function playStrict(userId: string, player: StrictPlayer, game: Game, signal: AbortSignal, startedAt: number): Promise<Decision> {
  const key = await getKey(userId, player.provider);
  if (!key) {
    return noMove(game, `${player.name}: add your ${PROVIDERS[player.provider].label} API key first.`, startedAt);
  }
  let spend = NO_SPEND;
  const ask = async (request: ModelRequest) => {
    await checkSpendCap(userId); // throws once at the cap, which ends the turn
    const reply = await callModel(request);
    await recordSpend(userId, player.provider, player.model, reply.usage);
    spend = addSpend(spend, { ...reply.usage, cost: estimateCost(player.provider, player.model, reply.usage) });
    return reply.text;
  };
  const result = await playStrictTurn({
    agent: player,
    prompt: player.prompt,
    key,
    game: viewFor(game, game.turn), // nothing hidden ever reaches the model
    turnMs: player.turnSeconds * 1000,
    signal,
    ask,
  });
  if (result.end === "cancelled") {
    return cancelled(startedAt);
  }
  const failed = result.attempts.filter((attempt) => attempt.verdict === "provider error");
  if (failed.length) {
    warn("AI call failed", { seat: "strict", provider: player.provider, model: player.model, end: result.end, failedCalls: failed.length, error: failed.at(-1)?.reason });
  }
  const rejected = result.attempts.filter((attempt) => attempt.verdict !== "accepted").length;
  return {
    action: result.move ?? timeoutMove(turnOptions(game)),
    say: result.say || undefined,
    why: result.why || undefined,
    error: turnTrouble(result, player.name),
    usage: spendToUsage(spend),
    calls: result.attempts.length,
    rejected,
    timedOut: result.end === "out of time" || result.end === "call limit" || !result.move,
    ms: Date.now() - startedAt,
  };
}

/** Why a strict turn ended without a clean answer, for Table talk; nothing when the agent answered first time. */
function turnTrouble(result: StrictTurnResult, name: string): string | undefined {
  const rejected = result.attempts.filter((attempt) => attempt.verdict !== "accepted");
  if (result.end === "answered" || result.end === "only move") {
    if (!rejected.length) {
      return undefined;
    }
    const last = rejected.at(-1)?.reason ?? "";
    return `${name}: ${rejected.length} answer${rejected.length > 1 ? "s" : ""} rejected before a legal move (last: ${last})`;
  }
  return `${name}: ${result.message}`;
}

/** No model could be asked: check if that is free, otherwise fold, like a player whose clock runs out. */
function noMove(game: Game, error: string, startedAt: number): Decision {
  return { action: timeoutMove(turnOptions(game)), error, calls: 0, rejected: 0, timedOut: true, ms: Date.now() - startedAt };
}

const cancelled = (startedAt: number): Decision => ({ action: null, calls: 0, rejected: 0, timedOut: false, ms: Date.now() - startedAt });
