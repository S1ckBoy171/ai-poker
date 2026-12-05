// Run: npm test
import assert from "node:assert/strict";
import { test } from "node:test";
import { act, newGame, startHand, viewFor, type Game } from "./poker.ts";
import { checkSeatView } from "./seat-view.ts";
import { briefing, turnOptions } from "./turn-rules.ts";

const freshHand = () => startHand(newGame(["Mine", "Opus", "Sol", "Grok"], 1000, 20));

/** The hand as the seat to act sees it, sent through JSON the way the browser sends it. */
const sent = (game: Game) => JSON.parse(JSON.stringify(viewFor(game, game.turn)));

test("the seat's own view of a hand passes and gives the same options and briefing", () => {
  let game = freshHand();
  game = act(game, { type: "call" });
  const checked = checkSeatView(sent(game));
  assert.ok(checked);
  assert.deepEqual(turnOptions(checked), turnOptions(game));
  assert.equal(briefing(checked), briefing(game));
});

test("other seats' cards and the deck are dropped even when the browser sends them", () => {
  const game = freshHand();
  const checked = checkSeatView(JSON.parse(JSON.stringify(game)));
  assert.ok(checked);
  assert.deepEqual(checked.deck, []);
  checked.players.forEach((player, seat) => {
    if (seat === game.turn) {
      assert.deepEqual(player.cards, game.players[seat].cards);
    } else {
      assert.deepEqual(player.cards, ["", ""]);
    }
  });
});

test("a hand that isn't a live turn is rejected", () => {
  const game = freshHand();
  const view = sent(game);
  const broken = [
    null,
    "game",
    { ...view, players: view.players.slice(0, 1) },
    { ...view, turn: -1 },
    { ...view, turn: 9 },
    { ...view, street: "done" },
    { ...view, board: ["As"] },
    { ...view, currentBet: -5 },
    { ...view, history: "Opus raises" },
    { ...view, players: view.players.map((player: Game["players"][number]) => ({ ...player, stack: "lots" })) },
  ];
  for (const raw of broken) {
    assert.equal(checkSeatView(raw), null, JSON.stringify(raw)?.slice(0, 80));
  }
});

test("the seat to act must hold its own two cards and be able to act", () => {
  const game = freshHand();
  const view = sent(game);
  const withPlayer = (patch: object) => ({
    ...view,
    players: view.players.map((player: object, seat: number) => (seat === view.turn ? { ...player, ...patch } : player)),
  });
  assert.equal(checkSeatView(withPlayer({ cards: ["", ""] })), null);
  assert.equal(checkSeatView(withPlayer({ cards: ["As", "Xx"] })), null);
  assert.equal(checkSeatView(withPlayer({ folded: true })), null);
  assert.equal(checkSeatView(withPlayer({ allIn: true })), null);
});
