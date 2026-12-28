import { expect, type Browser, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";

/** Create an email account through the login page; ends on the home page, signed in. */
export async function signUp(page: Page, name: string) {
  await page.goto("/login");
  await page.getByRole("tab", { name: "Email" }).click();
  await page.getByRole("button", { name: "Create account", exact: true }).click();
  await page.getByLabel("Name").fill(name);
  await page.getByLabel("Email").fill(`e2e-${randomUUID()}@example.com`);
  await page.getByLabel("Password (8 or more characters)").fill("longenough");
  await page.getByRole("button", { name: "CREATE ACCOUNT", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
}

/** A new signed-in player in their own browser context (own cookies), like a second person on another device. */
export async function newPlayer(browser: Browser, name: string) {
  const context = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": `10.9.${Math.floor(Math.random() * 256)}.${Math.floor(Math.random() * 256)}` } });
  const page = await context.newPage();
  page.on("dialog", (dialog) => dialog.accept()); // "leave the table?" when a test ends mid-hand
  await signUp(page, name);
  return page;
}
