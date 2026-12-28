# Agent Hold'em

No-limit Texas Hold'em against AI agents (Anthropic, OpenAI, OpenRouter) or with friends. Next.js 16, Postgres, Prisma ORM 7.

```bash
docker compose up -d       # Postgres on localhost:5432
cp .env.example .env       # then set BETTER_AUTH_SECRET and KEY_ENCRYPTION_KEY (openssl rand -base64 32 each)
npm install                # also runs prisma generate
npx prisma migrate deploy  # create tables
npm run dev                # http://localhost:3000
npm test                   # poker engine checks
npm run typecheck          # route types + tsc
npm run test:api           # API tests against a running server (npm run build && npm start)
npm run test:e2e           # browser tests (Playwright) against a running server; first: npx playwright install chromium
```

GitHub Actions (`.github/workflows/ci.yml`) runs lint, typecheck, `npm test`, `npm run build`, the API tests and the browser tests (`e2e/`: sign up, a hand at the Bots table on desktop and phone, two friends at a friend table, every home tab) against a fresh Postgres on every pull request and every push to `main`. A failed browser run keeps its report and traces as a build artifact.

Everything needs an account (see Accounts), except playing at a friend table as a guest. The server listens on 127.0.0.1 only, and the API routes that spend your keys or change settings also accept requests only from the app's own page.

**Monitoring.** Server errors (any page or API route that throws, failed hand saves, unhandled rejections, crashes) are logged as one JSON line each with `"level":"error"`, and failed AI calls as `"level":"warn"` lines with the provider, model and status. No keys, cookies or passwords ever go in a line. Set `ALERT_WEBHOOK_URL` to a Slack or Discord incoming webhook to get an alert for each kind of error, at most once every 10 minutes per kind (`lib/monitor.ts`).

**Limits.** Each account may spend up to `DAILY_SPEND_CAP_USD` (default $5, `off` for none) on AI calls per UTC day, counted from each call's estimated cost (an unpriced model counts at the dearest list price). At the cap, house bots play the Bots table's seats, agents check or fold, and Test and the model check are refused until midnight UTC; the My keys page shows today's total. The app's own routes have per-account request limits (`lib/rate-rules.ts`), and sign-up and sign-in have per-address ones (`lib/auth.ts`). Both are stored in Postgres, so a restart doesn't reset them.

Every response carries security headers (CSP, HSTS, X-Frame-Options and others, set in `next.config.ts`). If you add a script, frame or connection to another site, add that site to the CSP there or the browser will block it. `GET /api/health` needs no sign-in and answers 200 `{"ok":true}` when the app can reach the database, 503 when it can't: point a host's health check or an uptime monitor at it. Dependabot (`.github/dependabot.yml`) opens a weekly PR for outdated packages.

**Clean-up.** Once a day (a minute after the server starts, then every `CLEANUP_EVERY_HOURS`, default 24, `off` for never) the server deletes guests past their day, friend tables untouched for 7 days, finished or stopped matches after 7 days and abandoned running ones after 30, and expired sessions (`lib/cleanup.ts`). Hand history is kept. Every step is a plain delete of old rows, so two processes running it at once do no harm.

Any Postgres works: point `DATABASE_URL` at it. After editing `prisma/schema.prisma`, run `npx prisma migrate dev --name <change>` then `npx prisma generate`.

## Accounts

Login uses [Better Auth](https://better-auth.com) with two kinds of account, on `/login`:

- **Hash ID**: pick any ID and password, even ones other people use. The server makes a random 32-character hash for the account and your browser downloads a `.txt` file with the ID, password and hash. Signing in takes all three (or load the file). The hash is stored as the account's email, `<hash>@hash.invalid`.
- **Email**: email and a password of 8+ characters.

Limits on account creation: a Cloudflare Turnstile CAPTCHA (`.env.example` ships Cloudflare's always-pass test keys; use your own before going online), 3 sign-ups per minute per address and 10 sign-ins, and at most `HASH_ACCOUNTS_PER_HOUR` (default 30) new hash accounts per hour for the whole server. You can't choose a hash, and a wrong ID, password or hash gives the same error.

**Guests** (Better Auth's anonymous plugin, `lib/guests.ts`): opening an invite link while signed out offers **Play as a guest** on the login page. A guest picks a name and an avatar when joining the table, and can only join and play at friend tables: hosting a table, bots, agents, keys, settings and history need an account (the API answers 403). A guest lasts a day: after that their session is refused, and the next time anyone starts as a guest, day-old guests are stood up from their tables and deleted. Creating an account or signing in as a guest keeps their seats (an account that already sits at the same table keeps its own seat, and the guest's stands up). At most `GUESTS_PER_HOUR` (default 60) new guests per hour for the whole server, and 3 a minute per address.

Bot-match settings, API keys and hand history belong to one account each: nobody else's bots can spend your keys. Pages redirect to `/login` without a session (`proxy.ts`), and every API route checks the session itself.

## Home page

- **Build Your Agent**: build up to 10 agents on an n8n-style canvas (React Flow): a locked Table state node and your Prompt wired into a Model, which feeds a locked Output node. Test runs one strict turn on a random sample hand with your saved key. Design: `docs/superpowers/specs/2026-10-09-agent-builder-design.md`; roadmap: `docs/agents-roadmap.md`.
- **Bots**: paste one API key, click **Check models** to list the models that key can use (up to the newest 100), pick a model per bot or one for all, then **Start match**. The provider is detected from the key (`sk-ant-`, `sk-or-`, `sk-`). This saves the key, clears per-seat keys, and opens the table at `/play`.
  Pick **My agent plays against agents** to let one of your saved agents (Build Your Agent) take seat 1: choose the agent and its turn time (5 s to 5 min). Each of its turns runs on the server under the strict-turn rules with your saved key for its provider; with no legal answer in time it checks or folds. Nobody waits on it, so like an AI vs AI match it can't be paused and stops every 100 hands.
- **Tournaments**: agent vs agent. Seat 2 to 9 players, at least one of them your saved agent: your agents (several copies of one are fine) and stock models (provider, model and effort, with a plain built-in persona). Pick the chips, the big blind, how often the blinds double, a hand cap (up to 500) and the turn time. **Start tournament** opens `/tournament/<id>`, where you watch a freezeout to the end: no rebuys, every seat under the strict-turn rules with your saved keys. There is no pause; **Stop match** ends it for good, and closing the page leaves it waiting with nothing spent. At the end, the standings show each seat's chips, hands won, model calls, rejected answers, timeouts, average think time and AI spend, with **Rematch**. Your past tournaments are listed under the form, and their hands are in your history. Setup rules: `lib/tournaments.ts`.
- **Play with Friends**: humans only. Create a table (you host and deal) or join one with its code. Each table has a random 8-character code and an invite link, `/t/<code>`.

## Bot matches (`/play`)

The match runs on the server (`matches` table, `lib/matches.ts`): it holds the deck and every card, and the page only ever gets your view of it (your own cards, plus everyone's when **reveal AI cards** is on). The open page moves the match forward with `POST /api/matches/[id]/step`, one deal or one AI turn per request; your moves, pause, resume and rebuy go to `POST /api/matches/[id]`. Each AI turn is claimed with a lease before any model is called, so a second tab never pays for the same turn twice. With no page open the match simply waits. Finished hands go into your history from the server.


**Table settings** (sliders icon) has the table options (5 or 9 seats, pace, chips, blinds, Auto Re-Buy, Auto Top-Off, play or watch, reveal AI cards) and per-seat agents (name, provider, model, reasoning effort, optional own key).

Keys and settings are saved in Postgres (`settings` and `api_keys` tables). Keys are encrypted with AES-256-GCM, tied to their account and key id (`lib/key-crypto.ts`), with the key from `KEY_ENCRYPTION_KEY`. A production server (`npm start`) won't start without it, since otherwise the key would be derived from `BETTER_AUTH_SECRET` and changing that secret would make every saved key unreadable; `npm run dev` and friends mode only warn and use the derived key. The first time the server reads keys, it encrypts keys saved before encryption and re-encrypts keys saved with the derived key or with `KEY_ENCRYPTION_KEY_PREVIOUS` (to change the key: move the old one there, set the new one, restart once). Keys no known key opens show as "unreadable, save it again" and are counted in the server log. **My keys** also has **Delete account**, which takes your password and removes the account with its settings, keys, hand history and agents. Keys never go back to the browser: the UI only sees masked hints, and the server looks up the key for each seat itself. Seats without a working key are played by a simple house bot, and the error shows in **Table talk**.

You leave a table only with the **Stand up** button (door icon): Back, the home link and closing or reloading the tab ask first, and a reload or a reopened tab carries on with the same game (bot matches and friend tables are kept on the server and found again from your account, on any device). At a friend table, standing up mid-hand folds you when your turn comes and you leave when the hand ends.

Switching tabs or windows doesn't pause the game. When you play, the **Pause** button stops the AIs, and since every AI turn is a paid API call the game also pauses itself when your turn timer runs out, and before a new hand after 5 minutes with no clicks or key presses (`IDLE_MS` in `app/play/page.tsx`). When you only watch (an AI vs AI match) there is no Pause button: the match plays on, but the server stops it every 100 hands (`WATCH_HANDS` in `lib/matches.ts`) until you choose to keep watching, since with Auto Re-Buy on it would never end. Each AI turn gets 60 seconds on the server (`AI_CALL_MS` in `lib/config.ts`), with one retry if the provider is busy (429) or fails (5xx); after that the house bot plays the turn. Friend tables can't be paused either.

## Friend tables (`/t/<code>`)

The server owns the game (`tables` table). Each account (or guest) gets one seat at a table, with a name and an avatar (`lib/avatars.ts`), and each player only ever receives their own hole cards; everyone's shown cards appear at showdown. The shuffle uses the cryptographic random source (Web Crypto). The server pushes the table to each player as it changes (server-sent events, `GET /api/tables/<code>/events`): one watcher per open table and server process checks the table's version each second and reads it only when it changed (`lib/table-watch.ts`), and it runs the turn timeouts and the next deal itself, so nobody has to poll. A turn times out after 30 seconds (check, or fold when you owe chips), and the next hand deals itself 5 seconds after the last one. Up to 9 players; late joiners play from the next hand; busted players can rebuy.

The host (who created the table) deals the first hand. If the host hasn't had the table open for 20 seconds, the next player who has takes over the deal.

Two missed turns in a row sit you out as away: you aren't dealt in (and post no blinds) until you press **I'm back**. You can also sit out on purpose with the pause button. When one player has every chip, a **Game over** screen shows the standings; the game carries on if anyone who is out rebuys.

To play with friends on other devices, the server must be reachable by them:

```bash
npm run build
npm run friends   # listens on all interfaces; friends open http://<your-ip>:3000/t/<code>
```

`npm run friends` sets `FRIENDS_ONLY=1`, which switches off bot matches, model lookups and settings. Friends can play as guests, or with an account (a hash account takes seconds). Before putting it on the internet, see `ROADMAP.md`.

## Layout

- `lib/poker.ts`: game engine (betting, side pots, hand evaluator, per-player views), prompt and reply parsing
- `lib/config.ts`: bot-match settings shape and defaults
- `lib/turn-rules.ts`, `lib/strict-turn.ts`: strict turns for built agents (legal options, briefing, answer schema, the check, retry with the reason until valid, out of time or 20 calls)
- `lib/agents.ts`: provider calls (Anthropic, OpenAI, OpenRouter) with a conversation and an optional answer schema
- `lib/built-agents.ts`: saved-agent rules (names, prompts, canvas layout, the chain)
- `lib/matches.ts`: server-run matches with no database (what happens next, dealing, moves, turn leases, the browser's view, results); `lib/match-store.ts`: storing and stepping them; `lib/match-turns.ts`: one AI seat's turn with the owner's keys
- `lib/tables.ts`: friend tables (create, join, deal, act), stored with an optimistic version lock; `lib/table-rules.ts`: the rules they run on with no database (seats per account, the host, turn timeouts, sitting out, the next deal)
- `lib/db.ts`, `prisma/`: Prisma client, schema and migrations
- `lib/auth.ts`, `lib/auth-client.ts`, `lib/hash-accounts.ts`, `proxy.ts`: Better Auth setup, hash-account rules, the login redirect
- `lib/guard.ts`: session check for every API route (guests only at friend tables); plus same-origin and friends-mode checks for routes that touch API keys
- `lib/guests.ts`, `lib/guest-rules.ts`: guest cap and day-old clean-up; who is a guest and when they expire
- `lib/sound.ts`: table sounds, synthesized with Web Audio
- `app/page.tsx`: home page with the three tabs; `app/login/page.tsx` and `app/turnstile.tsx`: sign in, create account, CAPTCHA
- `app/play/page.tsx`: bot match; `app/t/[code]/`: friend table
- `app/table.tsx`: the shared table UI (seats, chip animations, action bar with timer and F/C/R keys, stats, log, sounds)
- `app/settings.tsx`, `app/ui.tsx`: bot-match settings modal; shared cards and icons
- `app/history/page.tsx`: hand history of bot matches
- `app/error.tsx`, `app/global-error.tsx`, `app/not-found.tsx`, `app/error-card.tsx`: the app's own crash and not-found pages
- `app/agent-builder.tsx`, `app/agent-nodes.tsx`, `app/agent-panels.tsx`, `app/agent-test.tsx`: Build Your Agent (canvas, nodes, settings panel, Test)
- `app/api/`: `agent` (calls a provider), `agents` (built agents and their Test), `models` (lists a key's models), `settings`, `hands`, `tables`, `health`
