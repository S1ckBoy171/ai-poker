import { anonymousClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";

// talks to /api/auth on whatever address the page was opened at; anonymousClient adds guest sign-in (lib/guests.ts)
export const authClient = createAuthClient({ plugins: [anonymousClient()] });
