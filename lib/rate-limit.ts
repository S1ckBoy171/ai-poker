// Server-only: per-account request limits (rules in lib/rate-rules.ts), counted in Postgres so they hold across
// restarts and across several app processes. One fixed window per account and rule.
import { prisma } from "./db";
import { limitMessage, RATE_RULES, type RateRuleName } from "./rate-rules";
import { report } from "./monitor";

/**
 * Count one request against the rule. Returns the 429 response to send when the account is over the limit, or null to
 * go ahead. A database error lets the request through: the limits are a guard, not something to fail closed on.
 */
export async function rateLimit(userId: string, name: RateRuleName): Promise<Response | null> {
  const rule = RATE_RULES[name];
  try {
    const [row] = await prisma.$queryRaw<{ count: number; reset_at: Date }[]>`
      INSERT INTO app_rate_limits (key, count, reset_at)
      VALUES (${`${name}:${userId}`}, 1, now() + make_interval(secs => ${rule.windowSeconds}::double precision))
      ON CONFLICT (key) DO UPDATE SET
        count = CASE WHEN app_rate_limits.reset_at <= now() THEN 1 ELSE app_rate_limits.count + 1 END,
        reset_at = CASE WHEN app_rate_limits.reset_at <= now() THEN EXCLUDED.reset_at ELSE app_rate_limits.reset_at END
      RETURNING count, reset_at`;
    if (!row || row.count <= rule.max) {
      return null;
    }
    const retryAfter = Math.max(1, Math.ceil((row.reset_at.getTime() - Date.now()) / 1000));
    return Response.json({ error: limitMessage(rule, retryAfter) }, { status: 429, headers: { "Retry-After": String(retryAfter) } });
  } catch (error) {
    void report("rate limit check failed", error); // fail open: the request goes through
    return null;
  }
}
