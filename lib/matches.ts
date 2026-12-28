// Server-run matches: the Bots table and agent tournaments. The server owns the game (deck included); the browser
// only ever gets a view of it and drives the match forward one step at a time. These are the rules with no
// database and no network: what happens next, dealing, applying a move, and what the browser may see.
import type { Agent, Config, Effort, Provider } from "./config.ts";
import { act, handRecord, legalize, newGame, playersWithChips, startHand, viewFor, type Action, type Game, type HandRecord, type MoveReason } from "./poker.ts";
import { NO_SPEND, addSpend, describeSpend, type Spend, type Usage } from "./usage.ts";

export const LOG_LIMIT = 200;
export const LEASE_GRACE_MS = 10_000; // a turn's lease outlives its turn time by this much, in case the request is slow to finish
export const WATCH_HANDS = 100; // a Bots match nobody plays in stops after this many hands, until you choose to keep watching
const TURN_MS = { fast: 15_000, normal: 30_000 }; // a human's time to act before an automatic check (or fold)
const NEXT_HAND_MS = { fast: 3000, normal: 5500 }; // the result stays up this long before the next deal
const MIN_AI_TURN_MS = { fast: 400, normal: 1200 }; // even instant answers take this long, so the table is readable

export type MatchKind = "bots" | "tournament";
export type MatchStatus = "running" | "finished" | "stopped";

/**
 * Who plays a seat.
 * - human: you, at the Bots table.
 * - bot: a plain model with the Bots table's loose reply format; the house bot plays for it when the call fails.
 *   `keySeat` picks the seat's own key override, if it has one.
 * - agent: one of your saved agents, looked up when its turn comes (Bots table), under the strict-turn rules.
 * - strict: a model with a fixed prompt, copied when the match started (tournaments), under the strict-turn rules.
 */
export type MatchSeat =
  | { kind: "human"; name: string }
  | { kind: "bot"; name: string; agent: Agent; keySeat: number }
  | { kind: "agent"; name: string; agentId: string; provider: Provider; turnSeconds: number }
  | { kind: "strict"; name: string; agentId?: string; provider: Provider; model: string; effort: Effort; prompt: string; turnSeconds: number };

export type MatchRules = {
  stack: number;
  bb: number;
  rebuy: boolean;
  topOff: boolean;
  reveal: boolean; // show every hole card to the viewer
  humanTurnMs: number;
  nextHandMs: number;
  minAiTurnMs: number;
  blindsUpEvery: number; // hands between blind doublings; 0 = never
  handCap: number; // the match ends after this hand; 0 = no cap
  watchHands: number; // pause after this many hands with nobody to pause it; 0 = never
};

export type MatchLogEntry = {
  id: number;
  hand: number;
  text: string;
  seat?: number;
  say?: string;
  why?: string;
  line?: number; // the action's index in that hand's history, for reasons
  kind?: "hand" | "error" | "spend";
};

/** What one seat has done over the match, for the results. */
export type SeatTally = { hands: number; won: number; turns: number; calls: number; rejected: number; timeouts: number; thinkMs: number; spend: Spend };

/** A seat's AI turn in progress: nobody else may ask a model for this turn until it ends or `until` passes. */
export type Lease = { hand: number; line: number; seat: number; until: number };

export type MatchData = {
  kind: MatchKind;
  seats: MatchSeat[];
  rules: MatchRules;
  game: Game;
  turnAt: number; // when the current turn started (ms since epoch)
  doneAt: number; // when the last hand ended
  lease: Lease | null;
  log: MatchLogEntry[];
  spend: { hand: Spend; match: Spend };
  paused: string | null; // why it is paused ("" = by hand); null = running
  watchFrom: number; // the first hand of this stretch of watching
  tally: SeatTally[];
  bustedAt: (number | null)[]; // the hand each seat ran out of chips in, for places
  shape?: string; // Bots table: the settings that need a new game when they change
};

/** A seat's answer for its turn. `action: null` means the turn was cancelled and nothing should change. */
export type Decision = {
  action: Action | null;
  say?: string;
  why?: string;
  error?: string; // shown once in Table talk
  usage?: Usage; // all the turn's calls added up
  calls: number;
  rejected: number;
  timedOut: boolean;
  ms: number;
};

/** What you can do at a match from the browser. */
export type MatchCommand =
  | { type: "move"; action: Action }
  | { type: "rebuy" }
  | { type: "pause"; reason?: string }
  | { type: "resume" }
  | { type: "stop" };

/** What to do next with a match. */
export type Plan =
  | { type: "over" }
  | { type: "paused" }
  | { type: "deal"; at: number } // the next hand is due at `at`
  | { type: "human"; seat: number; deadline: number }
  | { type: "ai"; seat: number }
  | { type: "busy"; until: number }; // another request is playing this AI turn

const emptyTally = (): SeatTally => ({ hands: 0, won: 0, turns: 0, calls: 0, rejected: 0, timeouts: 0, thinkMs: 0, spend: NO_SPEND });

export const isHumanSeat = (data: MatchData, seat: number) => data.seats[seat]?.kind === "human";

/** The seat you watch from: yours, or your agent's at the Bots table; -1 when you only watch. */
export function viewerSeat(data: MatchData): number {
  if (data.kind !== "bots") {
    return -1;
  }
  return data.seats.findIndex((seat) => seat.kind === "human" || seat.kind === "agent");
}

/** Only a table you sit at yourself can be paused; when only AIs play, nobody's turn waits on you. */
export const canPause = (data: MatchData) => data.seats.some((seat) => seat.kind === "human");

export function newMatch(kind: MatchKind, seats: MatchSeat[], rules: MatchRules, now: number): MatchData {
  const game = startHand(newGame(seats.map((seat) => seat.name), rules.stack, rules.bb));
  const data: MatchData = {
    kind,
    seats,
    rules,
    game,
    turnAt: now,
    doneAt: now,
    lease: null,
    log: [{ id: 1, hand: game.hand, text: `Hand #${game.hand}`, kind: "hand" }],
    spend: { hand: NO_SPEND, match: NO_SPEND },
    paused: null,
    watchFrom: game.hand,
    tally: seats.map(emptyTally),
    bustedAt: seats.map(() => null),
  };
  countDealtIn(data);
  return data;
}

/** The Bots table's seats from the account's settings: you (or your agent) in seat 1 when playing, bots elsewhere. */
export function botTableSeats(config: Config): MatchSeat[] {
  const seats: MatchSeat[] = [];
  for (let seat = 0; seat < config.seats; seat++) {
    const mine = config.playing && seat === 0;
    if (mine && config.myAgent) {
      const { id, name, provider, turnSeconds } = config.myAgent;
      seats.push({ kind: "agent", name, agentId: id, provider, turnSeconds });
    } else if (mine) {
      seats.push({ kind: "human", name: "Human" }); // not "You", which would read as the AI itself in its prompts
    } else {
      seats.push({ kind: "bot", name: config.agents[seat].name, agent: config.agents[seat], keySeat: seat });
    }
  }
  return seats;
}

export function botTableRules(config: Config): MatchRules {
  const humanPlays = config.playing && !config.myAgent;
  return {
    stack: config.stack,
    bb: config.bb,
    rebuy: config.rebuy,
    topOff: config.topOff,
    reveal: config.reveal,
    humanTurnMs: TURN_MS[config.speed],
    nextHandMs: NEXT_HAND_MS[config.speed],
    minAiTurnMs: MIN_AI_TURN_MS[config.speed],
    blindsUpEvery: 0,
    handCap: 0,
    watchHands: humanPlays ? 0 : WATCH_HANDS,
  };
}

/** The Bots table settings that need a new game when they change. */
export const botTableShape = (config: Config) => [config.seats, config.stack, config.bb, config.playing, config.myAgent?.id ?? ""].join("|");

/**
 * Apply settings changed mid-match that don't need a new game (bots' models, pace, rebuys, reveal): the seats and
 * rules follow at once, new names from the next deal.
 */
export function syncBotTable(data: MatchData, config: Config) {
  const wasPausable = canPause(data);
  data.seats = botTableSeats(config);
  data.rules = botTableRules(config);
  if (wasPausable && !canPause(data)) {
    data.paused = null; // switched to watching: an AI vs AI match can't be paused
  }
}

/** The big blind for a hand under the blind schedule: doubled every `blindsUpEvery` hands. */
export function blindsForHand(rules: MatchRules, hand: number): number {
  if (!rules.blindsUpEvery) {
    return rules.bb;
  }
  const doublings = Math.floor((hand - 1) / rules.blindsUpEvery);
  return rules.bb * 2 ** Math.min(doublings, 30);
}

/** The match has ended: one player has every chip (with no rebuys), or the hand cap was reached. */
export function isMatchOver(data: MatchData): boolean {
  const { game, rules } = data;
  if (game.street !== "done") {
    return false;
  }
  const oneLeft = !rules.rebuy && playersWithChips(game) < 2;
  const capReached = rules.handCap > 0 && game.hand >= rules.handCap;
  return oneLeft || capReached;
}

export function nextStep(data: MatchData, now: number): Plan {
  const { game } = data;
  if (isMatchOver(data)) {
    return { type: "over" };
  }
  if (data.paused !== null) {
    return { type: "paused" };
  }
  if (game.street === "done") {
    return { type: "deal", at: data.doneAt + data.rules.nextHandMs };
  }
  if (isHumanSeat(data, game.turn)) {
    return { type: "human", seat: game.turn, deadline: data.turnAt + data.rules.humanTurnMs };
  }
  const lease = data.lease;
  const leaseIsLive = lease && lease.hand === game.hand && lease.line === game.history.length && lease.until > now;
  if (leaseIsLive) {
    return { type: "busy", until: lease.until };
  }
  return { type: "ai", seat: game.turn };
}

/** How long a seat's AI turn may take, before another request may play it instead. */
export function turnLimitMs(seat: MatchSeat, aiCallMs: number): number {
  if (seat.kind === "agent" || seat.kind === "strict") {
    return seat.turnSeconds * 1000;
  }
  return aiCallMs;
}

/** Claim the current AI turn for this request. */
export function claimTurn(data: MatchData, now: number, turnMs: number) {
  data.lease = { hand: data.game.hand, line: data.game.history.length, seat: data.game.turn, until: now + turnMs + LEASE_GRACE_MS };
}

/** True while the lease taken for this turn still matches the game: nobody else has moved for the seat since. */
export function holdsTurn(data: MatchData, lease: Lease): boolean {
  const { game } = data;
  return game.street !== "done" && game.hand === lease.hand && game.history.length === lease.line && game.turn === lease.seat;
}

/**
 * Deal the next hand: first new names, rebuys and top-offs (Bots table), and the blind schedule (tournaments).
 * A match nobody plays in pauses every `watchHands` hands instead, before dealing.
 */
export function dealNext(data: MatchData, now: number): FinishedHand | null {
  const { rules } = data;
  const handsWatched = data.game.hand - data.watchFrom + 1;
  if (rules.watchHands && handsWatched >= rules.watchHands) {
    data.paused = `${rules.watchHands} hands played. Resume to keep watching (every AI turn is a paid call)`;
    return null;
  }
  const game = structuredClone(data.game);
  game.players.forEach((player, seat) => {
    player.name = data.seats[seat]?.name ?? player.name;
    if (player.stack === 0 && rules.rebuy) {
      player.rebuys++;
      player.buyIn += rules.stack;
      player.stack = rules.stack;
    } else if (player.stack > 0 && rules.topOff && player.stack < rules.stack) {
      player.buyIn += rules.stack - player.stack;
      player.stack = rules.stack;
    }
  });
  game.bb = blindsForHand(rules, game.hand + 1);
  game.sb = Math.max(1, Math.floor(game.bb / 2));
  const before = data.game;
  data.game = startHand(game);
  data.turnAt = now;
  data.lease = null;
  data.spend = { ...data.spend, hand: NO_SPEND };
  const blindsUp = data.game.bb !== before.bb ? ` · blinds up to ${data.game.sb}/${data.game.bb}` : "";
  appendLog(data, [{ hand: data.game.hand, text: `Hand #${data.game.hand}${blindsUp}`, kind: "hand" }]);
  countDealtIn(data);
  return finishIfDone(data, before, now);
}

/** Apply a seat's move. Returns the hand if this move finished it. The caller has checked `holdsTurn`. */
export function applyDecision(data: MatchData, decision: Decision & { action: Action }, now: number): FinishedHand | null {
  const before = data.game;
  const seat = before.turn;
  data.game = act(before, legalize(before, decision.action));
  data.turnAt = now;
  data.lease = null;
  const tally = data.tally[seat];
  if (tally) {
    tally.turns++;
    tally.calls += decision.calls;
    tally.rejected += decision.rejected;
    tally.timeouts += decision.timedOut ? 1 : 0;
    tally.thinkMs += decision.ms;
    if (decision.usage) {
      tally.spend = addSpend(tally.spend, decision.usage);
    }
  }
  if (decision.usage) {
    data.spend = { hand: addSpend(data.spend.hand, decision.usage), match: addSpend(data.spend.match, decision.usage) };
  }
  logMove(data, before, seat, decision);
  return finishIfDone(data, before, now);
}

/** A human's move at the Bots table; null when it isn't their turn. */
export function humanMove(data: MatchData, action: Action, now: number): { finished: FinishedHand | null } | null {
  const { game } = data;
  if (game.street === "done" || !isHumanSeat(data, game.turn) || data.paused !== null) {
    return null;
  }
  return { finished: applyDecision(data, { action, calls: 0, rejected: 0, timedOut: false, ms: now - data.turnAt }, now) };
}

/** Your clock ran out: check (a fold when you owe chips), then pause, since you are away and AI turns cost money. */
export function humanTimeUp(data: MatchData, now: number): FinishedHand | null {
  const finished = applyDecision(data, { action: { type: "check" }, calls: 0, rejected: 0, timedOut: true, ms: data.rules.humanTurnMs }, now);
  data.paused = "You ran out of time";
  return finished;
}

/** Your own rebuy at the Bots table, once you're out of chips and auto re-buy is off. */
export function humanRebuy(data: MatchData): boolean {
  const seat = data.seats.findIndex((candidate) => candidate.kind === "human");
  const player = data.game.players[seat];
  const outOfHand = !player?.cards.length || data.game.street === "done";
  if (!player || player.stack > 0 || !outOfHand) {
    return false;
  }
  player.stack = data.rules.stack;
  player.buyIn += data.rules.stack;
  player.rebuys++;
  return true;
}

export function pause(data: MatchData, reason: string): boolean {
  if (!canPause(data) || data.paused !== null) {
    return false;
  }
  data.paused = reason;
  return true;
}

export function resume(data: MatchData, now: number): boolean {
  if (data.paused === null) {
    return false;
  }
  data.paused = null;
  data.turnAt = now; // whoever is to act gets a fresh clock
  data.watchFrom = data.game.hand + 1; // watching: another stretch of hands, from the next deal, before the next stop
  return true;
}

// ---- finished hands ----

export type FinishedHand = { game: Game; spend: Spend; reasons: MoveReason[] };

/** When this change ended the hand: count the winners, note busts, log the spend, and return the hand to save. */
function finishIfDone(data: MatchData, before: Game, now: number): FinishedHand | null {
  const { game } = data;
  const justFinished = game.street === "done" && (before.street !== "done" || before.hand !== game.hand);
  if (!justFinished || game.hand === 0) {
    return null;
  }
  data.doneAt = now;
  for (const winner of game.winners) {
    if (data.tally[winner.seat]) {
      data.tally[winner.seat].won++;
    }
  }
  game.players.forEach((player, seat) => {
    const justBusted = player.stack === 0 && player.cards.length > 0 && data.bustedAt[seat] === null && !data.rules.rebuy;
    if (justBusted) {
      data.bustedAt[seat] = game.hand;
    }
  });
  const handSpend = data.spend.hand;
  if (handSpend.calls) {
    appendLog(data, [{ hand: game.hand, text: `AI spend this hand: ${describeSpend(handSpend)}`, kind: "spend" }]);
  }
  return { game, spend: handSpend, reasons: handReasons(data) };
}

function countDealtIn(data: MatchData) {
  data.game.players.forEach((player, seat) => {
    if (player.cards.length && data.tally[seat]) {
      data.tally[seat].hands++;
    }
  });
}

/** The AIs' reasons for their moves in the current hand, from the log. */
function handReasons(data: MatchData): MoveReason[] {
  const { game } = data;
  return data.log.flatMap(({ hand, seat, line, why }) => {
    const isReason = hand === game.hand && why && line !== undefined && seat !== undefined;
    return isReason ? [{ line, name: game.players[seat].name, why }] : [];
  });
}

/** The finished hand as it goes into the account's history: the viewer's seat, each AI's model, the spend. */
export function historyRecord(data: MatchData, finished: FinishedHand): HandRecord {
  const record: HandRecord = { ...handRecord(finished.game, viewerSeat(data), finished.reasons), spend: finished.spend };
  record.table = data.kind === "tournament" ? "tournament" : "bots";
  record.players = record.players.map((player) => {
    const seat = data.seats[player.seat ?? -1];
    if (seat?.kind === "bot") {
      return { ...player, model: seat.agent.model };
    }
    if (seat?.kind === "strict") {
      return { ...player, model: seat.model };
    }
    return player;
  });
  return record;
}

// ---- the log ----

function appendLog(data: MatchData, entries: Omit<MatchLogEntry, "id">[]) {
  let id = data.log.at(-1)?.id ?? 0;
  data.log = [...data.log, ...entries.map((entry) => ({ ...entry, id: ++id }))].slice(-LOG_LIMIT);
}

/** Log the history lines a move added, with what the seat said and why, and its trouble (once per repeat). */
function logMove(data: MatchData, before: Game, seat: number, decision: Decision) {
  const { game } = data;
  const entries: Omit<MatchLogEntry, "id">[] = [];
  const lastErrorForSeat = data.log.findLast((entry) => entry.kind === "error" && entry.seat === seat)?.text;
  if (decision.error && lastErrorForSeat !== decision.error) {
    entries.push({ hand: game.hand, seat, text: decision.error, kind: "error" });
  }
  const firstNewLine = before.history.length;
  game.history.slice(firstNewLine).forEach((text, k) => {
    const entry: Omit<MatchLogEntry, "id"> = { hand: game.hand, text };
    if (k === 0) {
      entry.seat = seat; // the first new line is the action that seat just took
      entry.say = decision.say;
      if (decision.why) {
        entry.why = decision.why;
        entry.line = firstNewLine;
      }
    }
    entries.push(entry);
  });
  appendLog(data, entries);
}

// ---- what the browser sees ----

export type SeatInfo = { name: string; kind: MatchSeat["kind"]; provider?: Provider; model?: string };

export type SeatResult = { seat: number; place: number; name: string; chips: number; won: number; hands: number; tally: SeatTally; model?: string };

export type MatchView = {
  id: string;
  kind: MatchKind;
  status: MatchStatus;
  seats: SeatInfo[];
  game: Game; // never the deck; others' hole cards only with reveal on, or at showdown
  me: number; // the seat you watch from: yours or your agent's; -1 when you only watch
  humanSeat: number; // the seat you play yourself, -1 if none
  canPause: boolean;
  paused: string | null;
  turnElapsedMs: number;
  humanTurnMs: number;
  thinking: boolean; // a model is answering for the seat to act
  log: MatchLogEntry[];
  spend: { hand: Spend; match: Spend };
  rules: MatchRules;
  over: boolean;
  results: SeatResult[];
  createdAt?: string;
};

function seatInfo(seat: MatchSeat): SeatInfo {
  if (seat.kind === "bot") {
    return { name: seat.name, kind: seat.kind, provider: seat.agent.provider, model: seat.agent.model };
  }
  if (seat.kind === "strict") {
    return { name: seat.name, kind: seat.kind, provider: seat.provider, model: seat.model };
  }
  if (seat.kind === "agent") {
    return { name: seat.name, kind: seat.kind, provider: seat.provider };
  }
  return { name: seat.name, kind: seat.kind };
}

/** Reasons stay hidden while their hand is being played, so they can't tip off anyone watching or playing. */
function hideLiveReasons(log: MatchLogEntry[], game: Game): MatchLogEntry[] {
  if (game.street === "done") {
    return log;
  }
  return log.map((entry) => (entry.why && entry.hand === game.hand ? { ...entry, why: undefined } : entry));
}

export function matchView(id: string, status: MatchStatus, data: MatchData, now: number): MatchView {
  const me = viewerSeat(data);
  const game = data.rules.reveal ? { ...data.game, deck: [] } : viewFor(data.game, me);
  const lease = data.lease;
  return {
    id,
    kind: data.kind,
    status,
    seats: data.seats.map(seatInfo),
    game,
    me,
    humanSeat: data.seats.findIndex((seat) => seat.kind === "human"),
    canPause: canPause(data),
    paused: data.paused,
    turnElapsedMs: Math.max(0, now - data.turnAt),
    humanTurnMs: data.rules.humanTurnMs,
    thinking: !!lease && holdsTurn(data, lease) && lease.until > now,
    log: hideLiveReasons(data.log, data.game),
    spend: data.spend,
    rules: data.rules,
    over: isMatchOver(data),
    results: results(data),
  };
}

/** A match in a list: who played, how far it got, and the standings. */
export type MatchSummary = { id: string; status: MatchStatus; createdAt: string; hands: number; results: SeatResult[] };

/** Seats ranked: most chips first; among the busted, whoever lasted longer; then most hands won. */
export function results(data: MatchData): SeatResult[] {
  const rows = data.game.players.map((player, seat) => {
    const info = data.seats[seat] ? seatInfo(data.seats[seat]) : undefined;
    const tally = data.tally[seat] ?? emptyTally();
    return { seat, place: 0, name: player.name, chips: player.stack, won: tally.won, hands: tally.hands, tally, model: info?.model };
  });
  const lasted = (seat: number) => data.bustedAt[seat] ?? Infinity;
  rows.sort((a, b) => b.chips - a.chips || lasted(b.seat) - lasted(a.seat) || b.won - a.won);
  rows.forEach((row, index) => {
    const tiedWithPrevious = index > 0 && row.chips === rows[index - 1].chips && lasted(row.seat) === lasted(rows[index - 1].seat) && row.won === rows[index - 1].won;
    row.place = tiedWithPrevious ? rows[index - 1].place : index + 1;
  });
  return rows;
}
