import { defineConfig, devices } from "@playwright/test";

const port = process.env.REDPOLL_TEST_PORT ?? "4197";
// The console walks a recorded replay at a human pace by default. Tests that
// are not about pacing start with the walk switched off, so a suite that
// asserts verdicts does not pay 0.6 s per recorded event; the two tests that
// measure the walk select a pace through the settings UI instead.
const instant = JSON.stringify({ pace: "instant" });
const testPrefs = {
  cookies: [],
  origins: [`http://127.0.0.1:${port}`, "http://redpoll.test"].map(
    (origin) => ({
      origin,
      localStorage: [{ name: "redpoll.prefs", value: instant }],
    }),
  ),
};
export default defineConfig({
  testDir: "./tests/browser",
  globalSetup: process.env.REDPOLL_UI_ONLY
    ? undefined
    : "./tests/browser/runtime-setup.ts",
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  reporter: "list",
  // A recorded replay is walked at a human pace (600 ms per step by default),
  // so assertions that wait for the verdict need longer than the 5 s default.
  expect: { timeout: 15_000 },
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    storageState: testPrefs,
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "desktop",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1280, height: 850 },
      },
    },
    {
      name: "mobile",
      use: { ...devices["Pixel 7"], defaultBrowserType: "chromium" },
    },
  ],
});
