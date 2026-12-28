// Guests: play at a friend table with just a name and an avatar, no account (Better Auth's anonymous plugin).
// A guest lasts a day, then is deleted; signing up or signing in before that keeps their seats (see lib/auth.ts).
import { prisma } from "./db";
import { GUEST_TTL_MS } from "./guest-rules";
import { standUpEverywhere } from "./tables";

const ONE_HOUR_MS = 3_600_000;
const DELETE_BATCH = 100;

// Anyone can start as a guest, so cap how many the whole server makes per hour (like hash accounts).
export const GUESTS_PER_HOUR = Number(process.env.GUESTS_PER_HOUR) || 60;

/** Whether the hourly cap on new guests is reached. */
export async function tooManyNewGuests(): Promise<boolean> {
  const madeLastHour = await prisma.user.count({ where: { isAnonymous: true, createdAt: { gte: new Date(Date.now() - ONE_HOUR_MS) } } });
  return madeLastHour >= GUESTS_PER_HOUR;
}

/**
 * Delete guests older than a day: first stand them up at their tables (their chips leave with them), then delete
 * the user, which deletes their sessions too. Runs whenever someone starts as a guest, and in the daily clean-up
 * (lib/cleanup.ts), a batch at a time. Returns how many it deleted.
 */
export async function deleteExpiredGuests(): Promise<number> {
  const expired = await prisma.user.findMany({
    where: { isAnonymous: true, createdAt: { lt: new Date(Date.now() - GUEST_TTL_MS) } },
    select: { id: true },
    take: DELETE_BATCH,
  });
  for (const { id } of expired) {
    await standUpEverywhere(id);
  }
  const { count } = await prisma.user.deleteMany({ where: { id: { in: expired.map(({ id }) => id) }, isAnonymous: true } });
  return count;
}
