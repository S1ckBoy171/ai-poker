// Run: npm test
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { act, addPlayer, handRecord, legalize, newGame, startHand, type Action, type Game, type HandRecord } from "./poker.ts";
import { replaySteps } from "./replay.ts";
import { playerStats } from "./hand-stats.ts";

function play(game: Game, ...actions: Action[]): Game {
  return actions.reduce((current, action) => act(current, legalize(current, action)), game);
}

function checkDown(game: Game): Game {
  let current = game;
  while (current.street !== "done") {
    current = play(current, { type: "call" });
  }
  return current;
}

const totalStacks = (step: { seats: { stack: number; bet: number }[]; pot: number }) =>
  step.seats.reduce((sum, seat) => sum + seat.stack + seat.bet, step.pot);

describe("hand actions", () => {
  test("blinds and every action are kept in order, with the chips each one added", () => {
    const game = play(startHand(newGame(["A", "B", "C"], 1000, 20)), { type: "raise", amount: 60 }, { type: "fold" }, { type: "call" });
    const types = game.actions!.map((step) => `${game.players[step.seat].name} ${step.type} ${step.added}`);
    // 3 players: dealer A is seat 1 after the first move of the button; read the names rather than assume seats
    assert.equal(types.length, 5);
    assert.deepEqual(
      game.actions!.map((step) => step.type),
      ["small blind", "big blind", "raise", "fold", "call"],
    );
    assert.equal(game.actions![2].to, 60);
    assert.equal(game.actions![4].added, 40, "the big blind calls 40 more");
    assert.equal(game.actions![4].street, "preflop");
  });

  test("an opening bet after the flop is a bet, and a new hand starts a fresh list", () => {
    let game = play(startHand(newGame(["A", "B"], 1000, 20)), { type: "call" }, { type: "check" });
    game = play(game, { type: "raise", amount: 40 });
    assert.deepEqual(game.actions!.at(-1), { seat: game.actions!.at(-1)!.seat, street: "flop", type: "bet", added: 40, to: 40, allIn: false });
    const next = startHand(checkDown(game));
    assert.equal(next.actions!.length, 2, "only the new blinds");
  });

  test("seats in the list follow players when someone joins mid-hand", () => {
    const game = play(startHand(newGame(["A", "B"], 1000, 20)), { type: "call" });
    const before = game.actions!.map((step) => game.players[step.seat].name);
    const joined = addPlayer(game, "New", 1000, 0);
    assert.deepEqual(
      joined.actions!.map((step) => joined.players[step.seat].name),
      before,
    );
  });
});

describe("replay", () => {
  const finished = (ownSeat: number) => {
    const game = checkDown(play(startHand(newGame(["Ana", "Ben", "Cy"], 1000, 20)), { type: "raise", amount: 60 }, { type: "call" }, { type: "fold" }));
    return handRecord(game, ownSeat);
  };

  test("one step for the deal, each blind and action, each street, and the result; no chips appear or vanish", () => {
    const hand = finished(0);
    const steps = replaySteps(hand)!;
    assert(steps);
    const streets = steps.map((step) => step.street);
    assert.equal(streets[0], "preflop");
    assert.equal(streets.at(-1), "showdown");
    for (const street of ["flop", "turn", "river"]) {
      assert(streets.includes(street as never), `has a ${street} step`);
    }
    assert.equal(steps.length, 1 + hand.actions!.length + 3 + 1);
    const chips = totalStacks(steps[0]);
    for (const step of steps) {
      assert.equal(totalStacks(step), chips, step.caption);
    }
    assert.deepEqual(
      steps.at(-1)!.seats.map((seat) => seat.stack),
      hand.players.map((player) => player.stack),
    );
    assert.equal(steps.find((step) => step.street === "flop")!.board.length, 3);
    assert.equal(steps.at(-1)!.board.length, 5);
  });

  test("your cards show from the deal; others only if shown at the end", () => {
    const hand = finished(0);
    const steps = replaySteps(hand)!;
    const youAt = hand.players.findIndex((player) => player.you);
    steps[0].seats.forEach((seat, k) => {
      assert.equal(seat.cards.every(Boolean), k === youAt, seat.name);
    });
    const end = steps.at(-1)!;
    end.seats.forEach((seat, k) => assert.equal(seat.cards.every(Boolean), hand.players[k].cards.length > 0));
  });

  test("an all-in run-out deals the remaining streets after the last action", () => {
    const game = play(startHand(newGame(["A", "B"], 1000, 20)), { type: "raise", amount: 1000 }, { type: "call" });
    assert.equal(game.street, "done");
    const steps = replaySteps(handRecord(game, -1))!;
    assert.deepEqual(
      steps.slice(-4).map((step) => step.street),
      ["flop", "turn", "river", "showdown"],
    );
    assert(steps.at(-1)!.caption.includes("wins"));
  });

  test("the AIs' reasons, saved by history line, show on the steps of the moves they explain", () => {
    let game = play(startHand(newGame(["Ana", "Ben"], 1000, 20)), { type: "call" }, { type: "check" });
    game = play(game, { type: "raise", amount: 40 }, { type: "call" });
    game = checkDown(game);
    const lineOf = (text: string) => game.history.findIndex((line) => line.endsWith(text));
    const flopBet = lineOf("bets 40");
    const flopBettor = game.history[flopBet].split(" ")[1];
    const preflopCall = lineOf("calls 10");
    const caller = game.history[preflopCall].split(" ")[1];
    const hand = handRecord(game, -1, [
      { line: preflopCall, name: caller, why: "Cheap to see a flop." },
      { line: flopBet, name: flopBettor, why: "I hit the flop." },
      { line: flopBet + 1, name: flopBettor, why: "Not mine: the other player made this move." },
    ]);
    const withReasons = replaySteps(hand)!.filter((step) => step.reason);
    assert.deepEqual(
      withReasons.map((step) => [step.caption, step.reason]),
      [
        [`${caller} calls 10`, "Cheap to see a flop."],
        [`${flopBettor} bets 40`, "I hit the flop."],
      ],
    );
  });

  test("hands saved without reasons replay without them", () => {
    const hand = finished(0);
    delete hand.reasons;
    assert(replaySteps(hand)!.every((step) => !step.reason));
  });

  test("hands saved before replays existed have none", () => {
    const old: HandRecord = { number: 1, board: [], history: [], players: [{ name: "A", cards: [], delta: 0, stack: 1000 }], winners: [] };
    assert.equal(replaySteps(old), null);
  });
});

describe("stats", () => {
  test("VPIP counts calls, bets and raises preflop, not blinds; won counts pots taken; rows by you, model, name", () => {
    // Heads-up: the dealer (small blind) calls, the big blind checks, then both check down.
    const game = checkDown(play(startHand(newGame(["Human", "Bot"], 1000, 20)), { type: "call" }, { type: "check" }));
    const caller = game.actions!.find((step) => step.type === "call")!.seat;
    const hand = handRecord(game, 0);
    hand.players = hand.players.map((player) => (player.you ? player : { ...player, model: "claude-opus-5-5" }));

    const stats = playerStats([hand, hand]);
    const you = stats.find((row) => row.kind === "you")!;
    const bot = stats.find((row) => row.kind === "model")!;
    assert.equal(bot.label, "claude-opus-5-5");
    assert.equal(you.hands, 2);
    assert.equal(caller === 0 ? you.vpip : bot.vpip, 2, "the caller played voluntarily");
    assert.equal(caller === 0 ? bot.vpip : you.vpip, 0, "the big blind's check is not VPIP");
    const winnerName = hand.winners[0].name;
    assert.equal((winnerName === "Human" ? you : bot).won, 2);
    assert.equal(you.net + bot.net, 0);
    assert.equal(you.bbPer100, (hand.players.find((player) => player.you)!.delta / 20) * 100);
  });

  test("older hands without actions read VPIP from the text log, and the seat named Human is you", () => {
    const old: HandRecord = {
      number: 1,
      board: [],
      history: ["preflop: Human posts small blind 10", "preflop: Opus 5.5 posts big blind 20", "preflop: Human raises to 60", "preflop: Opus 5.5 folds", "Human wins 80"],
      players: [
        { name: "Human", cards: ["As", "Kd"], delta: 20, stack: 1020 },
        { name: "Opus 5.5", cards: [], delta: -20, stack: 980 },
      ],
      winners: [{ name: "Human", amount: 80, hand: "", cards: [] }],
    };
    const stats = playerStats([old, { nonsense: true } as unknown as HandRecord]);
    assert.deepEqual(
      stats.map(({ label, hands, vpip, won, net, bbPer100 }) => ({ label, hands, vpip, won, net, bbPer100 })),
      [
        { label: "Opus 5.5", hands: 1, vpip: 0, won: 0, net: -20, bbPer100: undefined },
        { label: "You", hands: 1, vpip: 1, won: 1, net: 20, bbPer100: undefined },
      ],
    );
  });
});
