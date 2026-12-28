// Server-only: server-run matches in the database (`matches` table), and the step that moves one forward. Each step
// does at most one thing (deal a hand, or play one AI turn), so a request lasts at most one turn time plus a little.
import { AI_CALL_MS, PROVIDERS } from "./config";
import { getAgentsByIds, getConfig, getKey, prisma, saveHands } from "./db";
import type { Prisma } from "./generated/prisma/client";
import { playSeat } from "./match-turns";
import {
  applyDecision,
  botTableRules,
  botTableSeats,
  botTableShape,
  claimTurn,
  dealNext,
  historyRecord,
  holdsTurn,
  humanMove,
  humanRebuy,
  humanTimeUp,
  isMatchOver,
  matchView,
  newMatch,
  nextStep,
  pause,
  results,
  resume,
  syncBotTable,
  turnLimitMs,
  type FinishedHand,
  type MatchCommand,
  type MatchData,
  type MatchKind,
  type MatchRules,
  type MatchSeat,
  type MatchStatus,
  type MatchSummary,
  type MatchView,
} from "./matches";
import type { Action } from "./poker";
import { report } from "./monitor";
import { checkTournamentInput } from "./tournaments";

const UPDATE_ATTEMPTS = 5;
const BUSY_WAIT_MS = 2000; // a step that finds another request playing the turn waits this long before answering
const ID = /^[0-9a-f-]{36}$/;

/** A match as stored, plus the hands a change finished, to be saved once the change is written. */
type MatchRecord = { id: string; userId: string; kind: MatchKind; status: MatchStatus; data: MatchData; createdAt: Date; finished: FinishedHand[] };

/** An expected failure (no such match, not your turn...) with the HTTP status to answer with. */
export class MatchError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Turn an expected failure into a JSON error; anything else is a real 500. */
export function matchErrorResponse(error: unknown): Response {
  if (!(error instanceof MatchError)) {
    throw error;
  }
  return Response.json({ error: error.message }, { status: error.status });
}

const NOT_FOUND = "No such match. It may have ended, or belong to another account.";

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (ms <= 0 || signal?.aborted) {
      return resolve();
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    });
  });

type Row = Prisma.MatchGetPayload<object>;

const toRecord = (row: Row): MatchRecord => ({
  id: row.id,
  userId: row.userId,
  kind: row.kind as MatchKind,
  status: row.status as MatchStatus,
  data: row.data as unknown as MatchData,
  createdAt: row.createdAt,
  finished: [],
});

export function viewOf(record: MatchRecord): MatchView {
  return { ...matchView(record.id, record.status, record.data, Date.now()), createdAt: record.createdAt.toISOString() };
}

async function readRecord(userId: string, id: string): Promise<MatchRecord & { version: number }> {
  const row = ID.test(id) ? await prisma.match.findFirst({ where: { id, userId } }) : null;
  if (!row) {
    throw new MatchError(404, NOT_FOUND);
  }
  return { ...toRecord(row), version: row.version };
}

/** A finished match stays finished; a running one finishes when one player has every chip or the hand cap is hit. */
function settle(record: MatchRecord) {
  if (record.status === "running" && isMatchOver(record.data)) {
    record.status = "finished";
  }
}

/**
 * Read-modify-write a match. `change` edits the record in place and returns false when it changed nothing (no write).
 * Retries if another request wrote first (optimistic locking on the row version). Hands the change finished go into
 * the owner's history after the write.
 */
async function updateMatch(userId: string, id: string, change: (record: MatchRecord) => boolean): Promise<{ record: MatchRecord; changed: boolean }> {
  for (let attempt = 0; attempt < UPDATE_ATTEMPTS; attempt++) {
    const { version, ...record } = await readRecord(userId, id);
    if (!change(record)) {
      return { record, changed: false };
    }
    settle(record);
    const { count } = await prisma.match.updateMany({
      where: { id, userId, version },
      data: { status: record.status, data: record.data as unknown as Prisma.InputJsonObject, version: { increment: 1 } },
    });
    if (count) {
      await saveFinished(record);
      return { record, changed: true };
    }
  }
  throw new MatchError(409, "The match is busy, try again.");
}

function addFinished(record: MatchRecord, hand: FinishedHand | null) {
  if (hand) {
    record.finished.push(hand);
  }
}

/** Best-effort: a failed save never undoes the move. */
async function saveFinished(record: MatchRecord) {
  const hands = record.finished.map((finished) => ({ userId: record.userId, gameId: finished.game.id, hand: historyRecord(record.data, finished) }));
  if (hands.length) {
    await saveHands(hands).catch((error) => report("could not save a match hand", error));
  }
}

export async function createMatch(userId: string, kind: MatchKind, data: MatchData): Promise<MatchView> {
  const row = await prisma.match.create({
    data: { userId, kind, status: "running", data: data as unknown as Prisma.InputJsonObject },
  });
  return viewOf(toRecord(row));
}

export async function readMatch(userId: string, id: string): Promise<MatchView> {
  return viewOf(await readRecord(userId, id));
}

/** Your recent tournaments, newest first, with their standings. */
export async function listTournaments(userId: string, limit = 20): Promise<MatchSummary[]> {
  const rows = await prisma.match.findMany({ where: { userId, kind: "tournament" }, orderBy: { createdAt: "desc" }, take: limit });
  return rows.map((row) => {
    const { id, status, data, createdAt } = toRecord(row);
    return { id, status, createdAt: createdAt.toISOString(), hands: data.game.hand, results: results(data) };
  });
}

// ---- tournaments ----

/**
 * Start a tournament from the setup form's request, or a rematch of an earlier one (same seats and rules, a new
 * deck). Every provider it uses needs a saved key first.
 */
export async function startTournament(userId: string, body: unknown): Promise<MatchView> {
  const rematchOf = (body as { rematch?: unknown } | null)?.rematch;
  let seats: MatchSeat[];
  let rules: MatchRules;
  if (typeof rematchOf === "string") {
    const earlier = await readRecord(userId, rematchOf);
    if (earlier.kind !== "tournament") {
      throw new MatchError(404, NOT_FOUND);
    }
    ({ seats, rules } = earlier.data);
  } else {
    const choices = (body as { seats?: unknown } | null)?.seats;
    const ids = Array.isArray(choices) ? choices.flatMap((choice) => (typeof choice?.agentId === "string" ? [choice.agentId] : [])) : [];
    const checked = checkTournamentInput(body, await getAgentsByIds(userId, ids));
    if (!checked.ok) {
      throw new MatchError(400, checked.error);
    }
    ({ seats, rules } = checked);
  }
  const providers = new Set(seats.flatMap((seat) => (seat.kind === "strict" ? [seat.provider] : [])));
  for (const provider of providers) {
    if (!(await getKey(userId, provider))) {
      throw new MatchError(400, `Add your ${PROVIDERS[provider].label} API key first (My keys, or the Bots tab).`);
    }
  }
  return createMatch(userId, "tournament", newMatch("tournament", seats, rules, Date.now()));
}

// ---- the Bots table: one match per account, following its settings ----

/**
 * Your Bots table: the match in progress, with any changed settings applied, or a new one when there is none, the
 * table's shape changed (seats, chips, blinds, who plays), or `fresh` asks for a new game.
 */
export async function botTable(userId: string, fresh = false): Promise<MatchView> {
  const config = await getConfig(userId);
  const shape = botTableShape(config);
  const latest = await prisma.match.findFirst({ where: { userId, kind: "bots" }, orderBy: { createdAt: "desc" } });
  const current = latest && toRecord(latest);
  if (current && !fresh && current.status !== "stopped" && current.data.shape === shape) {
    const { record } = await updateMatch(userId, current.id, (record) => syncSettings(record, config));
    return viewOf(record);
  }
  await prisma.match.deleteMany({ where: { userId, kind: "bots" } });
  const data = newMatch("bots", botTableSeats(config), botTableRules(config), Date.now());
  data.shape = shape;
  return createMatch(userId, "bots", data);
}

/** Leave the Bots table: the match ends and is forgotten. */
export async function standUp(userId: string): Promise<void> {
  await prisma.match.deleteMany({ where: { userId, kind: "bots" } });
}

/** Apply the account's current Bots settings; true when that changed anything. */
function syncSettings(record: MatchRecord, config: Awaited<ReturnType<typeof getConfig>>): boolean {
  if (record.kind !== "bots" || record.data.shape !== botTableShape(config)) {
    return false;
  }
  const before = JSON.stringify([record.data.seats, record.data.rules, record.data.paused]);
  syncBotTable(record.data, config);
  return JSON.stringify([record.data.seats, record.data.rules, record.data.paused]) !== before;
}

// ---- moving a match forward ----

/**
 * One step: deal the next hand once it is due (waiting for it here), or play the AI turn that is up. A step that
 * finds the turn already being played by another request (a second tab) waits a little and returns the view, so a
 * turn is never paid for twice. `signal` is the request's: a closed page cancels the model call, and the turn is
 * left for the next step.
 */
export async function stepMatch(userId: string, id: string, signal: AbortSignal): Promise<MatchView> {
  const first = await readRecord(userId, id);
  const config = first.kind === "bots" ? await getConfig(userId) : null;
  if (config) {
    syncBotTable(first.data, config); // the turn below plays with the latest settings
  }
  if (first.status !== "running") {
    return viewOf(first);
  }

  const plan = nextStep(first.data, Date.now());
  const samePlan = (record: MatchRecord) => JSON.stringify(nextStep(record.data, Date.now())) === JSON.stringify(plan);
  const withSettings = (change: (record: MatchRecord) => boolean) => (record: MatchRecord) => {
    const synced = config ? syncSettings(record, config) : false;
    return change(record) || synced;
  };

  switch (plan.type) {
    case "over": {
      const { record } = await updateMatch(userId, id, () => true); // settle() marks it finished
      return viewOf(record);
    }
    case "paused":
      return viewOf(first);
    case "busy":
      await sleep(Math.min(BUSY_WAIT_MS, plan.until - Date.now()), signal);
      return readMatch(userId, id);
    case "human": {
      if (Date.now() < plan.deadline) {
        return viewOf(first);
      }
      const { record } = await updateMatch(
        userId,
        id,
        withSettings((record) => {
          if (!samePlan(record)) {
            return false;
          }
          addFinished(record, humanTimeUp(record.data, Date.now()));
          return true;
        }),
      );
      return viewOf(record);
    }
    case "deal": {
      await sleep(plan.at - Date.now(), signal);
      if (signal.aborted) {
        return readMatch(userId, id);
      }
      const { record } = await updateMatch(
        userId,
        id,
        withSettings((record) => {
          const due = nextStep(record.data, Date.now());
          if (due.type !== "deal" || record.data.game.hand !== first.data.game.hand) {
            return false;
          }
          addFinished(record, dealNext(record.data, Date.now()));
          return true;
        }),
      );
      return viewOf(record);
    }
    case "ai":
      return playAiTurn(userId, id, plan.seat, first, signal, withSettings);
  }
}

async function playAiTurn(
  userId: string,
  id: string,
  seatIndex: number,
  first: MatchRecord,
  signal: AbortSignal,
  withSettings: (change: (record: MatchRecord) => boolean) => (record: MatchRecord) => boolean,
): Promise<MatchView> {
  const seat = first.data.seats[seatIndex];
  const turnMs = turnLimitMs(seat, AI_CALL_MS);
  const claim = await updateMatch(
    userId,
    id,
    withSettings((record) => {
      const due = nextStep(record.data, Date.now());
      const sameTurn = due.type === "ai" && due.seat === seatIndex && record.data.game.hand === first.data.game.hand && record.data.game.history.length === first.data.game.history.length;
      if (!sameTurn) {
        return false;
      }
      claimTurn(record.data, Date.now(), turnMs);
      return true;
    }),
  );
  const lease = claim.record.data.lease;
  if (!claim.changed || !lease) {
    return viewOf(claim.record);
  }

  const decision = await playSeat(userId, claim.record.data.seats[seatIndex], claim.record.data.game, signal);
  if (decision.action && !signal.aborted) {
    await sleep(claim.record.data.rules.minAiTurnMs - decision.ms, signal);
  }
  const { record } = await updateMatch(userId, id, (record) => {
    const stillOurs = record.data.lease?.until === lease.until && holdsTurn(record.data, lease);
    if (!stillOurs) {
      return false; // our lease ran out and another step played the turn
    }
    if (!decision.action) {
      record.data.lease = null; // cancelled: the next step plays the turn
      return true;
    }
    addFinished(record, applyDecision(record.data, { ...decision, action: decision.action }, Date.now()));
    return true;
  });
  return viewOf(record);
}

// ---- what you can do at a match ----

const MOVE_TYPES = ["fold", "check", "call", "raise"];

/** The command in a request body, or null when it isn't one. */
export function parseCommand(body: unknown): MatchCommand | null {
  const { type, action, reason } = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  if (type === "move") {
    const { type: move, amount } = (action && typeof action === "object" ? action : {}) as Record<string, unknown>;
    const validAmount = amount === undefined || (typeof amount === "number" && Number.isFinite(amount));
    if (typeof move !== "string" || !MOVE_TYPES.includes(move) || !validAmount) {
      return null;
    }
    return { type, action: { type: move as Action["type"], amount: amount as number | undefined } };
  }
  if (type === "pause") {
    return { type, reason: typeof reason === "string" ? reason.slice(0, 120) : "" };
  }
  if (type === "rebuy" || type === "resume" || type === "stop") {
    return { type };
  }
  return null;
}

export async function commandMatch(userId: string, id: string, command: MatchCommand): Promise<MatchView> {
  let refused = "";
  const { record } = await updateMatch(userId, id, (record) => {
    const now = Date.now();
    if (command.type === "stop") {
      if (record.status !== "running") {
        return false;
      }
      record.status = "stopped";
      record.data.lease = null;
      return true;
    }
    if (record.status !== "running") {
      refused = "This match is over.";
      return false;
    }
    if (command.type === "move") {
      const moved = humanMove(record.data, command.action, now);
      if (!moved) {
        refused = "It isn't your turn.";
        return false;
      }
      addFinished(record, moved.finished);
      return true;
    }
    if (command.type === "rebuy") {
      if (!humanRebuy(record.data)) {
        refused = "You can rebuy once you're out of chips and out of the hand.";
        return false;
      }
      return true;
    }
    if (command.type === "pause") {
      return pause(record.data, command.reason ?? "");
    }
    return resume(record.data, now);
  });
  if (refused) {
    throw new MatchError(409, refused);
  }
  return viewOf(record);
}
