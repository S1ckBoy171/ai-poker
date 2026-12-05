// Tokens and estimated dollars spent on AI turns: per call, added up per hand and per match. Shared by server and browser.
import type { Provider } from "./config.ts";

/** What one model call used, as the provider reported it. `reportedCost` is the provider's own price, in USD (OpenRouter). */
export type TokenUsage = { inputTokens: number; outputTokens: number; reportedCost?: number };

/** One AI turn's usage as the table sees it; `cost` is in USD, or null when the model's price isn't known. */
export type Usage = { inputTokens: number; outputTokens: number; cost: number | null };

/** Usage added up over several calls. `unpriced` counts the calls whose cost is missing from `cost`. */
export type Spend = { calls: number; inputTokens: number; outputTokens: number; cost: number; unpriced: number };

export const NO_SPEND: Spend = { calls: 0, inputTokens: 0, outputTokens: 0, cost: 0, unpriced: 0 };

/**
 * List prices in USD per million tokens, [input, output], for the models the settings offer by default.
 * Anthropic: Anthropic's API prices (2026-11). OpenAI: published API prices (2026-11). OpenRouter reports each call's
 * cost itself, so it needs no entry. Reasoning ("thinking") tokens are billed as output and counted there.
 */
export const PRICES: Record<string, [number, number]> = {
  "claude-fable-5-2": [8, 40],
  "claude-fable-5-1": [10, 50],
  "claude-fable-5": [10, 50],
  "claude-opus-5-5": [4, 20],
  "claude-opus-5": [5, 25],
  "claude-opus-4-8": [5, 25],
  "claude-opus-4-7": [5, 25],
  "claude-opus-4-6": [5, 25],
  "claude-sonnet-5-5": [2, 10],
  "claude-sonnet-5": [2, 10],
  "claude-sonnet-4-6": [3, 15],
  "claude-haiku-5-5": [0.1, 0.5],
  "claude-haiku-4-5": [1, 5],
  "gpt-6.1-sol": [2, 10],
  "gpt-6-sol": [2, 10],
  "gpt-6-luna": [0.1, 0.5],
  "gpt-6-astra": [10, 50],
};

/** The price row for a model id; a dated id such as "claude-haiku-4-5-20251001" uses its family's row. */
function priceOf(model: string): [number, number] | undefined {
  let best = "";
  for (const id of Object.keys(PRICES)) {
    const matches = model === id || model.startsWith(`${id}-`);
    if (matches && id.length > best.length) {
      best = id;
    }
  }
  return best ? PRICES[best] : undefined;
}

/** A call's estimated cost in USD: the provider's own figure when it gave one, else list price; null when unknown. */
export function estimateCost(provider: Provider, model: string, usage: TokenUsage): number | null {
  if (typeof usage.reportedCost === "number" && Number.isFinite(usage.reportedCost)) {
    return usage.reportedCost;
  }
  if (provider === "openrouter") {
    return null; // OpenRouter prices change per route; without its figure, don't guess
  }
  const price = priceOf(model);
  if (!price) {
    return null;
  }
  return (usage.inputTokens * price[0] + usage.outputTokens * price[1]) / 1_000_000;
}

/** `spend` with one more call added. */
export function addSpend(spend: Spend, usage: Usage): Spend {
  return {
    calls: spend.calls + 1,
    inputTokens: spend.inputTokens + usage.inputTokens,
    outputTokens: spend.outputTokens + usage.outputTokens,
    cost: spend.cost + (usage.cost ?? 0),
    unpriced: spend.unpriced + (usage.cost === null ? 1 : 0),
  };
}

/** Several spends added up, for example every hand of a game. */
export function sumSpend(spends: Spend[]): Spend {
  return spends.reduce(
    (total, spend) => ({
      calls: total.calls + spend.calls,
      inputTokens: total.inputTokens + spend.inputTokens,
      outputTokens: total.outputTokens + spend.outputTokens,
      cost: total.cost + spend.cost,
      unpriced: total.unpriced + spend.unpriced,
    }),
    NO_SPEND,
  );
}

/** True for a value shaped like a Spend, such as one read back from a saved hand. */
export function isSpend(value: unknown): value is Spend {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const fields = ["calls", "inputTokens", "outputTokens", "cost", "unpriced"] as const;
  return fields.every((field) => {
    const n = (value as Record<string, unknown>)[field];
    return typeof n === "number" && Number.isFinite(n) && n >= 0;
  });
}

/** 950 -> "950", 12_345 -> "12.3k", 2_500_000 -> "2.5M". */
export function formatTokens(n: number): string {
  if (n < 1000) {
    return String(n);
  }
  if (n < 1_000_000) {
    return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  }
  return `${(n / 1_000_000).toFixed(1)}M`;
}

/** "~$0.42"; small amounts keep enough digits to read ("~$0.0031"), and nothing at all is "$0". */
export function formatCost(usd: number): string {
  if (usd === 0) {
    return "$0";
  }
  if (usd < 0.0001) {
    return "<$0.0001";
  }
  if (usd < 0.01) {
    return `~$${usd.toPrecision(2)}`;
  }
  return `~$${usd.toFixed(2)}`;
}

/** The cost alone ("~$0.42"), or "cost unknown" when no call in it had a price. */
export function spendCost(spend: Spend): string {
  return spend.unpriced < spend.calls ? formatCost(spend.cost) : "cost unknown";
}

/** "~$0.0042 · 3.1k tokens in, 240 out", plus how many calls have no price ("2 calls unpriced"). */
export function describeSpend(spend: Spend): string {
  const parts = [`${formatTokens(spend.inputTokens)} tokens in, ${formatTokens(spend.outputTokens)} out`];
  if (spend.unpriced) {
    parts.push(`${spend.unpriced} ${spend.unpriced === 1 ? "call" : "calls"} unpriced`);
  }
  return [spendCost(spend), ...parts].join(" · ");
}
