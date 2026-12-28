// Error monitoring with no outside service: the shape of a log line and when to send an alert. No I/O here;
// lib/monitor.ts writes the lines and posts the alerts.

export type Level = "error" | "warn" | "info";
export type Fields = Record<string, unknown>;

// Never put these in a log line or an alert, whatever a caller passes.
const SECRET_FIELD = /key|secret|token|password|cookie|authorization/i;
const MAX_STACK_LINES = 12;

/** An error as plain fields: name, message, status (provider errors), digest (Next) and the top of the stack. */
export function errorFields(error: unknown): Fields {
  if (!(error instanceof Error)) {
    return { error: String(error) };
  }
  const extra = error as Error & { status?: unknown; digest?: unknown; code?: unknown };
  return {
    error: error.message,
    errorName: error.name,
    ...(typeof extra.status === "number" ? { status: extra.status } : {}),
    ...(typeof extra.digest === "string" ? { digest: extra.digest } : {}),
    ...(typeof extra.code === "string" ? { code: extra.code } : {}),
    ...(error.stack ? { stack: error.stack.split("\n").slice(0, MAX_STACK_LINES).join("\n") } : {}),
  };
}

/** Fields with anything secret-looking dropped and long strings cut, so a log line can't leak a key. */
export function safeFields(fields: Fields): Fields {
  return Object.fromEntries(
    Object.entries(fields)
      .filter(([name, value]) => !SECRET_FIELD.test(name) && value !== undefined)
      .map(([name, value]) => [name, typeof value === "string" && name !== "stack" ? value.slice(0, 500) : value]),
  );
}

/** One JSON line: easy to grep, and any log service can parse it. */
export function logLine(level: Level, event: string, fields: Fields, now = new Date()): string {
  return JSON.stringify({ time: now.toISOString(), level, event, ...safeFields(fields) });
}

/** The alert text for a chat webhook. */
export function alertText(event: string, fields: Fields, suppressed: number): string {
  const { error, path, digest, status } = safeFields(fields);
  const parts = [`🚨 Agent Hold'em: ${event}`];
  if (error) {
    parts.push(String(error));
  }
  const where = [path && `at ${path}`, status && `status ${status}`, digest && `digest ${digest}`].filter(Boolean).join(", ");
  if (where) {
    parts.push(`(${where})`);
  }
  if (suppressed) {
    parts.push(`+${suppressed} more like it since the last alert`);
  }
  return parts.join(" ");
}

/**
 * At most one alert per kind of event every `everyMs`; the ones held back are counted into the next.
 * `take` says whether to send now and how many were held back since the last one sent.
 */
export class AlertThrottle {
  private last = new Map<string, { at: number; held: number }>();
  private everyMs: number;

  constructor(everyMs: number) {
    this.everyMs = everyMs;
  }

  take(kind: string, now: number): { send: boolean; suppressed: number } {
    const entry = this.last.get(kind);
    if (entry && now - entry.at < this.everyMs) {
      entry.held++;
      return { send: false, suppressed: 0 };
    }
    this.last.set(kind, { at: now, held: 0 });
    return { send: true, suppressed: entry?.held ?? 0 };
  }
}
