// Server-only: each account's AI spend per UTC day, and the cap on it (DAILY_SPEND_CAP_USD, default $5, "off" for none).
// Every paid call on an account's keys goes through here: Bots table seats, saved agents, tournaments, Test and the
// model check. The cap is checked before a call and the call's cost is added after, so the last call can go a little over.
import type { Provider } from "./config";
import { prisma } from "./db";
import { capCost, parseDailyCap, SpendCapError, utcDay, type SpendToday } from "./spend-rules";
import type { TokenUsage } from "./usage";
import { report } from "./monitor";

export const DAILY_CAP_USD = parseDailyCap(process.env.DAILY_SPEND_CAP_USD);

export async function spendToday(userId: string): Promise<SpendToday> {
  const row = await prisma.aiSpend.findUnique({ where: { userId_day: { userId, day: utcDay() } } });
  return { cost: row?.cost ?? 0, calls: row?.calls ?? 0, cap: Number.isFinite(DAILY_CAP_USD) ? DAILY_CAP_USD : null };
}

/** True once the account has spent its cap today. */
export async function capReached(userId: string): Promise<boolean> {
  if (!Number.isFinite(DAILY_CAP_USD)) {
    return false;
  }
  return (await spendToday(userId)).cost >= DAILY_CAP_USD;
}

/** Throws SpendCapError once the account has spent its cap today. */
export async function checkSpendCap(userId: string): Promise<void> {
  if (await capReached(userId)) {
    throw new SpendCapError(DAILY_CAP_USD);
  }
}

/** Add one call to today's total. Never throws: a failed write must not lose the move the call paid for. */
export async function recordSpend(userId: string, provider: Provider, model: string, usage: TokenUsage): Promise<void> {
  const cost = capCost(provider, model, usage);
  const day = utcDay().toISOString().slice(0, 10);
  try {
    // One statement, so two calls finishing at once on a new day can't both try to create the row.
    await prisma.$executeRaw`
      INSERT INTO ai_spend (user_id, day, cost, calls, input_tokens, output_tokens)
      VALUES (${userId}, ${day}::date, ${cost}, 1, ${usage.inputTokens}, ${usage.outputTokens})
      ON CONFLICT (user_id, day) DO UPDATE SET
        cost = ai_spend.cost + EXCLUDED.cost,
        calls = ai_spend.calls + 1,
        input_tokens = ai_spend.input_tokens + EXCLUDED.input_tokens,
        output_tokens = ai_spend.output_tokens + EXCLUDED.output_tokens`;
  } catch (error) {
    void report("could not record AI spend", error);
  }
}
