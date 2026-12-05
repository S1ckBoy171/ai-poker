// Seat avatars: one emoji per player, so people with similar names can tell each other apart. Shared by pages and server.

export const AVATARS = ["🦊", "🐼", "🐸", "🦁", "🐙", "🦉", "🐯", "🐨", "🦄", "🐳", "🐵", "🐧"] as const;

/** A known avatar, or "" for anything else (the table then shows initials). */
export const cleanAvatar = (avatar: unknown): string => ((AVATARS as readonly unknown[]).includes(avatar) ? (avatar as string) : "");

/** The first avatar nobody at the table has yet (the first one if all are taken). */
export const freeAvatar = (taken: readonly string[]) => AVATARS.find((avatar) => !taken.includes(avatar)) ?? AVATARS[0];
