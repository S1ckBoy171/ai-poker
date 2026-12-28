// Server-only: the daily clean-up. Deletes what nobody can use any more: guests past their day, friend tables and
// matches nobody has touched for a while, and expired sessions and verification rows. Runs in the server process
// (scheduled from instrumentation.ts), at most once at a time across processes (a Postgres advisory lock).
import { prisma } from "./db";
import { deleteExpiredGuests } from "./guests";

const DAY_MS = 86_400_000;
const LOCK_ID = 7_442_001; // any number unique to this job
export const TABLE_IDLE_DAYS = 7; // a friend table with no move, join or chat for a week
export const FINISHED_MATCH_DAYS = 7; // a finished or stopped match (its hands stay in the history)
export const ABANDONED_MATCH_DAYS = 30; // a match left running with nobody watching
const GUEST_BATCHES = 50; // deleteExpiredGuests takes 100 at a time

export type CleanupCounts = { guests: number; tables: number; matches: number; sessions: number; verifications: number };

const daysAgo = (days: number, now: number) => new Date(now - days * DAY_MS);

/** One clean-up run; null when another process holds the lock (it is running there). */
export async function cleanUp(now = Date.now()): Promise<CleanupCounts | null> {
  const [{ locked }] = await prisma.$queryRaw<{ locked: boolean }[]>`SELECT pg_try_advisory_lock(${LOCK_ID}) AS locked`;
  if (!locked) {
    return null;
  }
  try {
    let guests = 0;
    for (let batch = 0; batch < GUEST_BATCHES; batch++) {
      const deleted = await deleteExpiredGuests();
      guests += deleted;
      if (!deleted) {
        break;
      }
    }
    const tables = await prisma.table.deleteMany({ where: { updatedAt: { lt: daysAgo(TABLE_IDLE_DAYS, now) } } });
    const matches = await prisma.match.deleteMany({
      where: {
        OR: [
          { status: { in: ["finished", "stopped"] }, updatedAt: { lt: daysAgo(FINISHED_MATCH_DAYS, now) } },
          { updatedAt: { lt: daysAgo(ABANDONED_MATCH_DAYS, now) } },
        ],
      },
    });
    const sessions = await prisma.session.deleteMany({ where: { expiresAt: { lt: new Date(now) } } });
    const verifications = await prisma.verification.deleteMany({ where: { expiresAt: { lt: new Date(now) } } });
    return { guests, tables: tables.count, matches: matches.count, sessions: sessions.count, verifications: verifications.count };
  } finally {
    await prisma.$queryRaw`SELECT pg_advisory_unlock(${LOCK_ID})`;
  }
}

/**
 * Run the clean-up a minute after the server starts, then every CLEANUP_EVERY_HOURS (default 24; "off" for never).
 * Failures are logged and the next run tries again.
 */
export function scheduleCleanup() {
  const setting = process.env.CLEANUP_EVERY_HOURS?.trim().toLowerCase();
  if (setting === "off" || setting === "0") {
    return;
  }
  const everyMs = (Number(setting) || 24) * 3_600_000;
  const run = () =>
    cleanUp()
      .then((counts) => counts && console.log(JSON.stringify({ time: new Date().toISOString(), level: "info", event: "cleanup", ...counts })))
      .catch((error) => console.error("cleanup failed:", error));
  setTimeout(run, 60_000).unref();
  setInterval(run, everyMs).unref();
}
