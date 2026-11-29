import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import type { Run } from "../../apps/runtime/replay.ts";

const openTab = (page: import("@playwright/test").Page, name: string) =>
  page.getByRole("tab", { name: new RegExp(`^${name}`) }).click();

const sample = (name: string): Run =>
  JSON.parse(
    readFileSync(new URL(`../../traces/${name}.json`, import.meta.url), "utf8"),
  );

test("dashboard charts read replay history and open the selected evidence", async ({
  page,
}, info) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const breaking = sample("breaking");
  breaking.plan = {
    source: "model",
    order: ["legacy", "compatible"],
    model: "anthropic/claude-haiku-5-5",
    attemptedModels: ["openai/gpt-6.2-sol", "anthropic/claude-haiku-5-5"],
    usage: { input: 45, output: 12 },
    durationMs: 178,
  };
  const additive = sample("additive");
  let runs: Run[] = [];
  const assets = new Map<string, string>([
    ["/", "index.html"],
    ["/runtime.js", "dist/runtime.js"],
    ["/console.css", "console.css"],
    ...["bdo-regular", "bdo-bold", "commit"].map(
      (name) => [`/fonts/${name}.woff2`, `fonts/${name}.woff2`] as const,
    ),
  ]);
  await page.route("http://redpoll.test/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const asset = assets.get(path);
    if (asset) return route.fulfill({ path: `apps/web/${asset}` });
    if (path === "/api/runs") return route.fulfill({ json: runs });
    if (path === "/api/scenarios")
      return route.fulfill({
        json: { removed: "Breaking change", handled: "Additive change" },
      });
    if (path === "/api/runtime")
      return route.fulfill({
        json: {
          mode: "mastra",
          models: ["openai/gpt-6.2-sol", "anthropic/claude-haiku-5-5"],
        },
      });
    if (path === "/api/provider/release") {
      expect(route.request().postDataJSON()).toEqual({ scenario: "removed" });
      runs = [breaking, additive];
      return route.fulfill({
        json: { ...breaking, status: "Running", plan: undefined },
      });
    }
    if (path.endsWith("/events"))
      return route.fulfill({
        contentType: "text/event-stream",
        body: `data: ${JSON.stringify(breaking)}\n\n`,
      });
    return route.fulfill({ status: 404, json: { error: "Not found" } });
  });
  await page.goto("http://redpoll.test/");
  await expect(
    page.getByText("Duration appears after the first replay finishes."),
  ).toBeVisible();
  await page.getByRole("button", { name: "Run replay" }).click();
  await expect(page.locator("#verdict")).toHaveText("Break verified");
  await expect(page.getByText("Model ranked the checks")).toBeVisible();
  await expect(page.locator("#planner-detail")).toContainText(
    "45 input / 12 output tokens",
  );
  await page.reload();
  await openTab(page, "Insights");
  await expect(
    page.locator('[data-chart="bklit-ring"] svg').first(),
  ).toBeVisible();
  await expect(
    page.getByRole("list", { name: "2 finished runs by outcome" }),
  ).toBeVisible();
  await expect(
    page.getByRole("list", { name: "Replays per duration bucket" }),
  ).toBeVisible();
  await openTab(page, "Overview");
  const passBar = page.getByRole("button", {
    name: /Additive change, No break/,
  });
  await passBar.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#verdict")).toHaveText("No break");
  await expect(page.locator("#panel-runs")).toBeVisible();
  await openTab(page, "Overview");
  await expect(passBar).toHaveAttribute("aria-pressed", "true");
  await openTab(page, "Runs");
  await page.getByLabel("Filter runs").selectOption("Break verified");
  await page.locator("#history button").click();
  await expect(page.locator("#verdict")).toHaveText("Break verified");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.getByText("Compare API responses", { exact: true }).click();
  await expect(page.locator("#after-label")).toHaveText("FAIL");
  await page.getByLabel("Consumer check").selectOption("compatible");
  await expect(page.locator("#after-label")).toHaveText("PASS");
  await expect(
    page.getByRole("link", { name: "Download evidence JSON" }),
  ).toHaveAttribute("href", `/api/runs/${breaking.id}/export`);
  expect(errors).toEqual([]);
  if (process.env.REDPOLL_QA_SCREENSHOTS)
    await page.screenshot({
      path: info.outputPath("dashboard.png"),
      fullPage: true,
    });
});
