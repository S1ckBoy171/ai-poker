// Step-by-step replay of a saved hand (app/history): the table after each blind, action and new street. Pure, no DB.
import type { Card, HandAction, HandRecord, MoveReason, Street } from "./poker.ts";

export type ReplaySeat = {
  name: string;
  stack: number;
  bet: number; // in front of them this street
  cards: Card[]; // "" = face down
  folded: boolean;
  allIn: boolean;
  last?: string; // what they last did this street
  you: boolean;
  won?: number; // final step only
};

export type ReplayStep = {
  street: Exclude<Street, "done"> | "showdown";
  caption: string;
  board: Card[];
  pot: number; // chips already gathered from earlier streets
  seats: ReplaySeat[];
  actor?: number; // index into seats of who just acted
  reason?: string; // the actor's own reason for the move, when it gave one
};

const STREET_CARDS = { preflop: 0, flop: 3, turn: 4, river: 5 } as const;
const STREETS = ["preflop", "flop", "turn", "river"] as const;

function describeAction(step: HandAction): string {
  const words = {
    "small blind": `posts small blind ${step.added}`,
    "big blind": `posts big blind ${step.added}`,
    fold: "folds",
    check: "checks",
    call: `calls ${step.added}`,
    bet: `bets ${step.to}`,
    raise: `raises to ${step.to}`,
  }[step.type];
  return step.allIn ? `${words} (all-in)` : words;
}

const LAST_LABEL = { "small blind": "SB", "big blind": "BB", fold: "Fold", check: "Check", call: "Call", bet: "Bet", raise: "Raise" };

/**
 * Each action's reason, by its index in `actions`. Reasons are saved against lines of `history`, which holds one line
 * per blind and action, in the same order as `actions`, plus a line for each street dealt between them (showdown and
 * result lines only come after the last action). A reason is used only if it was given by the player who acted.
 */
function reasonsByAction(actions: HandAction[], history: string[], reasons: MoveReason[], names: string[]): Map<number, string> {
  const byLine = new Map(reasons.filter((reason) => typeof reason?.why === "string" && reason.why).map((reason) => [reason.line, reason]));
  const found = new Map<number, string>();
  if (!byLine.size || !Array.isArray(history)) {
    return found;
  }
  let line = 0;
  let street: (typeof STREETS)[number] = "preflop";
  actions.forEach((step, index) => {
    while (STREETS.indexOf(step.street) > STREETS.indexOf(street)) {
      street = STREETS[STREETS.indexOf(street) + 1];
      line++; // the line that dealt this street
    }
    const reason = byLine.get(line);
    if (reason && reason.name === names[index]) {
      found.set(index, reason.why);
    }
    line++;
  });
  return found;
}

/**
 * Every step of the hand, from the deal to the result; null for hands saved before replays existed. Your own cards
 * show from the deal, everyone else's only at the showdown, and only if they were shown then.
 */
export function replaySteps(hand: HandRecord): ReplayStep[] | null {
  const { actions, players, board } = hand;
  if (!Array.isArray(actions) || !actions.length || !players.every((player) => typeof player.seat === "number")) {
    return null;
  }
  const bySeat = new Map(players.map((player, index) => [player.seat!, index]));
  if (!actions.every((step) => bySeat.has(step.seat))) {
    return null;
  }

  const reasons = reasonsByAction(
    actions,
    hand.history,
    Array.isArray(hand.reasons) ? hand.reasons : [],
    actions.map((step) => players[bySeat.get(step.seat)!].name),
  );

  const seats: ReplaySeat[] = players.map((player) => ({
    name: player.name,
    stack: player.stack - player.delta, // what they started the hand with
    bet: 0,
    cards: player.you ? player.cards : ["", ""],
    folded: false,
    allIn: false,
    you: !!player.you,
  }));
  let pot = 0;
  let street = "preflop" as (typeof STREETS)[number]; // widened: the steps below move it on
  const steps: ReplayStep[] = [];
  const snapshot = (caption: string, extra: Partial<ReplayStep> = {}) =>
    steps.push({ street, caption, board: board.slice(0, STREET_CARDS[street]), pot, seats: structuredClone(seats), ...extra });

  const gatherBets = () => {
    for (const seat of seats) {
      pot += seat.bet;
      seat.bet = 0;
      if (!seat.folded) {
        seat.last = undefined;
      }
    }
  };
  const dealStreet = (next: (typeof STREETS)[number]) => {
    gatherBets();
    street = next;
    const shown = board.slice(0, STREET_CARDS[next]);
    const newCards = next === "flop" ? shown.join(" ") : shown.at(-1);
    snapshot(`${next[0].toUpperCase()}${next.slice(1)}: ${newCards}`);
  };

  snapshot(`Hand #${hand.number}: cards dealt`);
  actions.forEach((step, actionIndex) => {
    while (STREETS.indexOf(step.street) > STREETS.indexOf(street)) {
      dealStreet(STREETS[STREETS.indexOf(street) + 1]);
    }
    const index = bySeat.get(step.seat)!;
    const seat = seats[index];
    seat.stack -= step.added;
    seat.bet = step.to;
    seat.folded ||= step.type === "fold";
    seat.allIn = step.allIn;
    seat.last = step.allIn ? "All-in" : LAST_LABEL[step.type];
    const reason = reasons.get(actionIndex);
    snapshot(`${seat.name} ${describeAction(step)}`, { actor: index, ...(reason && { reason }) });
  });
  // Everyone all-in (or one player left able to bet): the rest of the board is run out.
  while (street !== "river" && board.length > STREET_CARDS[street]) {
    dealStreet(STREETS[STREETS.indexOf(street) + 1]);
  }

  gatherBets();
  const wonByName = new Map<string, number>();
  for (const winner of hand.winners) {
    wonByName.set(winner.name, (wonByName.get(winner.name) ?? 0) + winner.amount);
  }
  players.forEach((player, index) => {
    const seat = seats[index];
    seat.stack = player.stack;
    if (player.cards.length) {
      seat.cards = player.cards;
    }
    const won = wonByName.get(player.name);
    if (won) {
      seat.won = won;
    }
  });
  pot = 0;
  const result = hand.winners.map((winner) => `${winner.name} wins ${winner.amount.toLocaleString("en")}${winner.hand ? ` with ${winner.hand}` : ""}`);
  snapshot(result.join(", ") || "Hand over", { street: "showdown", board });
  return steps;
}
