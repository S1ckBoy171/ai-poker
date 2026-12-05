// Run: npm test (Node's built-in test runner, no framework)
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { AVATARS, cleanAvatar, freeAvatar } from "./avatars.ts";
import { GUEST_TTL_MS, isExpiredGuest, isGuest } from "./guest-rules.ts";

describe("guests", () => {
  const madeAt = new Date(1_000_000);

  test("only users the anonymous plugin marks are guests", () => {
    assert.equal(isGuest({ isAnonymous: true, createdAt: madeAt }), true);
    assert.equal(isGuest({ isAnonymous: false, createdAt: madeAt }), false);
    assert.equal(isGuest({ isAnonymous: null, createdAt: madeAt }), false, "accounts made before guests existed");
  });

  test("a guest lasts a day; an account never expires", () => {
    const guest = { isAnonymous: true, createdAt: madeAt };
    assert.equal(isExpiredGuest(guest, madeAt.getTime() + GUEST_TTL_MS - 1), false);
    assert.equal(isExpiredGuest(guest, madeAt.getTime() + GUEST_TTL_MS), true);
    assert.equal(isExpiredGuest({ ...guest, createdAt: madeAt.toISOString() }, madeAt.getTime() + GUEST_TTL_MS), true, "dates as JSON strings too");
    assert.equal(isExpiredGuest({ isAnonymous: false, createdAt: madeAt }, madeAt.getTime() + 10 * GUEST_TTL_MS), false);
  });
});

describe("avatars", () => {
  test("only listed avatars are kept", () => {
    assert.equal(cleanAvatar(AVATARS[3]), AVATARS[3]);
    for (const bad of ["", "x", "<img>", 5, null, undefined, ["🦊"]]) {
      assert.equal(cleanAvatar(bad), "", String(bad));
    }
  });

  test("the default avatar is the first one nobody has", () => {
    assert.equal(freeAvatar([]), AVATARS[0]);
    assert.equal(freeAvatar([AVATARS[0], "", AVATARS[2]]), AVATARS[1]);
    assert.equal(freeAvatar(AVATARS), AVATARS[0], "all taken: share the first");
  });
});
