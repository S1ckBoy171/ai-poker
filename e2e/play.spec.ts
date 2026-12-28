import { expect, test } from "@playwright/test";
import { newPlayer } from "./helpers";

test("sign up, sit at the Bots table and play a hand against the house bots @phone", async ({ browser }) => {
  const page = await newPlayer(browser, "Player");
  // Fast bots, so the hand doesn't wait on their thinking pauses (the same setting as in the table settings).
  const saved = await page.evaluate(async () => {
    const response = await fetch("/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ config: { speed: "fast" } }) });
    return response.status;
  });
  expect(saved).toBe(200);
  await page.goto("/play");
  await expect(page.getByText(/house bots are playing/i)).toBeVisible();
  await expect(page.locator("body")).toContainText("Hand #1");

  // Wait for our turn (the bots act first or after us), then fold or check.
  const fold = page.getByRole("button", { name: /^Fold/ });
  const check = page.getByRole("button", { name: /^Check/ });
  await expect(fold.or(check).first()).toBeVisible({ timeout: 30_000 });
  await ((await fold.isVisible()) ? fold : check).click();
  await expect(fold.or(check)).toHaveCount(0);

  // The game carries on by itself and deals the next hand.
  await expect(page.locator("body")).toContainText("Hand #2", { timeout: 60_000 });
});

test("two friends at a friend table: create, join by link, deal, and see each other's moves", async ({ browser }) => {
  const ana = await newPlayer(browser, "Ana");
  await ana.getByRole("tab", { name: "Play with Friends" }).click();
  await ana.getByLabel("Your name").fill("Ana");
  await ana.getByRole("button", { name: "CREATE TABLE" }).click();
  await expect(ana).toHaveURL(/\/t\/[0-9a-f]{8}$/);
  const tableUrl = ana.url();
  await expect(ana.getByRole("button", { name: "WAITING FOR A FRIEND…" })).toBeDisabled();

  const ben = await newPlayer(browser, "Ben");
  await ben.goto(tableUrl);
  await ben.getByLabel("Your name").fill("Ben");
  await ben.getByRole("button", { name: "JOIN" }).click();

  // Ana's page learns Ben sat down without a reload, and she deals.
  await ana.getByRole("button", { name: "DEAL CARDS" }).click();
  await expect(ana.locator("body")).toContainText("Hand #1");
  await expect(ben.locator("body")).toContainText("Hand #1");

  // Whoever is first to act calls; the other player's page shows it's now their turn.
  const anaCall = ana.getByRole("button", { name: /^Call/ });
  const benCall = ben.getByRole("button", { name: /^Call/ });
  await expect.poll(async () => (await anaCall.isVisible()) || (await benCall.isVisible())).toBe(true); // two pages: no .or()
  const anaFirst = await anaCall.isVisible();
  const [first, second] = anaFirst ? [ana, ben] : [ben, ana];
  await first.getByRole("button", { name: /^Call/ }).click();
  await expect(second.getByRole("button", { name: /^Check/ })).toBeVisible();
  await second.getByRole("button", { name: /^Check/ }).click();
  await expect(first.getByText(/flop/i).first()).toBeVisible();
});

test("every home tab and page opens without a browser error", async ({ browser }) => {
  const page = await newPlayer(browser, "Visitor");
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => message.type() === "error" && errors.push(message.text()));

  for (const tab of ["Play with Friends", "Build Your Agent", "Tournaments", "Bots"]) {
    await page.getByRole("tab", { name: tab }).click();
    await expect(page.getByRole("tabpanel")).toBeVisible();
  }
  await expect(page.locator(".react-flow")).toHaveCount(0); // the canvas belongs to its own tab, not this one
  await page.getByRole("tab", { name: "Build Your Agent" }).click();
  await expect(page.locator(".react-flow")).toBeVisible();

  await page.goto("/history");
  await expect(page.getByRole("heading").first()).toBeVisible();
  await page.goto("/keys");
  await expect(page.getByText("SAVED KEYS")).toBeVisible();
  expect(errors).toEqual([]);
});
