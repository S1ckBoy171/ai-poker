// Run: npm test
import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULTS, type Config } from "./config.ts";
import {
  applyDecision,
  blindsForHand,
  botTableRules,
  botTableSeats,
  claimTurn,
  dealNext,
  holdsTurn,
  humanMove,
  humanTimeUp,
  isMatchOver,
  matchView,
  newMatch,
  nextStep,
  pause,
  resume,
  results,
  syncBotTable,
  type Decision,
  type MatchData,
  type MatchRules,
  type MatchSeat,
} from "./matches.ts";
import { houseBot, type Action } from "./poker.ts";

const RULES: MatchRules = {
  stack: 1000,
  bb: 20,
  rebuy: false,
  topOff: false,
  reveal: false,
  humanTurnMs: 15_000,
  nextHandMs: 0,
  minAiTurnMs: 0,
  blindsUpEvery: 0,
  handCap: 0,
  watchHands: 0,
};

const strictSeat = (name: string): MatchSeat => ({ kind: "strict", name, provider: "anthropic", model: "claude-haiku-5-5", effort: "low", prompt: "Play well.", turnSeconds: 15 });

const decision = (action: Action, patch: Omit<Partial<Decision>, "action"> = {}): Decision & { action: Action } => ({ calls: 1, rejected: 0, timedOut: false, ms: 5, ...patch, action });

/** Every chip at the table: stacks, plus what is in the pot while a hand is being played. */
const chipsInPlay = (data: MatchData) => data.game.players.reduce((sum, player) => sum + player.stack + (data.game.street === "done" ? 0 : player.committed), 0);

const callAlong = (): Action => ({ type: "call" }); // nobody ever raises or busts

/** Drive a match the way the step route does, with the house bot answering every AI turn. Returns the hands it finished. */
function playOut(data: MatchData, choose: (data: MatchData) => Action = (data) => houseBot(data.game), maxSteps = 20_000): number {
  let now = 1_000;
  let finished = 0;
  for (let step = 0; step < maxSteps; step++) {
    now += 10;
    const plan = nextStep(data, now);
    if (plan.type === "over" || plan.type === "paused") {
      return finished;
    }
    if (plan.type === "deal") {
      finished += dealNext(data, Math.max(now, plan.at)) ? 1 : 0;
    } else if (plan.type === "ai") {
      claimTurn(data, now, 15_000);
      finished += applyDecision(data, decision(choose(data)), now) ? 1 : 0;
    } else {
      throw new Error(`unexpected plan ${plan.type}`);
    }
  }
  throw new Error("the match never ended");
}

test("an AI-only freezeout plays to one winner, and no chips are made or lost on the way", () => {
  for (let run = 0; run < 20; run++) {
    const data = newMatch("tournament", ["Ana", "Ben", "Cleo", "Dev"].map(strictSeat), { ...RULES, blindsUpEvery: 5 }, 0);
    const total = chipsInPlay(data);
    playOut(data);
    assert.ok(isMatchOver(data));
    assert.equal(chipsInPlay(data), total);
    const [first, ...rest] = results(data);
    assert.equal(first.place, 1);
    assert.equal(first.chips, total);
    assert.ok(rest.every((row) => row.chips === 0 && row.place > 1));
    assert.ok(data.bustedAt.filter((hand) => hand !== null).length === 3, "every loser has a bust hand");
  }
});

test("blinds double on schedule and the hand cap ends the match", () => {
  const rules = { ...RULES, blindsUpEvery: 3, handCap: 7, stack: 1_000_000 };
  assert.deepEqual([1, 3, 4, 6, 7, 10].map((hand) => blindsForHand(rules, hand)), [20, 20, 40, 40, 80, 160]);
  const data = newMatch("tournament", ["Ana", "Ben"].map(strictSeat), rules, 0);
  playOut(data, callAlong);
  assert.equal(data.game.hand, 7);
  assert.equal(data.game.bb, 80);
  assert.ok(data.log.some((entry) => entry.text === "Hand #4 · blinds up to 20/40"));
  assert.ok(isMatchOver(data));
});

test("a match nobody plays in pauses every watchHands hands, and resumes for another stretch", () => {
  const data = newMatch("bots", ["Ana", "Ben"].map(strictSeat), { ...RULES, watchHands: 3 }, 0);
  playOut(data, callAlong);
  assert.equal(data.game.hand, 3);
  assert.match(data.paused ?? "", /3 hands played/);
  assert.ok(resume(data, 5_000));
  playOut(data, callAlong);
  assert.equal(data.game.hand, 6);
});

test("an AI turn is claimed once: a live lease makes other steps wait, an expired one lets them play it", () => {
  const data = newMatch("tournament", ["Ana", "Ben", "Cleo"].map(strictSeat), RULES, 0);
  assert.equal(nextStep(data, 10).type, "ai");
  claimTurn(data, 10, 15_000);
  const lease = data.lease!;
  assert.equal(nextStep(data, 20).type, "busy");
  assert.equal(nextStep(data, lease.until + 1).type, "ai", "a crashed request's lease runs out");
  assert.ok(holdsTurn(data, lease));
  applyDecision(data, decision({ type: "fold" }), 30);
  assert.equal(holdsTurn(data, lease), false, "once the seat has moved, a late answer for that turn is dropped");
  assert.equal(data.lease, null);
});

test("your turn: only then can you move; when your clock runs out you check or fold and the match pauses", () => {
  const config: Config = { ...DEFAULTS, seats: 3, playing: true };
  const data = newMatch("bots", botTableSeats(config), botTableRules(config), 0);
  // play AI turns until it is the human's
  while (nextStep(data, 0).type === "ai") {
    claimTurn(data, 0, 1000);
    applyDecision(data, decision({ type: "call" }), 0);
  }
  const plan = nextStep(data, 0);
  assert.equal(plan.type, "human");
  const seat = data.game.turn;
  const timedOut = structuredClone(data);
  humanTimeUp(timedOut, 99_000);
  assert.equal(timedOut.paused, "You ran out of time");
  assert.notEqual(timedOut.game.history.length, data.game.history.length);

  assert.ok(humanMove(data, { type: "call" }, 10));
  assert.equal(data.game.players[seat].last !== undefined, true);
  if (data.game.street !== "done" && data.game.turn !== seat) {
    assert.equal(humanMove(data, { type: "call" }, 20), null, "not your turn");
  }
});

test("only a table you play at can be paused; switching to watching unpauses it", () => {
  const playing: Config = { ...DEFAULTS, seats: 3, playing: true };
  const data = newMatch("bots", botTableSeats(playing), botTableRules(playing), 0);
  assert.ok(pause(data, ""));
  syncBotTable(data, { ...playing, playing: false });
  assert.equal(data.paused, null);
  assert.equal(pause(data, ""), false);
  assert.equal(data.rules.watchHands, 100);
});

test("the view never holds the deck, nor others' cards unless reveal is on; reasons wait for the hand to end", () => {
  const config: Config = { ...DEFAULTS, seats: 4, playing: true };
  const data = newMatch("bots", botTableSeats(config), botTableRules(config), 0);
  const human = 0;
  const hidden = matchView("m", "running", data, 0);
  assert.deepEqual(hidden.game.deck, []);
  hidden.game.players.forEach((player, seat) => {
    assert.ok(seat === human ? player.cards.every(Boolean) : player.cards.every((card) => card === ""));
  });
  data.rules.reveal = true;
  assert.ok(matchView("m", "running", data, 0).game.players.every((player) => player.cards.every(Boolean)));

  const seat = data.game.turn;
  if (seat !== human) {
    claimTurn(data, 0, 1000);
    applyDecision(data, decision({ type: "call" }, { why: "pot odds", say: "I call" }), 0);
    const live = matchView("m", "running", data, 0).log.find((entry) => entry.say === "I call");
    assert.ok(live && !live.why);
  }
});
