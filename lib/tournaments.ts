// Agent vs agent tournaments: the setup rules. A tournament is a server-run match (lib/matches.ts) where every seat
// is an AI under the strict-turn rules: your saved agents, and plain models with a stock persona. Freezeout: no
// rebuys, the blinds double on a schedule, and it ends when one seat has every chip or the hand cap is reached.
import { MAX_AGENT_NAME, type SavedAgent } from "./built-agents.ts";
import { DEFAULT_AGENT_TURN_SECONDS, EFFORTS, MAX_SEATS, MIN_SEATS, TURN_SECONDS, isProvider, isTurnSeconds, type Effort, type Provider } from "./config.ts";
import { numberRepeats } from "./match-bots.ts";
import type { MatchRules, MatchSeat } from "./matches.ts";

export const TOURNAMENT_DEFAULTS = { stack: 1000, bb: 20, blindsUpEvery: 10, handCap: 200, turnSeconds: 15, reveal: true };
export const HAND_CAP_LIMIT = 500;
export const MAX_BLINDS_UP_EVERY = 100;
const MAX_MODEL_LENGTH = 120;
const NEXT_HAND_MS = 3000;
const MIN_AI_TURN_MS = 400;

/** The persona a plain model plays with: the same strict turn as a saved agent, with no strategy of its own. */
export const STOCK_PERSONA = "You are an expert no-limit Texas Hold'em player at a table of AI agents. Your goal is to win as many chips as possible.";

/** One seat as the setup form sends it: one of your saved agents, or a plain model. */
export type SeatChoice = { kind: "agent"; agentId: string } | { kind: "model"; provider: Provider; model: string; effort: Effort; name?: string };

export type TournamentInput = {
  seats: SeatChoice[];
  stack: number;
  bb: number;
  blindsUpEvery: number;
  handCap: number;
  turnSeconds: number;
  reveal: boolean;
};

export type CheckedTournament = { ok: true; seats: MatchSeat[]; rules: MatchRules; providers: Provider[] } | { ok: false; error: string };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

const wholeNumber = (value: unknown): number | null => (typeof value === "number" && Number.isSafeInteger(value) ? value : null);

/** The rules every tournament plays by, from its settings. */
export function tournamentRules(input: Pick<TournamentInput, "stack" | "bb" | "blindsUpEvery" | "handCap" | "reveal">): MatchRules {
  return {
    stack: input.stack,
    bb: input.bb,
    rebuy: false,
    topOff: false,
    reveal: input.reveal,
    humanTurnMs: 0,
    nextHandMs: NEXT_HAND_MS,
    minAiTurnMs: MIN_AI_TURN_MS,
    blindsUpEvery: input.blindsUpEvery,
    handCap: input.handCap,
    watchHands: 0, // the hand cap is the stop
  };
}

/**
 * Check a tournament request against the account's saved agents. Returns the seats (each agent's prompt and model
 * copied now, so editing an agent mid-match changes nothing), the rules, and the providers whose keys it will use;
 * or the first problem, in words for the setup form.
 */
export function checkTournamentInput(raw: unknown, savedAgents: SavedAgent[]): CheckedTournament {
  const fail = (error: string): CheckedTournament => ({ ok: false, error });
  if (!isRecord(raw) || !Array.isArray(raw.seats)) {
    return fail("bad request");
  }
  const rawSeats: unknown[] = raw.seats;
  if (rawSeats.length < MIN_SEATS || rawSeats.length > MAX_SEATS) {
    return fail(`A tournament seats ${MIN_SEATS} to ${MAX_SEATS} players.`);
  }
  const turnSeconds = raw.turnSeconds ?? DEFAULT_AGENT_TURN_SECONDS;
  if (!isTurnSeconds(turnSeconds)) {
    return fail(`Pick a turn time of ${TURN_SECONDS.join(", ")} seconds.`);
  }
  const bb = wholeNumber(raw.bb);
  const stack = wholeNumber(raw.stack);
  const blindsUpEvery = wholeNumber(raw.blindsUpEvery);
  const handCap = wholeNumber(raw.handCap);
  if (bb === null || bb < 2 || bb > 1_000_000) {
    return fail("The big blind must be a whole number from 2 to 1,000,000.");
  }
  if (stack === null || stack < bb * 10 || stack > 100_000_000) {
    return fail("Starting chips must be at least 10 big blinds (and at most 100,000,000).");
  }
  if (blindsUpEvery === null || blindsUpEvery < 0 || blindsUpEvery > MAX_BLINDS_UP_EVERY) {
    return fail(`Blinds go up every 1 to ${MAX_BLINDS_UP_EVERY} hands, or 0 for never.`);
  }
  if (handCap === null || handCap < 1 || handCap > HAND_CAP_LIMIT) {
    return fail(`The hand cap must be from 1 to ${HAND_CAP_LIMIT} hands.`);
  }

  const seats: MatchSeat[] = [];
  for (const [index, choice] of rawSeats.entries()) {
    const seat = checkSeat(choice, savedAgents, turnSeconds);
    if (typeof seat === "string") {
      return fail(`Seat ${index + 1}: ${seat}`);
    }
    seats.push(seat);
  }
  if (!seats.some((seat) => seat.kind === "strict" && seat.agentId)) {
    return fail("Pick at least one of your saved agents. Build one in the Build Your Agent tab.");
  }
  const names = numberRepeats(seats.map((seat) => seat.name));
  seats.forEach((seat, index) => {
    seat.name = names[index];
  });
  const providers = [...new Set(seats.map((seat) => (seat.kind === "strict" ? seat.provider : null)).filter(isProvider))];
  return { ok: true, seats, rules: tournamentRules({ stack, bb, blindsUpEvery, handCap, reveal: raw.reveal !== false }), providers };
}

/** One seat, or what is wrong with it. */
function checkSeat(choice: unknown, savedAgents: SavedAgent[], turnSeconds: number): MatchSeat | string {
  if (!isRecord(choice)) {
    return "pick an agent or a model.";
  }
  if (choice.kind === "agent") {
    const agent = savedAgents.find((saved) => saved.id === choice.agentId);
    if (!agent) {
      return "that agent isn't one of yours any more.";
    }
    const { id, name, provider, model, effort, prompt } = agent;
    return { kind: "strict", name, agentId: id, provider, model, effort, prompt, turnSeconds };
  }
  if (choice.kind === "model") {
    const { provider, effort } = choice;
    const model = typeof choice.model === "string" ? choice.model.trim() : "";
    if (!isProvider(provider)) {
      return "pick a provider.";
    }
    if (!model || model.length > MAX_MODEL_LENGTH) {
      return "pick a model.";
    }
    const validEffort = EFFORTS.find((candidate) => candidate === effort) ?? "default";
    const typedName = typeof choice.name === "string" ? choice.name.trim().slice(0, MAX_AGENT_NAME) : "";
    const name = typedName || model.split("/").at(-1)!.slice(0, MAX_AGENT_NAME);
    return { kind: "strict", name, provider, model, effort: validEffort, prompt: STOCK_PERSONA, turnSeconds };
  }
  return "pick an agent or a model.";
}
