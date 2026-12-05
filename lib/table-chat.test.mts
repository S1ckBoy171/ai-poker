// Run: npm test (Node's built-in test runner, no framework)
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { BUBBLE_MS, CHAT_GAP_MS, CHAT_KEEP, CHAT_MAX_LENGTH, chatViewFor, cleanMessage, isReaction, say } from "./table-chat.ts";
import type { TableData } from "./table-rules.ts";

const START = 1_000_000; // a made-up clock (epoch ms) the tests move forward by hand

/** A friend table, not dealt yet, with these players seated in order, one account each ("user-<name>"). */
function tableOf(names: string[]): TableData {
  const seats = names.map((name) => ({ name, userId: `user-${name}` }));
  return { stack: 1000, bb: 20, seats, game: null, turnAt: START };
}

describe("table chat", () => {
  test("seated players talk; everyone else is turned away", () => {
    const table = tableOf(["Ana", "Ben"]);
    assert.equal(say(table, "user-Ana", "gl all", START), null);
    assert.equal(say(table, "user-Ben", "you too", START), null);
    assert.equal(say(table, "user-Zed", "hi", START)?.status, 403);
    assert.deepEqual(chatViewFor(table, START).chat, [
      { id: 1, name: "Ana", seat: 0, text: "gl all" },
      { id: 2, name: "Ben", seat: 1, text: "you too" },
    ]);
  });

  test("messages are tidied, capped, and can't be empty", () => {
    assert.equal(cleanMessage("  nice\n\n hand\u0007 ​ "), "nice hand");
    assert.equal(cleanMessage("x".repeat(500)).length, CHAT_MAX_LENGTH);
    assert.equal(say(tableOf(["Ana"]), "user-Ana", cleanMessage("   "), START)?.status, 400);
  });

  test("one message per account every so often", () => {
    const table = tableOf(["Ana", "Ben"]);
    assert.equal(say(table, "user-Ana", "one", START), null);
    assert.equal(say(table, "user-Ana", "two", START + CHAT_GAP_MS - 1)?.status, 429);
    assert.equal(say(table, "user-Ben", "mine's fine", START + 1), null, "the limit is per account");
    assert.equal(say(table, "user-Ana", "two", START + CHAT_GAP_MS), null);
  });

  test(`only the last ${CHAT_KEEP} messages are kept`, () => {
    const table = tableOf(["Ana"]);
    for (let n = 1; n <= CHAT_KEEP + 5; n++) {
      assert.equal(say(table, "user-Ana", `line ${n}`, START + n * CHAT_GAP_MS), null);
    }
    const { chat } = chatViewFor(table, START);
    assert.equal(chat.length, CHAT_KEEP);
    assert.equal(chat[0].text, "line 6");
    assert.equal(chat.at(-1)?.text, `line ${CHAT_KEEP + 5}`);
  });

  test("reactions show over the seat for a moment, never in the chat, and are dropped once faded", () => {
    const table = tableOf(["Ana", "Ben"]);
    assert(isReaction("🔥"));
    assert(!isReaction("💩"));
    assert.equal(say(table, "user-Ben", "🔥", START, true), null);
    let view = chatViewFor(table, START + 1);
    assert.deepEqual(view.chat, []);
    assert.deepEqual(view.bubbles, [{ seat: 1, text: "🔥", id: 1 }]);
    assert.deepEqual(chatViewFor(table, START + BUBBLE_MS).bubbles, [], "faded");

    assert.equal(say(table, "user-Ana", "lol", START + BUBBLE_MS), null);
    assert.equal(table.chat?.length, 1, "the faded reaction is gone from storage");
    view = chatViewFor(table, START + BUBBLE_MS);
    assert.deepEqual(view.bubbles, [{ seat: 0, text: "lol", id: 2 }], "messages pop up over the seat too");
  });

  test("the newest line from a seat wins its bubble", () => {
    const table = tableOf(["Ana", "Ben"]);
    say(table, "user-Ben", "hmm", START);
    say(table, "user-Ben", "😬", START + CHAT_GAP_MS, true);
    assert.deepEqual(chatViewFor(table, START + CHAT_GAP_MS).bubbles, [{ seat: 1, text: "😬", id: 2 }]);
  });

  test("someone who left keeps their name in the chat but has no seat (and no bubble)", () => {
    const table = tableOf(["Ana", "Ben"]);
    say(table, "user-Ana", "gotta go", START);
    say(table, "user-Ben", "bye", START);
    table.seats.splice(0, 1); // Ana leaves; Ben moves up to seat 0
    const view = chatViewFor(table, START);
    assert.deepEqual(view.chat, [
      { id: 1, name: "Ana", seat: -1, text: "gotta go" },
      { id: 2, name: "Ben", seat: 0, text: "bye" },
    ]);
    assert.deepEqual(view.bubbles, [{ seat: 0, text: "bye", id: 2 }]);
  });
});
