import { defineConfig, devices } from "@playwright/test";

const port = process.env.REDPOLL_TEST_PORT ?? "4197";
export default defineConfig({
  testDir: "./tests/browser",
  globalSetup: process.env.REDPOLL_UI_ONLY
    ? undefined
    : "./tests/browser/runtime-setup.ts",
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  reporter: "list",
  use: {
    baseURL: `http://127.0.0.1:${port}`,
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
