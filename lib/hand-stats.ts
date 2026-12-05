// Per-player stats over saved hands (app/history): VPIP, how often they won the pot, and chips won. Pure, no DB.
import type { HandPlayer, HandRecord } from "./poker.ts";

export type PlayerStats = {
  key: string;
  label: string; // "You", a model id, or a player's name
  kind: "you" | "model" | "player";
  hands: number;
  vpip: number; // hands where they put chips in preflop by choice (a call, bet or raise; blinds don't count)
  won: number; // hands where they won some or all of the pot
  net: number; // chips won minus chips put in
  bbPer100?: number; // net in big blinds per 100 hands, over the hands that saved their big blind
};

const VOLUNTARY = new Set(["call", "bet", "raise"]);

/** Who a row belongs to: you, the bot's model, or else the seat's name (friends, and bots saved before models were). */
function rowFor(player: HandPlayer, hand: HandRecord): Pick<PlayerStats, "key" | "label" | "kind"> {
  // Before seats were marked, you were the seat named "Human" at a bot match.
  const isYou = player.you ?? (hand.table !== "friends" && !player.model && player.name === "Human");
  if (isYou) {
    return { key: "you", label: "You", kind: "you" };
  }
  if (player.model) {
    return { key: `model:${player.model}`, label: player.model, kind: "model" };
  }
  return { key: `name:${player.name}`, label: player.name, kind: "player" };
}

/** Did they call, bet or raise preflop? From the saved actions, or for older hands from the text log. */
function playedVoluntarily(player: HandPlayer, hand: HandRecord): boolean {
  if (Array.isArray(hand.actions) && typeof player.seat === "number") {
    return hand.actions.some((step) => step.seat === player.seat && step.street === "preflop" && VOLUNTARY.has(step.type));
  }
  const prefix = `preflop: ${player.name} `;
  return hand.history.some((line) => typeof line === "string" && line.startsWith(prefix) && /^(calls|bets|raises to) /.test(line.slice(prefix.length)));
}

const isPlayer = (player: unknown): player is HandPlayer =>
  !!player && typeof (player as HandPlayer).name === "string" && Number.isFinite((player as HandPlayer).delta);

/** One row per player (you, each model, each friend), most hands first. */
export function playerStats(hands: HandRecord[]): PlayerStats[] {
  const rows = new Map<string, PlayerStats & { bbSum: number; bbHands: number }>();
  for (const hand of hands) {
    if (!Array.isArray(hand.players) || !Array.isArray(hand.winners) || !Array.isArray(hand.history)) {
      continue;
    }
    const winners = new Set(hand.winners.filter((winner) => winner.amount > 0).map((winner) => winner.name));
    for (const player of hand.players.filter(isPlayer)) {
      const who = rowFor(player, hand);
      const row = rows.get(who.key) ?? { ...who, hands: 0, vpip: 0, won: 0, net: 0, bbSum: 0, bbHands: 0 };
      row.hands++;
      row.vpip += playedVoluntarily(player, hand) ? 1 : 0;
      row.won += winners.has(player.name) ? 1 : 0;
      row.net += player.delta;
      if (typeof hand.bb === "number" && hand.bb > 0) {
        row.bbSum += player.delta / hand.bb;
        row.bbHands++;
      }
      rows.set(who.key, row);
    }
  }
  return [...rows.values()]
    .map(({ bbSum, bbHands, ...row }) => (bbHands ? { ...row, bbPer100: (bbSum / bbHands) * 100 } : row))
    .sort((a, b) => b.hands - a.hands || a.label.localeCompare(b.label));
}
