// Run: npm test
import assert from "node:assert/strict";
import { test } from "node:test";
import { newAgentLayout, type SavedAgent } from "./built-agents.ts";
import { STOCK_PERSONA, checkTournamentInput, type TournamentInput } from "./tournaments.ts";

const agent = (id: string, name: string): SavedAgent => ({
  id,
  name,
  prompt: `${name} plays tight.`,
  provider: "anthropic",
  model: "claude-haiku-5-5",
  effort: "low",
  layout: newAgentLayout(),
  updatedAt: "2026-12-28T00:00:00.000Z",
});
const MINE = [agent("a1", "Shark"), agent("a2", "Rock")];

const input = (patch: Partial<TournamentInput> = {}): TournamentInput => ({
  seats: [
    { kind: "agent", agentId: "a1" },
    { kind: "model", provider: "openrouter", model: "x-ai/grok-4.7", effort: "default" },
  ],
  stack: 1000,
  bb: 20,
  blindsUpEvery: 10,
  handCap: 200,
  turnSeconds: 15,
  reveal: true,
  ...patch,
});

test("a tournament copies each agent's prompt and model, and gives plain models the stock persona", () => {
  const checked = checkTournamentInput(input(), MINE);
  assert.ok(checked.ok);
  const [shark, grok] = checked.seats;
  assert.deepEqual(shark, { kind: "strict", name: "Shark", agentId: "a1", provider: "anthropic", model: "claude-haiku-5-5", effort: "low", prompt: "Shark plays tight.", turnSeconds: 15 });
  assert.equal(grok.kind === "strict" && grok.prompt, STOCK_PERSONA);
  assert.equal(grok.name, "grok-4.7");
  assert.deepEqual(checked.providers.sort(), ["anthropic", "openrouter"]);
  assert.equal(checked.rules.rebuy, false, "a freezeout");
  assert.equal(checked.rules.handCap, 200);
});

test("the same agent twice gets numbered names", () => {
  const checked = checkTournamentInput(input({ seats: [{ kind: "agent", agentId: "a1" }, { kind: "agent", agentId: "a1" }] }), MINE);
  assert.ok(checked.ok);
  assert.deepEqual(
    checked.seats.map((seat) => seat.name),
    ["Shark", "Shark 2"],
  );
});

test("bad setups are refused with the reason", () => {
  const cases: [Partial<TournamentInput> | unknown, RegExp][] = [
    [{ seats: [{ kind: "agent", agentId: "a1" }] }, /2 to 9 players/],
    [{ seats: Array(10).fill({ kind: "agent", agentId: "a1" }) }, /2 to 9 players/],
    [{ seats: [{ kind: "agent", agentId: "a1" }, { kind: "agent", agentId: "someone-elses" }] }, /^Seat 2: that agent isn't one of yours/],
    [{ seats: [{ kind: "model", provider: "openai", model: "gpt-6-luna", effort: "low" }, { kind: "model", provider: "openai", model: "gpt-6-sol", effort: "low" }] }, /at least one of your saved agents/],
    [{ seats: [{ kind: "agent", agentId: "a1" }, { kind: "model", provider: "google", model: "x", effort: "low" }] }, /^Seat 2: pick a provider/],
    [{ seats: [{ kind: "agent", agentId: "a1" }, { kind: "model", provider: "openai", model: "  ", effort: "low" }] }, /^Seat 2: pick a model/],
    [{ turnSeconds: 7 }, /^Pick a turn time/],
    [{ bb: 1 }, /big blind/],
    [{ stack: 100 }, /10 big blinds/],
    [{ handCap: 0 }, /hand cap/],
    [{ handCap: 501 }, /hand cap/],
    [{ blindsUpEvery: -1 }, /Blinds go up/],
  ];
  for (const [patch, reason] of cases) {
    const checked = checkTournamentInput({ ...input(), ...(patch as object) }, MINE);
    assert.equal(checked.ok, false, JSON.stringify(patch).slice(0, 80));
    assert.match(checked.ok ? "" : checked.error, reason);
  }
  assert.equal(checkTournamentInput("nope", MINE).ok, false);
});
