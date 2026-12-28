import { defineConfig, devices } from "@playwright/test";

// Browser tests (e2e/): click through the app in Chromium against a running server, like the API tests:
//   npm run build && npm start
//   npm run test:e2e        (BASE_URL for another address; PLAYWRIGHT_CHROMIUM_PATH to use an installed Chrome)
// No AI provider is called: with no keys saved, the house bots play every AI seat.
export default defineConfig({
  testDir: "e2e",
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: true,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: process.env.BASE_URL ?? "http://127.0.0.1:3000",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    launchOptions: process.env.PLAYWRIGHT_CHROMIUM_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH } : {},
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
    { name: "phone", use: { ...devices["Pixel 7"] }, grep: /@phone/ },
  ],
});
