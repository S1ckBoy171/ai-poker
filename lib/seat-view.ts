// The Bots table runs in the browser. When your saved agent plays your seat there, the browser sends the hand as
// that seat sees it (`viewFor`) and the server runs the strict turn on it. This checks that hand before any model
// is called: a well-formed game, mid-hand, with the agent's seat to act. Other seats' cards and the deck are dropped
// whatever the browser sent, so nothing hidden ever reaches the model.
import { MAX_SEATS, MIN_SEATS } from "./config.ts";
import type { Card, Game, Player, Street } from "./poker.ts";

const BETTING_STREETS: Street[] = ["preflop", "flop", "turn", "river"];
const CARD = /^[2-9TJQKA][shdc]$/;
const MAX_NAME_LENGTH = 40;
const MAX_HISTORY_LINES = 300;
const MAX_HISTORY_LINE_LENGTH = 300;
const MAX_ID_LENGTH = 64;
const BOARD_SIZE: Record<string, number> = { preflop: 0, flop: 3, turn: 4, river: 5 };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

const isChips = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

const isCard = (value: unknown): value is Card => typeof value === "string" && CARD.test(value);

const isShortText = (value: unknown, max: number): value is string => typeof value === "string" && value.length <= max;

const isStreet = (value: unknown): value is Street => BETTING_STREETS.some((street) => street === value);

/** The hand ready for a strict turn, or null when anything about it is off. */
export function checkSeatView(raw: unknown): Game | null {
  if (!isRecord(raw) || !Array.isArray(raw.players) || !Array.isArray(raw.board) || !Array.isArray(raw.history)) {
    return null;
  }
  const rawPlayers: unknown[] = raw.players;
  const rawBoard: unknown[] = raw.board;
  const rawHistory: unknown[] = raw.history;
  const seatCount = rawPlayers.length;
  if (seatCount < MIN_SEATS || seatCount > MAX_SEATS) {
    return null;
  }
  const { turn, dealer, street } = raw;
  const isSeat = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0 && value < seatCount;
  if (!isSeat(turn) || !isSeat(dealer) || !isStreet(street)) {
    return null;
  }
  if (rawBoard.length !== BOARD_SIZE[street] || !rawBoard.every(isCard)) {
    return null;
  }
  const historyIsText = rawHistory.every((line) => isShortText(line, MAX_HISTORY_LINE_LENGTH));
  if (rawHistory.length > MAX_HISTORY_LINES || !historyIsText) {
    return null;
  }
  const numbers = [raw.currentBet, raw.minRaise, raw.sb, raw.bb, raw.hand];
  if (!numbers.every(isChips) || !isShortText(raw.id, MAX_ID_LENGTH)) {
    return null;
  }

  const players: Player[] = [];
  for (const [seat, rawPlayer] of rawPlayers.entries()) {
    const player = readPlayer(rawPlayer, seat === turn);
    if (!player) {
      return null;
    }
    players.push(player);
  }
  const toAct = players[turn];
  if (toAct.folded || toAct.allIn || toAct.stack === 0) {
    return null;
  }

  return {
    id: raw.id,
    players,
    deck: [],
    board: rawBoard,
    dealer,
    turn,
    street,
    currentBet: raw.currentBet as number,
    minRaise: raw.minRaise as number,
    sb: raw.sb as number,
    bb: raw.bb as number,
    hand: raw.hand as number,
    history: rawHistory,
    winners: [],
    swept: [],
  };
}

/** One seat. Only the seat to act keeps its hole cards; the others keep how many they hold, face down. */
function readPlayer(raw: unknown, toAct: boolean): Player | null {
  if (!isRecord(raw) || !isShortText(raw.name, MAX_NAME_LENGTH) || !Array.isArray(raw.cards)) {
    return null;
  }
  const rawCards: unknown[] = raw.cards;
  const chips = [raw.stack, raw.bet, raw.committed, raw.buyIn, raw.rebuys];
  const flags = [raw.folded, raw.allIn, raw.acted];
  if (!chips.every(isChips) || !flags.every((flag) => typeof flag === "boolean")) {
    return null;
  }
  const dealtIn = rawCards.length === 2;
  if (rawCards.length !== 0 && !dealtIn) {
    return null;
  }
  if (toAct && !(dealtIn && rawCards.every(isCard))) {
    return null;
  }
  const last = isShortText(raw.last, MAX_NAME_LENGTH) ? raw.last : undefined;
  return {
    name: raw.name,
    stack: raw.stack as number,
    bet: raw.bet as number,
    committed: raw.committed as number,
    cards: toAct ? (rawCards as Card[]) : rawCards.map(() => ""),
    folded: raw.folded as boolean,
    allIn: raw.allIn as boolean,
    acted: raw.acted as boolean,
    ...(last !== undefined && { last }),
    buyIn: raw.buyIn as number,
    rebuys: raw.rebuys as number,
    ...(raw.sittingOut === true && { sittingOut: true }),
  };
}
