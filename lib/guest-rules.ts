// Guest rules that need no database (see lib/guests.ts): who is a guest, and when their day is up.

export const GUEST_DOMAIN = "guest.invalid"; // guests' made-up emails: temp-<id>@guest.invalid (.invalid is never a real mailbox)
export const GUEST_TTL_MS = 24 * 3_600_000; // a guest lasts a day

type MaybeGuest = { isAnonymous?: boolean | null; createdAt: Date | string };

export const isGuest = (user: MaybeGuest) => Boolean(user.isAnonymous);

/** A guest a day old or more: no longer let in, and deleted at the next clean-up. */
export const isExpiredGuest = (user: MaybeGuest, now = Date.now()) => isGuest(user) && now - new Date(user.createdAt).getTime() >= GUEST_TTL_MS;
