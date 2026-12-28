// Server-only error monitoring with no outside account: every problem is one JSON line on the server's output
// (lib/monitor-rules.ts), and errors also go to ALERT_WEBHOOK_URL when it is set: a Slack or Discord incoming webhook,
// or anything that takes a JSON POST. Alerts are throttled per kind of event (and route), so a crash loop sends one a few minutes,
// not hundreds. A service like Sentry could be called from `report` below.
import { AlertThrottle, alertText, errorFields, logLine, type Fields, type Level } from "./monitor-rules";

const ALERT_EVERY_MS = (Number(process.env.ALERT_EVERY_MINUTES) || 10) * 60_000;
const ALERT_TIMEOUT_MS = 5000;
const throttle = new AlertThrottle(ALERT_EVERY_MS);

function write(level: Level, event: string, fields: Fields) {
  const line = logLine(level, event, fields);
  if (level === "error") {
    console.error(line);
  } else if (level === "warn") {
    console.warn(line);
  } else {
    console.log(line);
  }
}

async function alert(event: string, fields: Fields) {
  const url = process.env.ALERT_WEBHOOK_URL;
  if (!url) {
    return;
  }
  const kind = [event, fields.route ?? fields.path].filter(Boolean).join(" "); // a broken route doesn't hide another one
  const { send, suppressed } = throttle.take(kind, Date.now());
  if (!send) {
    return;
  }
  const text = alertText(event, fields, suppressed);
  try {
    // `text` is what Slack reads, `content` what Discord reads; other receivers get both and the event name.
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, content: text, event }),
      signal: AbortSignal.timeout(ALERT_TIMEOUT_MS),
    });
    if (!response.ok) {
      write("warn", "alert webhook refused", { status: response.status });
    }
  } catch (error) {
    write("warn", "alert webhook failed", errorFields(error)); // never throw from the error reporter
  }
}

/** Something broke that someone should look at: logged, and sent to the alert webhook. Never throws. */
export async function report(event: string, error: unknown, fields: Fields = {}): Promise<void> {
  const all = { ...fields, ...errorFields(error) };
  write("error", event, all);
  await alert(event, all);
}

/** Worth a line in the log but no alert, such as an AI provider refusing a player's key. */
export function warn(event: string, fields: Fields = {}) {
  write("warn", event, fields);
}

export function info(event: string, fields: Fields = {}) {
  write("info", event, fields);
}
