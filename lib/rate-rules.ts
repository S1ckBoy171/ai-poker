// Per-account request limits for the app's own routes, with no database (see lib/rate-limit.ts for the counters).
// Sign-up and sign-in have their own per-address limits in lib/auth.ts. The numbers leave normal play far below them.

export type RateRule = { max: number; windowSeconds: number; what: string };

export const RATE_RULES = {
  newMatch: { max: 30, windowSeconds: 3600, what: "new matches" },
  matchCommand: { max: 120, windowSeconds: 60, what: "match moves" },
  matchStep: { max: 300, windowSeconds: 60, what: "match updates" },
  newTable: { max: 20, windowSeconds: 3600, what: "new friend tables" },
  tableAction: { max: 120, windowSeconds: 60, what: "table actions" },
  tableChat: { max: 20, windowSeconds: 60, what: "chat messages and reactions" },
  agentTest: { max: 30, windowSeconds: 3600, what: "agent tests" },
  modelLookup: { max: 30, windowSeconds: 600, what: "model checks" },
  agentEdit: { max: 60, windowSeconds: 600, what: "agent changes" },
  settings: { max: 60, windowSeconds: 600, what: "settings changes" },
} satisfies Record<string, RateRule>;

export type RateRuleName = keyof typeof RATE_RULES;

/** "1 minute", "10 minutes", "1 hour". */
export function describeWindow(seconds: number): string {
  if (seconds % 3600 === 0) {
    const hours = seconds / 3600;
    return hours === 1 ? "hour" : `${hours} hours`;
  }
  const minutes = Math.max(1, Math.round(seconds / 60));
  return minutes === 1 ? "minute" : `${minutes} minutes`;
}

export function limitMessage(rule: RateRule, retryAfterSeconds: number): string {
  const wait = retryAfterSeconds < 60 ? `${retryAfterSeconds} s` : `${Math.ceil(retryAfterSeconds / 60)} min`;
  return `Too many ${rule.what}: the limit is ${rule.max} per ${describeWindow(rule.windowSeconds)}. Try again in ${wait}.`;
}
