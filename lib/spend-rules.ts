// The daily AI spend cap's rules, with no database (see lib/spend-cap.ts for the stored totals).
import type { Provider } from "./config.ts";
import { estimateCost, formatCost, PRICES, type TokenUsage } from "./usage.ts";

export const DEFAULT_DAILY_CAP_USD = 5;

/** An account's AI spend today (UTC). `cap` is null when the server has no cap. */
export type SpendToday = { cost: number; calls: number; cap: number | null };

/**
 * The cap from DAILY_SPEND_CAP_USD: a dollar amount per account per UTC day. "0" or "off" turns it off (Infinity);
 * unset or unreadable means the default.
 */
export function parseDailyCap(value: string | undefined): number {
  const text = value?.trim().toLowerCase() ?? "";
  if (text === "off" || text === "0") {
    return Infinity;
  }
  const cap = Number(text);
  return text && Number.isFinite(cap) && cap > 0 ? cap : DEFAULT_DAILY_CAP_USD;
}

// The dearest list price, for calls whose model has no known price: the cap would rather stop early than late.
const TOP_PRICE = Object.values(PRICES).reduce(([inMax, outMax], [input, output]) => [Math.max(inMax, input), Math.max(outMax, output)], [0, 0]);

/** What a call counts against the cap: its estimated cost, or at the top list price when its price isn't known. */
export function capCost(provider: Provider, model: string, usage: TokenUsage): number {
  return estimateCost(provider, model, usage) ?? (usage.inputTokens * TOP_PRICE[0] + usage.outputTokens * TOP_PRICE[1]) / 1_000_000;
}

/** Today's date in UTC, the day the cap counts. */
export const utcDay = (now = new Date()) => new Date(now.toISOString().slice(0, 10));

/** Hours and minutes until the cap resets at midnight UTC, for messages: "5 h 12 min". */
export function untilReset(now = new Date()): string {
  const midnight = utcDay(now).getTime() + 86_400_000;
  const minutes = Math.max(1, Math.ceil((midnight - now.getTime()) / 60_000));
  const hours = Math.floor(minutes / 60);
  return hours ? `${hours} h ${minutes % 60} min` : `${minutes} min`;
}

export function capMessage(cap: number, now = new Date()): string {
  return `Daily AI spend cap of ${formatCost(cap).replace("~", "")} reached for this account. It resets in ${untilReset(now)} (midnight UTC).`;
}

/** Thrown before a model call once the account is at its cap; the strict turn ends on it instead of retrying. */
export class SpendCapError extends Error {
  constructor(cap: number) {
    super(capMessage(cap));
    this.name = "SpendCapError";
  }
}
