// HTTP tests for the API routes and the sign-in guard, run against the real app and its database:
//   npm run build && npm start     (or npm run dev)
//   npm run test:api               (set BASE_URL to test another address)
// Every run signs up a few throwaway accounts. Friend tables wait out a real 30 s turn clock,
// so the suite takes about a minute. No request reaches an AI provider.
import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import { before, describe, test } from "node:test";
import { AGENT_LIMIT, newAgentLayout, REQUIRED_WIRES, type AgentSummary, type SavedAgent } from "../lib/built-agents.ts";
import { DEFAULTS, type Config } from "../lib/config.ts";
import type { MatchView } from "../lib/matches.ts";
import type { HandRecord } from "../lib/poker.ts";
import type { TableView } from "../lib/tables.ts";

const BASE_URL = process.env.BASE_URL ?? "http://127.0.0.1:3000";
const CAPTCHA_CONFIGURED = Boolean(process.env.TURNSTILE_SECRET_KEY); // `npm run test:api` reads .env
const CAPTCHA_HEADERS = { "x-captcha-response": "test-token" }; // Cloudflare's test secret accepts any token
const WRONG_HASH_LOGIN = "ID, password or hash is wrong.";

type ErrorBody = { error?: string; message?: string };
type Reply<Body> = { status: number; body: Body; text: string; cookie: string; location: string | null };
type RequestOptions = {
  method?: string;
  body?: unknown;
  rawBody?: string;
  cookie?: string;
  headers?: Record<string, string>;
};

/** A made-up client address, so Better Auth's per-address rate limits don't trip across tests. */
const randomAddress = () => `10.${randomInt(256)}.${randomInt(256)}.${randomInt(256)}`;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Call the app the way its own pages do (same-origin), and keep the session cookie it sets. */
async function request<Body = ErrorBody>(path: string, options: RequestOptions = {}): Promise<Reply<Body>> {
  const jsonBody = options.body === undefined ? undefined : JSON.stringify(options.body);
  const body = options.rawBody ?? jsonBody;
  const response = await fetch(BASE_URL + path, {
    method: options.method ?? (body === undefined ? "GET" : "POST"),
    redirect: "manual",
    headers: {
      "content-type": "application/json",
      origin: BASE_URL,
      "sec-fetch-site": "same-origin",
      "x-forwarded-for": randomAddress(),
      ...(options.cookie ? { cookie: options.cookie } : {}),
      ...options.headers,
    },
    body,
  });

  const text = await response.text();
  let parsed: unknown = {};
  try {
    parsed = JSON.parse(text);
  } catch {
    // an HTML page or an empty body
  }
  const cookie = response.headers
    .getSetCookie()
    .map((setCookie) => setCookie.split(";")[0])
    .join("; ");
  return { status: response.status, body: parsed as Body, text, cookie, location: response.headers.get("location") };
}

type AuthBody = ErrorBody & { user?: { name: string; email: string } };

const uniqueEmail = () => `test-${randomUUID()}@example.com`;

function signUpEmail(name: string, email: string, password: string, headers: Record<string, string> = {}) {
  return request<AuthBody>("/api/auth/sign-up/email", {
    body: { name, email, password },
    headers: { ...CAPTCHA_HEADERS, ...headers },
  });
}

function signUpHash(id: string, password: string) {
  return request<AuthBody>("/api/auth/sign-up/email", {
    body: { email: "new@hash.invalid", name: id, password },
    headers: CAPTCHA_HEADERS,
  });
}

function signInHash(id: string, password: string, hash: string) {
  return request<AuthBody>("/api/auth/sign-in/email", {
    body: { email: `${hash}@hash.invalid`, password },
    headers: { "x-hash-id": encodeURIComponent(id) },
  });
}

/** A fresh email account, signed in; returns its session cookie. */
async function newSession(name = "Tester"): Promise<string> {
  const reply = await signUpEmail(name, uniqueEmail(), "longenough");
  assert.equal(reply.status, 200, reply.text);
  assert.match(reply.cookie, /session_token/);
  return reply.cookie;
}

/** A new guest (no account), signed in; returns its session cookie. */
async function newGuest(): Promise<string> {
  const reply = await request<AuthBody>("/api/auth/sign-in/anonymous", { body: {} });
  assert.equal(reply.status, 200, reply.text);
  assert.match(reply.cookie, /session_token/);
  return reply.cookie;
}

before(async () => {
  try {
    await fetch(`${BASE_URL}/login`);
  } catch {
    throw new Error(`No app at ${BASE_URL}. Start it (npm run build && npm start) or set BASE_URL.`);
  }
});

describe("signed-out visitors", () => {
  test("pages redirect to the login page, remembering where you were going", async () => {
    for (const path of ["/", "/play", "/history", "/t/0123abcd"]) {
      const reply = await request(path);
      assert.equal(reply.status, 307, path);
      const target = new URL(reply.location ?? "", BASE_URL);
      assert.equal(target.pathname, "/login", path);
      assert.equal(target.searchParams.get("next"), path);
    }
  });

  test("the login page itself is open", async () => {
    assert.equal((await request("/login")).status, 200);
  });

  test("every API route asks you to sign in", async () => {
    const routes: [string, string][] = [
      ["GET", "/api/settings"],
      ["PUT", "/api/settings"],
      ["GET", "/api/match"],
      ["POST", `/api/matches/${randomUUID()}/step`],
      ["POST", "/api/models"],
      ["POST", "/api/models/check"],
      ["POST", "/api/hands"],
      ["POST", "/api/tables"],
      ["GET", "/api/tables/0123abcd"],
      ["POST", "/api/tables/0123abcd"],
    ];
    for (const [method, path] of routes) {
      const reply = await request(path, { method, body: method === "GET" ? undefined : {} });
      assert.equal(reply.status, 401, `${method} ${path}`);
      assert.equal(reply.body.error, "Sign in first.");
    }
  });
});

describe("health, headers and error pages", () => {
  test("the health check is open and reports the database as reachable", async () => {
    const response = await fetch(`${BASE_URL}/api/health`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true });
    assert.equal(response.headers.get("cache-control"), "no-store");
  });

  test("pages and API replies carry the security headers", async () => {
    for (const path of ["/login", "/api/health"]) {
      const { headers } = await fetch(BASE_URL + path);
      const csp = headers.get("content-security-policy") ?? "";
      assert.match(csp, /default-src 'self'/, path);
      assert.match(csp, /frame-ancestors 'none'/, path);
      assert.equal(headers.get("x-frame-options"), "DENY", path);
      assert.equal(headers.get("x-content-type-options"), "nosniff", path);
      assert.equal(headers.get("referrer-policy"), "strict-origin-when-cross-origin", path);
      assert.match(headers.get("strict-transport-security") ?? "", /max-age=\d+/, path);
      assert.equal(headers.get("x-powered-by"), null, path);
    }
  });

  test("an unknown page shows the app's own not-found page", async () => {
    const reply = await request(`/no-such-page-${randomUUID()}`, { cookie: await newSession() });
    assert.equal(reply.status, 404);
    assert.match(reply.text, /Page not found/);
    assert.match(reply.text, /Back to the lobby/);
  });
});

describe("accounts", () => {
  test("creating an account needs the CAPTCHA", { skip: !CAPTCHA_CONFIGURED && "TURNSTILE_SECRET_KEY is not set" }, async () => {
    const reply = await request<AuthBody>("/api/auth/sign-up/email", {
      body: { email: "new@hash.invalid", name: "bot", password: "x" },
    });
    assert.equal(reply.status, 400);
    assert.match(reply.body.message ?? "", /captcha/i);
  });

  test("hash accounts: the server picks the hash; signing in takes the ID, password and hash", async () => {
    const first = await signUpHash("  Sø 🃏  king ", "pw");
    assert.equal(first.status, 200, first.text);
    assert.match(first.cookie, /session_token/);
    assert.equal(first.body.user?.name, "Sø 🃏 king");
    const hash = first.body.user?.email.replace("@hash.invalid", "") ?? "";
    assert.match(hash, /^[0-9a-f]{32}$/);

    const second = await signUpHash("Sø 🃏 king", "pw");
    assert.equal(second.status, 200, second.text);
    assert.notEqual(second.body.user?.email, first.body.user?.email, "same ID and password, different account");

    const signedIn = await signInHash("Sø 🃏 king", "pw", hash);
    assert.equal(signedIn.status, 200, signedIn.text);
    assert.match(signedIn.cookie, /session_token/);

    for (const [id, password, wrongHash] of [
      ["Sø 🃏 kin", "pw", hash],
      ["", "pw", hash],
      ["Sø 🃏 king", "pw", "0".repeat(32)],
    ]) {
      const reply = await signInHash(id, password, wrongHash);
      assert.equal(reply.status, 401, `${id} / ${wrongHash}`);
      assert.equal(reply.body.message, WRONG_HASH_LOGIN);
    }
    assert.equal((await signInHash("Sø 🃏 king", "nope", hash)).status, 401, "wrong password");
  });

  test("you can't choose your own hash", async () => {
    const reply = await signUpEmail("x", `${"a".repeat(32)}@hash.invalid`, "pw");
    assert.equal(reply.status, 400);
    assert.match(reply.body.message ?? "", /reserved/);
  });

  test("email accounts: an 8+ character password, then sign in and sign out", async () => {
    const email = uniqueEmail();
    const short = await signUpEmail("Ann", email, "short");
    assert.equal(short.status, 400);
    assert.equal(short.body.message, "Email accounts need a password of at least 8 characters.");

    const created = await signUpEmail("Ann", email, "longenough");
    assert.equal(created.status, 200, created.text);
    assert.equal(created.body.user?.name, "Ann");

    const wrong = await request("/api/auth/sign-in/email", { body: { email, password: "wrongpassword" } });
    assert.equal(wrong.status, 401);

    const signedIn = await request("/api/auth/sign-in/email", { body: { email, password: "longenough" } });
    assert.equal(signedIn.status, 200, signedIn.text);
    assert.equal((await request("/api/settings", { cookie: signedIn.cookie })).status, 200);

    const signedOut = await request("/api/auth/sign-out", { cookie: signedIn.cookie, body: {} });
    assert.equal(signedOut.status, 200);
    assert.equal((await request("/api/settings", { cookie: signedIn.cookie })).status, 401, "old session refused");
  });

  test("one address can create at most three accounts a minute", async () => {
    const sameAddress = { "x-forwarded-for": randomAddress() };
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) {
      statuses.push((await signUpEmail("Spam", uniqueEmail(), "longenough", sameAddress)).status);
    }
    assert.deepEqual(statuses, [200, 200, 200, 429]);
  });
});

describe("settings and API keys", () => {
  type SettingsBody = ErrorBody & { config: Config; keys: Record<string, string> };
  let sam = "";
  let ann = "";

  const getSettings = (cookie: string) => request<SettingsBody>("/api/settings", { cookie });
  const putSettings = (cookie: string, body: unknown) => request<SettingsBody>("/api/settings", { method: "PUT", cookie, body });

  before(async () => {
    sam = await newSession("Sam");
    ann = await newSession("Ann");
  });

  test("a new account starts with the default settings and no keys", async () => {
    const reply = await getSettings(sam);
    assert.equal(reply.status, 200);
    assert.deepEqual(reply.body.config, DEFAULTS);
    assert.deepEqual(reply.body.keys, {});
  });

  test("saved keys only ever come back as masked hints", async () => {
    const saved = await putSettings(sam, { keys: { openrouter: "  sk-or-v1-test-key-1234  " } });
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.body.keys, { openrouter: "••••1234" });
    assert(!saved.text.includes("sk-or-v1-test-key"));

    const read = await getSettings(sam);
    assert.deepEqual(read.body.keys, { openrouter: "••••1234" });
    assert(!read.text.includes("sk-or-v1-test-key"));
  });

  test("deleting your account takes your password and removes its keys and settings", async () => {
    const email = uniqueEmail();
    const signedUp = await signUpEmail("Leaver", email, "longenough");
    const leaver = signedUp.cookie;
    await putSettings(leaver, { keys: { anthropic: "sk-ant-leaver-9999" } });

    const wrong = await request<AuthBody>("/api/auth/delete-user", { cookie: leaver, body: { password: "not-it" } });
    assert.notEqual(wrong.status, 200, "a wrong password deletes nothing");
    assert.deepEqual((await getSettings(leaver)).body.keys, { anthropic: "••••9999" });

    const deleted = await request<AuthBody>("/api/auth/delete-user", { cookie: leaver, body: { password: "longenough" } });
    assert.equal(deleted.status, 200, deleted.text);
    assert.equal((await getSettings(leaver)).status, 401, "the session went with the account");

    const again = await signUpEmail("Leaver", email, "longenough");
    assert.equal(again.status, 200, "the address is free again");
    assert.deepEqual((await getSettings(again.cookie)).body.keys, {}, "nothing carried over");
  });

  test("settings and keys belong to one account", async () => {
    assert.deepEqual((await getSettings(ann)).body.keys, {});
    const annSaved = await putSettings(ann, { config: { seats: 9 } });
    assert.equal(annSaved.body.config.seats, 9);
    assert.equal((await getSettings(sam)).body.config.seats, 5);
  });

  test("settings are cleaned before they are saved", async () => {
    const reply = await putSettings(ann, { config: { seats: 12, bb: 1, stack: 1, speed: "warp", agents: [{ provider: "bogus" }] } });
    assert.equal(reply.status, 200);
    assert.equal(reply.body.config.seats, 9, "at most 9 players");
    assert.equal(reply.body.config.bb, 2);
    assert.equal(reply.body.config.stack, 2);
    assert.equal(reply.body.config.speed, "normal");
    assert.equal(reply.body.config.agents[0].provider, DEFAULTS.agents[0].provider);
  });

  test("a null or blank key deletes it; keys left out stay; config left out stays", async () => {
    const added = await putSettings(sam, { keys: { anthropic: "sk-ant-abcd9999" } });
    assert.deepEqual(added.body.keys, { anthropic: "••••9999", openrouter: "••••1234" });

    const removed = await putSettings(sam, { keys: { anthropic: null } });
    assert.deepEqual(removed.body.keys, { openrouter: "••••1234" });

    const blanked = await putSettings(sam, { keys: { openrouter: "   " } });
    assert.deepEqual(blanked.body.keys, {});
    assert.deepEqual(blanked.body.config, DEFAULTS);
  });

  test("bad key ids, oversized keys and malformed bodies are refused", async () => {
    const cases: [unknown, string][] = [
      [{ keys: { google: "x" } }, "bad key google"],
      [{ keys: { "seat:9": "x" } }, "bad key seat:9"],
      [{ keys: { openai: "x".repeat(401) } }, "bad key openai"],
      [{ keys: { openai: 5 } }, "bad key openai"],
      [null, "bad request"],
    ];
    for (const [body, error] of cases) {
      const reply = await putSettings(sam, body);
      assert.equal(reply.status, 400, JSON.stringify(body));
      assert.equal(reply.body.error, error);
    }
    const notJson = await request("/api/settings", { method: "PUT", cookie: sam, rawBody: "not json" });
    assert.equal(notJson.status, 400);
  });

  test("requests from other sites are refused", async () => {
    const reply = await request("/api/settings", { cookie: sam, headers: { "sec-fetch-site": "cross-site" } });
    assert.equal(reply.status, 403);
    assert.equal(reply.body.error, "forbidden");
  });
});

describe("AI agent and model routes (local checks only)", () => {
  let cookie = "";

  before(async () => {
    cookie = await newSession();
  });

  test("listing models needs a known provider and a key", async () => {
    for (const provider of ["google", "toString", 5]) {
      const reply = await request("/api/models", { cookie, body: { provider } });
      assert.equal(reply.status, 400, String(provider));
      assert.equal(reply.body.error, "bad request");
    }
    for (const body of [{ provider: "openai" }, { provider: "openai", key: "   " }]) {
      const reply = await request("/api/models", { cookie, body });
      assert.equal(reply.status, 400);
      assert.equal(reply.body.error, "Enter your OpenAI API key.");
    }
  });

  test("checking one model needs a known provider, a model, a valid effort and a key", async () => {
    const badRequests = [
      { provider: "google", model: "x" },
      { provider: "openai" },
      { provider: "openai", model: "   " },
      { provider: "openai", model: "m".repeat(121) },
      { provider: "openai", model: "gpt-6-sol", effort: "extreme" },
    ];
    for (const body of badRequests) {
      const reply = await request("/api/models/check", { cookie, body });
      assert.equal(reply.status, 400, JSON.stringify(body).slice(0, 80));
      assert.equal(reply.body.error, "bad request");
    }
    const noKey = await request("/api/models/check", { cookie, body: { provider: "anthropic", model: "claude-haiku-5-5", effort: "low" } });
    assert.equal(noKey.status, 400);
    assert.equal(noKey.body.error, "Enter your Anthropic API key.");
  });
});

describe("built agents", () => {
  type AgentBody = ErrorBody & { agent?: SavedAgent; agents?: AgentSummary[] };
  let cookie = "";

  const agentInput = (name: string) => ({
    name,
    prompt: "Play tight and aggressive.",
    provider: "anthropic",
    model: "claude-haiku-5-5",
    effort: "low",
    layout: { ...newAgentLayout(), wires: REQUIRED_WIRES },
  });

  async function createAgent(name: string, owner = cookie): Promise<SavedAgent> {
    const reply = await request<AgentBody>("/api/agents", { cookie: owner, body: agentInput(name) });
    assert.equal(reply.status, 201, reply.text);
    assert.ok(reply.body.agent);
    return reply.body.agent;
  }

  before(async () => {
    cookie = await newSession();
  });

  test("an agent can be created, listed, read, edited and deleted", async () => {
    const created = await createAgent("River Shark");
    assert.equal(created.prompt, "Play tight and aggressive.");

    const list = await request<AgentBody>("/api/agents", { cookie });
    assert.deepEqual(
      list.body.agents?.map((agent) => agent.name),
      ["River Shark"],
    );

    const read = await request<AgentBody>(`/api/agents/${created.id}`, { cookie });
    assert.equal(read.status, 200);
    assert.deepEqual(read.body.agent?.layout.wires, REQUIRED_WIRES);

    const edited = await request<AgentBody>(`/api/agents/${created.id}`, {
      cookie,
      method: "PUT",
      body: { ...agentInput("River Whale"), prompt: "Bluff every river." },
    });
    assert.equal(edited.status, 200, edited.text);
    assert.equal(edited.body.agent?.name, "River Whale");
    assert.equal(edited.body.agent?.prompt, "Bluff every river.");

    const deleted = await request(`/api/agents/${created.id}`, { cookie, method: "DELETE" });
    assert.equal(deleted.status, 204);
    const gone = await request(`/api/agents/${created.id}`, { cookie });
    assert.equal(gone.status, 404);
  });

  test("another account can't read, edit, test or delete your agent", async () => {
    const mine = await createAgent("Private Agent");
    const stranger = await newSession("Stranger");
    const attempts = [
      request(`/api/agents/${mine.id}`, { cookie: stranger }),
      request(`/api/agents/${mine.id}`, { cookie: stranger, method: "PUT", body: agentInput("Stolen") }),
      request(`/api/agents/${mine.id}`, { cookie: stranger, method: "DELETE" }),
      request(`/api/agents/${mine.id}/test`, { cookie: stranger, body: { turnSeconds: 30 } }),
    ];
    for (const reply of await Promise.all(attempts)) {
      assert.equal(reply.status, 404, reply.text);
    }
    const strangerList = await request<AgentBody>("/api/agents", { cookie: stranger });
    assert.deepEqual(strangerList.body.agents, []);
    const stillMine = await request<AgentBody>(`/api/agents/${mine.id}`, { cookie });
    assert.equal(stillMine.body.agent?.name, "Private Agent");
  });

  test("names are unique per account", async () => {
    const first = await createAgent("Twin");
    const again = await request("/api/agents", { cookie, body: agentInput("Twin") });
    assert.equal(again.status, 409);
    assert.equal(again.body.error, 'You already have an agent named "Twin".');

    const other = await createAgent("Not Twin");
    const rename = await request(`/api/agents/${other.id}`, { cookie, method: "PUT", body: agentInput("Twin") });
    assert.equal(rename.status, 409);
    await request(`/api/agents/${first.id}`, { cookie, method: "DELETE" });
    await request(`/api/agents/${other.id}`, { cookie, method: "DELETE" });

    const someoneElse = await newSession("Someone Else");
    await createAgent("Twin", someoneElse);
  });

  test(`an account can have at most ${AGENT_LIMIT} agents`, async () => {
    const owner = await newSession("Collector");
    for (let n = 1; n <= AGENT_LIMIT; n++) {
      await createAgent(`Agent ${n}`, owner);
    }
    const oneTooMany = await request("/api/agents", { cookie: owner, body: agentInput("Agent 11") });
    assert.equal(oneTooMany.status, 409);
    assert.equal(oneTooMany.body.error, `You have ${AGENT_LIMIT} agents; delete one first.`);
  });

  test("an incomplete or malformed agent is refused with the reason", async () => {
    const cases: [unknown, string][] = [
      [{ ...agentInput("No Wires"), layout: newAgentLayout() }, "Connect the Table state to the Model."],
      [{ ...agentInput("Blank"), prompt: "  " }, "Write the agent's prompt."],
      [{ ...agentInput("Nobody"), provider: "acme" }, "Choose a provider for the model."],
      [{ ...agentInput(""), prompt: "x" }, "Give the agent a name of 1 to 24 characters."],
      [null, "Give the agent a name of 1 to 24 characters."],
    ];
    for (const [body, error] of cases) {
      const reply = await request("/api/agents", { cookie, body });
      assert.equal(reply.status, 400, JSON.stringify(body).slice(0, 60));
      assert.equal(reply.body.error, error);
    }
  });

  test("testing an agent needs a listed turn time and a saved key for its provider", async () => {
    const agent = await createAgent("Tester Agent");
    for (const turnSeconds of [7, "30", undefined]) {
      const reply = await request(`/api/agents/${agent.id}/test`, { cookie, body: { turnSeconds } });
      assert.equal(reply.status, 400, String(turnSeconds));
      assert.match(reply.body.error ?? "", /^Pick a turn time of 5, 10, 15/);
    }
    const noKey = await request(`/api/agents/${agent.id}/test`, { cookie, body: { turnSeconds: 30 } });
    assert.equal(noKey.status, 400);
    assert.equal(noKey.body.error, "Add your Anthropic API key first.");
  });

  test("agents need a signed-in session from the app's own page", async () => {
    const signedOut = await request("/api/agents", { body: agentInput("Anon") });
    assert.equal(signedOut.status, 401);
    const crossSite = await request("/api/agents", { cookie, headers: { "sec-fetch-site": "cross-site" } });
    assert.equal(crossSite.status, 403);
  });
});

describe("the Bots table runs on the server", () => {
  type SettingsBody = ErrorBody & { config: Config };
  type ViewBody = MatchView & ErrorBody;
  let cookie = "";

  const settings = (owner: string, config: Partial<Config>) =>
    request<SettingsBody>("/api/settings", { method: "PUT", cookie: owner, body: { config: { ...DEFAULTS, speed: "fast", ...config } } });
  const table = (owner = cookie) => request<ViewBody>("/api/match", { cookie: owner });
  const step = (id: string, owner = cookie) => request<ViewBody>(`/api/matches/${id}/step`, { cookie: owner, body: {} });
  const command = (id: string, body: unknown, owner = cookie) => request<ViewBody>(`/api/matches/${id}`, { cookie: owner, body });

  /** Step until `done` says so (house bots play every seat without a key), at most `limit` steps. */
  async function stepUntil(view: MatchView, done: (view: MatchView) => boolean, owner = cookie, limit = 60): Promise<MatchView> {
    for (let k = 0; k < limit && !done(view); k++) {
      const reply = await step(view.id, owner);
      assert.equal(reply.status, 200, reply.text);
      view = reply.body;
    }
    assert.ok(done(view), "the match got there");
    return view;
  }

  const yourTurn = (view: MatchView) => view.humanSeat >= 0 && view.game.turn === view.humanSeat && view.game.street !== "done";

  before(async () => {
    cookie = await newSession();
  });

  test("the table is dealt on the server, and the view never holds the deck or the bots' cards", async () => {
    assert.equal((await settings(cookie, { seats: 4, playing: true })).status, 200);
    const { status, body: view } = await table();
    assert.equal(status, 200);
    assert.equal(view.kind, "bots");
    assert.equal(view.status, "running");
    assert.equal(view.humanSeat, 0);
    assert.equal(view.game.hand, 1);
    assert.deepEqual(view.game.deck, []);
    view.game.players.forEach((player, seat) => {
      assert.ok(seat === 0 ? player.cards.every(Boolean) : player.cards.every((card) => card === ""), `seat ${seat}`);
    });
    assert.equal((await table()).body.id, view.id, "a reload finds the same match");
    const fresh = await request<ViewBody>("/api/match", { cookie, body: {} });
    assert.notEqual(fresh.body.id, view.id, "New game starts another");
    assert.equal((await settings(cookie, { seats: 3, playing: true })).status, 200);
    assert.notEqual((await table()).body.id, fresh.body.id, "a changed table shape starts another");
  });

  test("with no keys the house bots play; you move only on your turn; out of time you check or fold and it pauses", async () => {
    await settings(cookie, { seats: 3, playing: true });
    let view = (await request<ViewBody>("/api/match", { cookie, body: {} })).body;
    view = await stepUntil(view, (current) => yourTurn(current) || current.game.street === "done");
    if (!yourTurn(view)) {
      view = await stepUntil(view, yourTurn); // a hand can end before reaching you; the next one deals itself
    }
    const notNow = await command(view.id, { type: "rebuy" });
    assert.equal(notNow.status, 409, "no rebuy with chips left");
    assert.equal((await command(view.id, { type: "move", action: { type: "dance" } })).status, 400);
    const moved = await command(view.id, { type: "move", action: { type: "fold" } });
    assert.equal(moved.status, 200, moved.text);
    assert.notEqual(moved.body.game.turn, 0, "the turn moved on");
    const again = await command(view.id, { type: "move", action: { type: "call" } });
    assert.equal(again.status, 409);
    assert.equal(again.body.error, "It isn't your turn.");

    view = await stepUntil(moved.body, yourTurn, cookie, 80);
    const early = await step(view.id);
    assert.equal(early.body.game.history.length, view.game.history.length, "your clock hasn't run out: nothing happens");
    await sleep(view.humanTurnMs - early.body.turnElapsedMs + 500);
    const timedOut = await step(view.id);
    assert.equal(timedOut.body.paused, "You ran out of time");
    const paused = await step(view.id);
    assert.equal(paused.body.game.history.length, timedOut.body.game.history.length, "a paused match doesn't move");
    assert.equal((await command(view.id, { type: "resume" })).body.paused, null);
  });

  test("a finished hand goes into your history, with the bots' models", async () => {
    await settings(cookie, { seats: 2, playing: false });
    let view = (await request<ViewBody>("/api/match", { cookie, body: {} })).body;
    assert.equal(view.me, -1);
    assert.equal(view.canPause, false);
    assert.equal((await command(view.id, { type: "pause" })).body.paused, null, "an AI-only match can't be paused");
    view = await stepUntil(view, (current) => current.game.street === "done");
    const page = await request("/history", { cookie });
    assert.ok(page.text.includes(DEFAULTS.agents[0].name), "the hand is in the history");
    // heads-up with no rebuys, one bot can take every chip in the first hand, and then the match is over
    view = await stepUntil(view, (current) => current.game.hand === 2 || current.over);
    assert.equal(view.over || view.game.street === "done" || view.game.turn >= 0, true);
  });

  test("your saved agent plays your seat on the server; with no key it checks or folds and Table talk says why", async () => {
    const created = await request<ErrorBody & { agent?: SavedAgent }>("/api/agents", {
      cookie,
      body: { name: "Server Seat", prompt: "Play tight.", provider: "anthropic", model: "claude-haiku-5-5", effort: "low", layout: { ...newAgentLayout(), wires: REQUIRED_WIRES } },
    });
    assert.equal(created.status, 201, created.text);
    const agent = created.body.agent!;
    await settings(cookie, { seats: 2, playing: true, myAgent: { id: agent.id, name: agent.name, provider: "anthropic", turnSeconds: 5 } });
    let view = (await table()).body;
    assert.equal(view.me, 0);
    assert.equal(view.humanSeat, -1, "nobody's turn waits on you");
    assert.equal(view.seats[0].kind, "agent");
    view = await stepUntil(view, (current) => current.log.some((entry) => entry.kind === "error" && entry.seat === 0));
    assert.ok(view.log.some((entry) => entry.text === "Server Seat: add your Anthropic API key first."));
  });

  test("another account can't see, move or stop your match; unknown matches are not found", async () => {
    const { body: view } = await table();
    const other = await newSession();
    assert.equal((await request(`/api/matches/${view.id}`, { cookie: other })).status, 404);
    assert.equal((await step(view.id, other)).status, 404);
    assert.equal((await command(view.id, { type: "stop" }, other)).status, 404);
    assert.equal((await step("not-a-match")).status, 404);
  });

  test("standing up forgets the match", async () => {
    const { body: view } = await table();
    assert.equal((await request("/api/match", { method: "DELETE", cookie })).status, 200);
    assert.equal((await request(`/api/matches/${view.id}`, { cookie })).status, 404);
  });
});

describe("rate limits and the daily spend cap", () => {
  test("chat at a friend table is limited to 20 a minute per account", async () => {
    const host = await newSession("Chatty");
    const { body } = await request<{ code: string }>("/api/tables", { body: { name: "Chatty" }, cookie: host });
    let last: Reply<ErrorBody> | undefined;
    for (let sent = 0; sent < 21; sent++) {
      await sleep(750); // past the table's own gap between one player's messages
      last = await request(`/api/tables/${body.code}`, { body: { op: "react", emoji: "👍" }, cookie: host });
      if (sent < 20) {
        assert.equal(last.status, 200, `message ${sent + 1}: ${last.text}`);
      }
    }
    assert.equal(last?.status, 429);
    assert.match(last?.body.error ?? "", /^Too many chat messages and reactions: the limit is 20 per minute\. Try again in \d+ s\.$/);
    // other table actions have their own allowance
    const stand = await request(`/api/tables/${body.code}`, { body: { op: "stand" }, cookie: host });
    assert.equal(stand.status, 200, stand.text);
  });

  test("the limit is per account: another account still gets through", async () => {
    const other = await newSession("Fresh");
    const { body } = await request<{ code: string }>("/api/tables", { body: { name: "Fresh" }, cookie: other });
    const reply = await request(`/api/tables/${body.code}`, { body: { op: "react", emoji: "👍" }, cookie: other });
    assert.equal(reply.status, 200, reply.text);
  });

  test("settings show today's AI spend against the daily cap", async () => {
    const reply = await request<{ spend: { cost: number; calls: number; cap: number | null } }>("/api/settings", { cookie: await newSession() });
    assert.equal(reply.status, 200, reply.text);
    assert.equal(reply.body.spend.cost, 0);
    assert.equal(reply.body.spend.calls, 0);
    assert.equal(reply.body.spend.cap, Number(process.env.DAILY_SPEND_CAP_USD) || 5);
  });
});

describe("tournaments", () => {
  type ViewBody = MatchView & ErrorBody;
  let cookie = "";
  let agentId = "";

  const start = (body: unknown, owner = cookie) => request<ViewBody>("/api/matches", { cookie: owner, body });
  const setup = (patch: object = {}) => ({
    seats: [
      { kind: "agent", agentId },
      { kind: "model", provider: "anthropic", model: "claude-haiku-5-5", effort: "low" },
    ],
    stack: 1000,
    bb: 20,
    blindsUpEvery: 10,
    handCap: 50,
    turnSeconds: 15,
    reveal: false,
    ...patch,
  });

  before(async () => {
    cookie = await newSession();
    const created = await request<ErrorBody & { agent?: SavedAgent }>("/api/agents", {
      cookie,
      body: { name: "Cup Shark", prompt: "Play tight.", provider: "anthropic", model: "claude-haiku-5-5", effort: "low", layout: { ...newAgentLayout(), wires: REQUIRED_WIRES } },
    });
    assert.equal(created.status, 201, created.text);
    agentId = created.body.agent!.id;
  });

  test("a tournament needs a saved key for every provider it uses, and a sound setup", async () => {
    const noKey = await start(setup());
    assert.equal(noKey.status, 400);
    assert.equal(noKey.body.error, "Add your Anthropic API key first (My keys, or the Bots tab).");
    const bad = await start(setup({ seats: [{ kind: "agent", agentId }] }));
    assert.equal(bad.status, 400);
    assert.match(bad.body.error ?? "", /2 to 9 players/);
    const someoneElses = await start(setup({ seats: [{ kind: "agent", agentId }, { kind: "agent", agentId: randomUUID() }] }));
    assert.match(someoneElses.body.error ?? "", /^Seat 2: that agent isn't one of yours/);
  });

  test("a tournament is dealt on the server; it is listed, can be stopped for good, and rematched", async () => {
    // a made-up key: nothing below steps the match, so no provider is ever called
    await request("/api/settings", { method: "PUT", cookie, body: { keys: { anthropic: "sk-ant-test-key-not-real" } } });
    const created = await start(setup());
    assert.equal(created.status, 201, created.text);
    const view = created.body;
    assert.equal(view.kind, "tournament");
    assert.equal(view.me, -1);
    assert.equal(view.canPause, false);
    assert.deepEqual(view.seats.map((seat) => seat.name), ["Cup Shark", "claude-haiku-5-5"]);
    assert.deepEqual(view.game.deck, []);
    assert.ok(view.game.players.every((player) => player.cards.every((card) => card === "")), "reveal off: no hole cards");

    const list = await request<{ tournaments: { id: string; status: string }[] }>("/api/matches", { cookie });
    assert.equal(list.body.tournaments[0].id, view.id);
    assert.equal((await request(`/api/matches/${view.id}`, { cookie: await newSession() })).status, 404, "only yours");
    assert.equal((await request<ViewBody>(`/api/matches/${view.id}`, { cookie, body: { type: "pause" } })).body.paused, null, "no pause, only stop");

    const stopped = await request<ViewBody>(`/api/matches/${view.id}`, { cookie, body: { type: "stop" } });
    assert.equal(stopped.body.status, "stopped");
    const stepped = await request<ViewBody>(`/api/matches/${view.id}/step`, { cookie, body: {} });
    assert.equal(stepped.body.status, "stopped", "a stopped match never moves again");
    assert.equal(stepped.body.game.history.length, view.game.history.length);

    const rematch = await start({ rematch: view.id });
    assert.equal(rematch.status, 201);
    assert.notEqual(rematch.body.id, view.id);
    assert.deepEqual(rematch.body.seats, view.seats);
  });
});

describe("hand history", () => {
  let owner = "";
  let other = "";

  before(async () => {
    owner = await newSession();
    other = await newSession();
  });

  const handFor = (player: string): HandRecord => ({
    number: 1,
    board: ["Ah", "Kd", "7c", "2s", "9h"],
    history: ["preflop: test line"],
    players: [{ name: player, cards: ["As", "Ad"], delta: 40, stack: 1040 }],
    winners: [{ name: player, amount: 80, hand: "Three of a Kind", cards: ["As", "Ad", "Ah", "Kd", "9h"] }],
  });

  test("a finished hand is saved and shows only in its own account's history", async () => {
    const player = `Player${randomInt(1e9)}`;
    const body = { gameId: randomUUID(), hand: handFor(player) };
    const saved = await request("/api/hands", { cookie: owner, body });
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.body, { ok: true });
    const again = await request("/api/hands", { cookie: owner, body });
    assert.equal(again.status, 200, "saving the same hand twice is fine");

    const page = await request("/history", { cookie: owner });
    assert.equal(page.status, 200);
    assert(page.text.includes(player), "owner sees the hand");
    assert(!(await request("/history", { cookie: other })).text.includes(player), "other accounts don't");

    const sameGameOtherAccount = await request("/api/hands", { cookie: other, body });
    assert.equal(sameGameOtherAccount.status, 200);
    assert((await request("/history", { cookie: other })).text.includes(player), "each account keeps its own copy of a hand");
  });

  test("the AIs' reasons are saved with the hand and shown under their moves", async () => {
    const why = `Pot odds ${randomInt(1e9)}`;
    const hand = { ...handFor("Bot"), reasons: [{ line: 0, name: "Bot", why }] };
    const saved = await request("/api/hands", { cookie: owner, body: { gameId: randomUUID(), hand } });
    assert.equal(saved.status, 200);
    assert((await request("/history", { cookie: owner })).text.includes(why), "the reason is on the history page");
  });

  test("malformed or oversized hands are refused", async () => {
    const hand = handFor("Someone");
    const badBodies = [
      { gameId: "bad id!", hand },
      { gameId: "g".repeat(65), hand },
      { gameId: 7, hand },
      { gameId: "game", hand: { ...hand, number: 0 } },
      { gameId: "game", hand: { ...hand, number: 1.5 } },
      { gameId: "game", hand: { ...hand, winners: undefined } },
      { gameId: "game", hand: { ...hand, reasons: "because" } },
      { gameId: "game" },
    ];
    for (const body of badBodies) {
      const reply = await request("/api/hands", { cookie: owner, body });
      assert.equal(reply.status, 400, JSON.stringify(body).slice(0, 80));
    }
    assert.equal((await request("/api/hands", { cookie: owner, rawBody: "{" })).status, 400);

    const huge = { gameId: "game", hand: { ...hand, history: ["x".repeat(100_001)] } };
    assert.equal((await request("/api/hands", { cookie: owner, body: huge })).status, 413);
  });
});

describe("friend tables", () => {
  type Created = ErrorBody & { code: string };
  type Acted = ErrorBody & { view: TableView };
  /** Each player is an account (its session cookie): a seat belongs to the account that took it. */
  let ana = "";
  let ben = "";
  let visitor = "";

  const createTable = (body: object, by = ana) => request<Created>("/api/tables", { cookie: by, body });
  const readTable = (code: string, by = visitor) => request<TableView & ErrorBody>(`/api/tables/${code}`, { cookie: by });
  const postTable = <Body,>(code: string, by: string, body: object) => request<Body & ErrorBody>(`/api/tables/${code}`, { cookie: by, body });
  const join = (code: string, by: string, name: string) => postTable<Acted>(code, by, { op: "join", name });
  const deal = (code: string, by: string) => postTable<Acted>(code, by, { op: "deal" });
  const act = (code: string, by: string, action: object) => postTable<Acted>(code, by, { op: "act", action });
  const stand = (code: string, by: string) => postTable<ErrorBody & { ok: boolean }>(code, by, { op: "stand" });

  /** A dealt heads-up table: Ana hosts in seat 0, Ben sits in seat 1. */
  async function headsUpTable(stack = 500) {
    const { body: created } = await createTable({ name: "Ana", stack, bb: 20 });
    await join(created.code, ben, "Ben");
    const { body: dealt } = await deal(created.code, ana);
    return { code: created.code, players: [ana, ben], view: dealt.view };
  }

  before(async () => {
    ana = await newSession("Ana");
    ben = await newSession("Ben");
    visitor = await newSession("Visitor");
  });

  /** Open a table's live stream as this account; `next` waits for the next view that passes `until`. */
  async function liveTable(code: string, by: string) {
    const controller = new AbortController();
    const response = await fetch(`${BASE_URL}/api/tables/${code}/events`, {
      headers: { cookie: by, "x-forwarded-for": randomAddress() },
      signal: controller.signal,
    });
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    const next = async (until: (view: TableView) => boolean = () => true, timeoutMs = 10_000): Promise<TableView> => {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        for (let end = buffer.indexOf("\n\n"); end >= 0; end = buffer.indexOf("\n\n")) {
          const event = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const data = event.split("\n").find((line) => line.startsWith("data: "));
          if (data && !event.includes("event: ")) {
            const view = JSON.parse(data.slice(6)) as TableView;
            if (until(view)) {
              return view;
            }
          }
        }
        assert.ok(Date.now() < deadline, "the stream sent the view in time");
        const chunk = await Promise.race([reader.read(), sleep(deadline - Date.now()).then(() => ({ done: false, value: "" }))]);
        assert.ok(!chunk.done, "the stream stayed open");
        buffer += chunk.value ?? "";
      }
    };
    return { response, next, close: () => controller.abort() };
  }

  test("the live stream sends your view first, then pushes the other player's move with nobody reading", async () => {
    const { code, view } = await headsUpTable();
    const live = await liveTable(code, ana);
    try {
      assert.equal(live.response.status, 200);
      assert.match(live.response.headers.get("content-type") ?? "", /text\/event-stream/);
      const first = await live.next();
      assert.equal(first.you, 0);
      assert.equal(first.game?.history.length, view.game?.history.length);
      assert.ok(first.game?.players[1].cards.every((card) => card === ""), "never the other player's cards");

      const mover = view.game?.turn === 0 ? ana : ben;
      assert.equal((await act(code, mover, { type: "call" })).status, 200);
      const pushed = await live.next((current) => (current.game?.history.length ?? 0) > (view.game?.history.length ?? 0), 3000);
      assert.ok(pushed.game);
    } finally {
      live.close();
    }
  });

  test("with only live streams open, the server deals the next hand itself", async () => {
    const { code, view } = await headsUpTable();
    const live = await liveTable(code, ben);
    try {
      await live.next();
      const mover = view.game?.turn === 0 ? ana : ben;
      assert.equal((await act(code, mover, { type: "fold" })).status, 200);
      const dealt = await live.next((current) => current.game?.hand === 2, 12_000);
      assert.equal(dealt.game?.street, "preflop");
    } finally {
      live.close();
    }
  });

  test("the live stream needs a session, and a real table", async () => {
    const { body: created } = await createTable({ name: "Ana" });
    const signedOut = await fetch(`${BASE_URL}/api/tables/${created.code}/events`);
    assert.equal(signedOut.status, 401);
    const missing = await fetch(`${BASE_URL}/api/tables/00000000/events`, { headers: { cookie: ana } });
    assert.equal(missing.status, 404);
  });

  test("creating a table needs a name; chips and blinds are kept in range", async () => {
    const nameless = await createTable({ name: "   " });
    assert.equal(nameless.status, 400);
    assert.equal(nameless.body.error, "Enter your name.");

    const defaults = await createTable({ name: "Ana" });
    assert.equal(defaults.status, 200);
    const defaultView = (await readTable(defaults.body.code, ana)).body;
    assert.equal(defaultView.bb, 20);
    assert.equal(defaultView.stack, 1000);

    const clamped = await createTable({ name: "Ana", stack: 5, bb: 1 });
    const clampedView = (await readTable(clamped.body.code, ana)).body;
    assert.equal(clampedView.bb, 2);
    assert.equal(clampedView.stack, 20, "at least ten big blinds");
  });

  test("standing up: out of a hand you leave at once; in a hand you fold now if it is your turn and leave when it ends", async () => {
    const lobby = (await createTable({ name: "Ana" })).body;
    await join(lobby.code, ben, "Ben");
    assert.equal((await stand(lobby.code, ben)).status, 200);
    assert.deepEqual((await readTable(lobby.code, ana)).body.names, ["Ana"]);
    assert.equal((await stand(lobby.code, ben)).status, 403, "gone: Ben holds no seat any more");

    // Heads-up, Ana is on the button and posts the small blind, so she acts first preflop.
    const { code, view } = await headsUpTable();
    assert.equal(view.game?.turn, 0);
    assert.equal((await stand(code, ben)).status, 200, "Ben stands while it's Ana's turn");
    const stillSeated = (await readTable(code, ana)).body;
    assert.deepEqual(stillSeated.names, ["Ana", "Ben"], "Ben stays until the hand is over");
    const benActs = await act(code, ben, { type: "call" });
    assert.equal(benActs.status, 409);
    assert.equal(benActs.body.error, "You've stood up from this table.");

    await act(code, ana, { type: "call" }); // Ben's turn now: he folds at once and leaves
    const after = (await readTable(code, ana)).body;
    assert.deepEqual(after.names, ["Ana"]);
    assert.equal(after.game?.players.length, 1);
    assert.equal(after.game?.street, "done");
  });

  test("host, visitors and joining: one seat per account, found again on every visit", async () => {
    const created = await createTable({ name: "Ana", stack: 500, bb: 20 });
    assert.equal(created.status, 200);
    const { code } = created.body;
    assert.match(code, /^[0-9a-f]{8}$/);

    const host = (await readTable(code, ana)).body;
    assert.equal(host.you, 0);
    assert.equal(host.host, 0);
    assert.deepEqual(host.names, ["Ana"]);
    assert.equal(host.game, null);
    assert.equal(host.stack, 500);

    assert.equal((await readTable(code)).body.you, -1, "not seated: you see the lobby without a seat");

    const joined = await join(code, ben, "Ben");
    assert.equal(joined.status, 200);
    assert.equal(joined.body.view.you, 1);
    assert.deepEqual(joined.body.view.names, ["Ana", "Ben"]);
    assert.equal((await readTable(code, ben)).body.you, 1, "Ben's account finds his seat");

    const twice = await join(code, ben, "Ben again");
    assert.equal(twice.status, 409);
    assert.equal(twice.body.error, "You're already at this table.");
    const hostTwice = await join(code, ana, "Ana's friend");
    assert.equal(hostTwice.status, 409, "the host can't take a second seat either");
    assert.deepEqual((await readTable(code, ana)).body.names, ["Ana", "Ben"]);
    assert.equal((await join(code, visitor, "  ")).status, 400);
  });

  test("only the host deals, once, and not alone", async () => {
    const solo = (await createTable({ name: "Ana" })).body;
    const alone = await deal(solo.code, ana);
    assert.equal(alone.status, 409);
    assert.equal(alone.body.error, "Wait for at least one friend to join.");

    const { code } = (await createTable({ name: "Ana" })).body;
    await join(code, ben, "Ben");
    const early = await act(code, ana, { type: "check" });
    assert.equal(early.status, 409);
    assert.equal(early.body.error, "The game hasn't started yet.");

    const notHost = await deal(code, ben);
    assert.equal(notHost.status, 403);
    assert.equal(notHost.body.error, "Only the host can deal.");

    const dealt = await deal(code, ana);
    assert.equal(dealt.status, 200);
    assert.equal(dealt.body.view.game?.hand, 1);
    assert.equal(dealt.body.view.game?.street, "preflop");

    const again = await deal(code, ana);
    assert.equal(again.status, 409);
    assert.equal(again.body.error, "The game has already started.");

    const stranger = await act(code, visitor, { type: "check" });
    assert.equal(stranger.status, 403);
    assert.equal(stranger.body.error, "You're not seated at this table.");
  });

  test("a hand from deal to showdown, the next deal, and the turn clock", async () => {
    const { code, players } = await headsUpTable(1000);

    const anaView = (await readTable(code, ana)).body;
    const benView = (await readTable(code, ben)).body;
    const anaGame = anaView.game;
    const benGame = benView.game;
    assert(anaGame && benGame);
    assert(anaGame.players[0].cards.every(Boolean), "Ana sees her own cards");
    assert(anaGame.players[1].cards.every((card) => card === ""), "but not Ben's");
    assert(benGame.players[1].cards.every(Boolean), "Ben sees his own cards");
    assert(benGame.players[0].cards.every((card) => card === ""), "but not Ana's");
    assert.equal(anaGame.deck.length + benGame.deck.length, 0, "nobody receives the deck");
    assert.equal(anaView.turnMs, 30_000);
    assert(anaView.turnMsLeft > 0 && anaView.turnMsLeft <= 30_000);

    const waiting = players[1 - anaGame.turn];
    const outOfTurn = await act(code, waiting, { type: "call" });
    assert.equal(outOfTurn.status, 409);
    assert.equal(outOfTurn.body.error, "It's not your turn.");
    const unknown = await act(code, players[anaGame.turn], { type: "dance" });
    assert.equal(unknown.status, 400);
    assert.equal(unknown.body.error, "bad request");
    assert.equal((await postTable(code, ana, { op: "shuffle" })).status, 400);

    let game = anaGame;
    for (let step = 0; step < 20 && game.street !== "done"; step++) {
      const reply = await act(code, players[game.turn], { type: "call" });
      assert.equal(reply.status, 200, reply.text);
      assert(reply.body.view.game);
      game = reply.body.view.game;
    }
    assert.equal(game.street, "done");
    assert(game.winners.length > 0);
    assert.equal(
      game.players.reduce((sum, player) => sum + player.stack, 0),
      2000,
    );
    const benAtShowdown = (await readTable(code, ben)).body.game;
    assert(benAtShowdown?.players.every((player) => player.cards.every(Boolean)), "showdown cards are face up for everyone");
    for (const [cookie, name] of [
      [ana, "Ana"],
      [ben, "Ben"],
    ]) {
      const history = await request("/history", { cookie });
      assert(history.text.includes("FRIEND TABLE"), `the hand is in ${name}'s history`);
    }

    await sleep(5_500);
    const next = (await readTable(code, ben)).body.game;
    assert(next);
    assert.equal(next.hand, 2, "the next hand deals itself about 5 s later");
    assert.equal(next.street, "preflop");

    const historyBefore = next.history.length;
    const slowSeat = next.turn;
    await sleep(31_000);
    const afterTimeout = (await readTable(code, ana)).body;
    const timedOutLine = afterTimeout.game?.history[historyBefore] ?? "";
    assert(timedOutLine.includes(afterTimeout.names[slowSeat]), `the clock acted for the slow player: "${timedOutLine}"`);
    assert.match(timedOutLine, / (checks|folds)$/);
    assert(!afterTimeout.game?.players[slowSeat].sittingOut, "one missed turn doesn't sit you out");
  });

  test("sitting out: dealt out of the next hands until you're back", async () => {
    const created = (await createTable({ name: "Ana", stack: 500, bb: 20 })).body;
    const cy = await newSession("Cy");
    await join(created.code, ben, "Ben");
    await join(created.code, cy, "Cy");
    await deal(created.code, ana);
    const code = created.code;

    const out = await act(code, cy, { type: "sitOut" });
    assert.equal(out.status, 200, out.text);
    const cySeat = out.body.view.you;
    assert.equal(out.body.view.game?.players[cySeat].sittingOut, true);

    // Play the hand out; when it's Cy's turn the table checks or folds for her at once.
    // Who sits where: seat numbers follow the chairs, not the order people joined.
    const playerAt = new Map<number, string>();
    for (const cookie of [ana, ben, cy]) {
      playerAt.set((await readTable(code, cookie)).body.you, cookie);
    }
    let game: TableView["game"] = out.body.view.game;
    for (let step = 0; step < 20 && game && game.street !== "done"; step++) {
      assert.notEqual(game.turn, cySeat, "nobody waits for a player sitting out");
      game = (await act(code, playerAt.get(game.turn) ?? "", { type: "call" })).body.view.game;
    }
    await sleep(5_500);
    const nextHand = (await readTable(code, ana)).body.game;
    assert.equal(nextHand?.hand, 2);
    assert.deepEqual(nextHand?.players[cySeat].cards, [], "Cy isn't dealt in");

    const back = await act(code, cy, { type: "sitIn" });
    assert.equal(back.status, 200, back.text);
    assert.equal(back.body.view.game?.players[cySeat].sittingOut, false, "back: dealt in from the next hand");
  });

  test("late joiners sit out until the next hand; nine seats at most; names stay unique", async () => {
    const { code } = await headsUpTable();
    for (const name of ["Ana", "C", "D", "E", "F", "G", "H"]) {
      assert.equal((await join(code, await newSession(name), name)).status, 200, name);
    }
    const full = await join(code, visitor, "J");
    assert.equal(full.status, 409);
    assert.equal(full.body.error, "This table is full.");

    const view = (await readTable(code, ana)).body;
    // Seats run clockwise and each newcomer takes a chair well apart from the others, so they sit between earlier players.
    assert.deepEqual(view.names, ["Ana", "G", "Ana 2", "E", "D", "Ben", "F", "C", "H"]);
    const lateJoiners = view.game?.players.filter((player) => player.name !== "Ana" && player.name !== "Ben");
    assert.equal(lateJoiners?.length, 7);
    assert(lateJoiners?.every((player) => player.cards.length === 0));
  });

  test("rebuys: only once you're out of chips", async () => {
    const { code, players } = await headsUpTable(500);
    const tooEarly = await act(code, ana, { type: "rebuy" });
    assert.equal(tooEarly.status, 409);
    assert.equal(tooEarly.body.error, "You can rebuy once you're out of chips.");

    let busted = -1;
    for (let hand = 0; hand < 5 && busted < 0; hand++) {
      let game = (await readTable(code, ana)).body.game;
      assert(game);
      await act(code, players[game.turn], { type: "raise", amount: 1e9 });
      game = (await readTable(code, ana)).body.game;
      assert(game);
      if (game.street !== "done") {
        await act(code, players[game.turn], { type: "call" });
        game = (await readTable(code, ana)).body.game;
        assert(game);
      }
      busted = game.players.findIndex((player) => player.stack === 0);
      if (busted < 0) {
        await sleep(5_500); // a split pot: wait for the next deal and go again
      }
    }
    assert(busted >= 0, "someone busted");

    const rebuy = await act(code, players[busted], { type: "rebuy" });
    assert.equal(rebuy.status, 200, rebuy.text);
    const player = rebuy.body.view.game?.players[busted];
    assert.equal(player?.stack, 500);
    assert.equal(player?.rebuys, 1);
    assert.equal(player?.buyIn, 1000);
  });

  test("chat and reactions: seated players only, before and during the game", async () => {
    const lobby = (await createTable({ name: "Ana" })).body;
    const said = await postTable<Acted>(lobby.code, ana, { op: "chat", text: "  hi\n all  " });
    assert.equal(said.status, 200);
    assert.deepEqual(said.body.view.chat, [{ id: 1, name: "Ana", seat: 0, text: "hi all" }]);
    assert.deepEqual(said.body.view.bubbles, [{ seat: 0, text: "hi all", id: 1 }]);

    const outsider = await postTable<Acted>(lobby.code, visitor, { op: "chat", text: "let me in" });
    assert.equal(outsider.status, 403);
    assert.deepEqual((await readTable(lobby.code, visitor)).body.chat, [], "only players at the table read the chat");
    assert.equal((await postTable<Acted>(lobby.code, ana, { op: "chat", text: "   " })).status, 400);
    assert.equal((await postTable<Acted>(lobby.code, ana, { op: "chat", text: "again" })).status, 429, "too soon after the last one");

    const { code } = await headsUpTable();
    const reacted = await postTable<Acted>(code, ben, { op: "react", emoji: "🔥" });
    assert.equal(reacted.status, 200);
    assert.deepEqual(reacted.body.view.chat, [], "reactions are not chat lines");
    assert.deepEqual((await readTable(code, ana)).body.bubbles, [{ seat: 1, text: "🔥", id: 1 }]);
    assert.equal((await postTable<Acted>(code, ana, { op: "react", emoji: "<script>" })).status, 400);
  });

  test("unknown table codes are not found", async () => {
    for (const code of ["nothere1", "00000000", "ZZZZ%2e%2e"]) {
      const reply = await readTable(code);
      assert.equal(reply.status, 404, code);
      assert.equal(reply.body.error, "No table with that code.");
    }
  });
});

describe("guests", () => {
  type Acted = ErrorBody & { view: TableView };
  const GUESTS_CANNOT = "Guests can only join and play at friend tables. Create an account or sign in for everything else.";
  let host = "";

  const newTable = async () => (await request<ErrorBody & { code: string }>("/api/tables", { cookie: host, body: { name: "Host" } })).body.code;
  const readTable = (code: string, by: string) => request<TableView & ErrorBody>(`/api/tables/${code}`, { cookie: by });
  const join = (code: string, by: string, name: string, avatar?: string) =>
    request<Acted>(`/api/tables/${code}`, { cookie: by, body: { op: "join", name, avatar } });

  before(async () => {
    host = await newSession("Host");
  });

  test("a guest joins a friend table with a name and an avatar, and finds the seat again", async () => {
    const code = await newTable();
    const guest = await newGuest();
    const joined = await join(code, guest, "Cleo", "🐸");
    assert.equal(joined.status, 200, joined.text);
    assert.deepEqual(joined.body.view.names, ["Host", "Cleo"]);
    assert.equal(joined.body.view.avatars[1], "🐸");
    assert.equal((await readTable(code, guest)).body.you, 1);

    const nameless = await join(await newTable(), guest, "  ");
    assert.equal(nameless.status, 400, "a guest has no account name to fall back on");
  });

  test("a taken name gets a number; an unknown avatar becomes the first free one", async () => {
    const code = await newTable();
    const view = (await join(code, await newGuest(), "Host", "<script>")).body.view;
    assert.deepEqual(view.names, ["Host", "Host 2"]);
    assert.notEqual(view.avatars[1], view.avatars[0]);
    assert.notEqual(view.avatars[1], "<script>");
  });

  test("guests can only play at friend tables", async () => {
    const guest = await newGuest();
    const routes: [string, string][] = [
      ["POST", "/api/tables"],
      ["GET", "/api/settings"],
      ["PUT", "/api/settings"],
      ["GET", "/api/match"],
      ["GET", "/api/agents"],
      ["POST", "/api/models"],
      ["POST", "/api/models/check"],
      ["POST", "/api/hands"],
    ];
    for (const [method, path] of routes) {
      const reply = await request(path, { method, cookie: guest, body: method === "GET" ? undefined : { name: "Cleo" } });
      assert.equal(reply.status, 403, `${method} ${path}`);
      assert.equal(reply.body.error, GUESTS_CANNOT, `${method} ${path}`);
    }
    const again = await request("/api/auth/sign-in/anonymous", { cookie: guest, body: {} });
    assert.equal(again.status, 400, "already a guest");
  });

  test("a guest who creates an account keeps their seat, and the guest is gone", async () => {
    const code = await newTable();
    const guest = await newGuest();
    await join(code, guest, "Dev", "🦉");

    const signedUp = await request<AuthBody>("/api/auth/sign-up/email", {
      cookie: guest,
      body: { name: "Dev", email: uniqueEmail(), password: "longenough" },
      headers: CAPTCHA_HEADERS,
    });
    assert.equal(signedUp.status, 200, signedUp.text);
    const account = signedUp.cookie;
    const view = (await readTable(code, account)).body;
    assert.equal(view.you, 1, "the new account sits in the guest's seat");
    assert.deepEqual(view.names, ["Host", "Dev"]);
    assert.equal(view.avatars[1], "🦉");
    assert.equal((await request("/api/settings", { cookie: account })).status, 200, "a full account now");
    assert.equal((await readTable(code, guest)).status, 401, "the guest session went with the guest");
  });

  test("a guest who signs in to an account already at the table gives up the guest seat", async () => {
    const email = uniqueEmail();
    const owner = (await signUpEmail("Eve", email, "longenough")).cookie;
    const code = await newTable();
    await join(code, owner, "Eve");
    const guest = await newGuest();
    await join(code, guest, "Eve as guest");
    assert.deepEqual((await readTable(code, host)).body.names, ["Host", "Eve as guest", "Eve"]);

    const signedIn = await request<AuthBody>("/api/auth/sign-in/email", { cookie: guest, body: { email, password: "longenough" } });
    assert.equal(signedIn.status, 200, signedIn.text);
    const view = (await readTable(code, signedIn.cookie)).body;
    assert.deepEqual(view.names, ["Host", "Eve"], "one seat per account");
    assert.equal(view.you, 1);
  });
});
