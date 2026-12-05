// Chat and emoji reactions at friend tables, with no database: what may be said, what is kept, and what each seat
// shows over its head. lib/tables.ts stores the result in the table's data, next to the game.
import { seatOf, type TableData } from "./table-rules.ts";

export const CHAT_KEEP = 50; // messages kept per table; older ones drop off
export const CHAT_MAX_LENGTH = 200; // characters per message
export const CHAT_GAP_MS = 700; // one message or reaction per account this often, so nobody floods the table
export const BUBBLE_MS = 5_000; // how long a message or reaction shows over the sender's seat
export const REACTIONS = ["👍", "👏", "😂", "😮", "😬", "😡", "🔥", "🍀"] as const;

export type Reaction = (typeof REACTIONS)[number];

/** One thing said at the table, as stored. A reaction only shows as a bubble and is dropped once it has faded. */
export type ChatLine = { id: number; userId: string; name: string; text: string; at: number; reaction?: true };

/** A message as players see it: no account id, and the seat it came from (-1 once they've left). */
export type ChatMessage = { id: number; name: string; seat: number; text: string };
export type ChatBubble = { seat: number; text: string; id: number };
/** Why a message wasn't added, with the HTTP status to answer with. */
export type ChatProblem = { status: number; message: string };

export const isReaction = (emoji: unknown): emoji is Reaction => REACTIONS.includes(emoji as Reaction);

/** Trim, fold runs of whitespace (newlines included) into one space, drop control characters, cap the length. */
export const cleanMessage = (text: unknown) =>
  String(text ?? "")
    .replace(/[\p{Cc}\p{Cf}]/gu, (char) => (/\s/.test(char) ? " " : ""))
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, CHAT_MAX_LENGTH);

/**
 * Add a message (or a reaction) from this account. Returns why it can't be added, or null once it is.
 * Only seated players talk; messages past CHAT_KEEP and reactions that have faded are dropped.
 */
export function say(table: TableData, userId: string, text: string, now: number, reaction = false): ChatProblem | null {
  const seat = table.seats[seatOf(table, userId)];
  if (!seat) {
    return { status: 403, message: "Take a seat to chat." };
  }
  if (!text) {
    return { status: 400, message: reaction ? "Pick a reaction." : "Type a message." };
  }
  const chat = table.chat ?? [];
  const last = chat.findLast((line) => line.userId === userId);
  if (last && now - last.at < CHAT_GAP_MS) {
    return { status: 429, message: "Slow down a little." };
  }
  const id = (chat.at(-1)?.id ?? 0) + 1;
  const line: ChatLine = { id, userId, name: seat.name, text, at: now, ...(reaction && { reaction: true }) };
  const kept = [...chat, line].filter((entry) => !entry.reaction || now - entry.at < BUBBLE_MS);
  const messages = kept.filter((entry) => !entry.reaction);
  const oldestKept = messages.at(-CHAT_KEEP)?.id ?? 0;
  table.chat = kept.filter((entry) => entry.reaction || entry.id >= oldestKept);
  return null;
}

/** The chat for a seated player: every kept message, and the newest message or reaction over each seat for a moment. */
export function chatViewFor(table: TableData, now: number): { chat: ChatMessage[]; bubbles: ChatBubble[] } {
  const lines = table.chat ?? [];
  const seatFor = (line: ChatLine) => seatOf(table, line.userId);
  const chat = lines.filter((line) => !line.reaction).map((line) => ({ id: line.id, name: line.name, seat: seatFor(line), text: line.text }));
  const newestPerSeat = new Map<number, ChatBubble>();
  for (const line of lines) {
    const seat = seatFor(line);
    if (seat >= 0 && now - line.at < BUBBLE_MS) {
      newestPerSeat.set(seat, { seat, text: line.text, id: line.id });
    }
  }
  return { chat, bubbles: [...newestPerSeat.values()] };
}
