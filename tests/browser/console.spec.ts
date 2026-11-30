import { readFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";

async function run(page: Page, scenario: string) {
  await page.locator("#scenario").selectOption(scenario);
  await page.getByRole("button", { name: "Run replay" }).click();
}

async function openTab(page: Page, name: string) {
  await page.getByRole("tab", { name: new RegExp(`^${name}`) }).click();
}

test("compare, export and reopen a verified regression", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");
  await expect(
    page.getByText("Run a scenario to see each stage and its timing.", {
      exact: false,
    }),
  ).toBeVisible();
  await run(page, "removed");
  await expect(page.locator("#verdict")).toHaveText("Break verified");
  await expect(page.locator("#stats")).toContainText("0 running · 1 finished");
  await expect(
    page.locator('.stage-grid li[data-state="Complete"]'),
  ).toHaveCount(5);
  await expect(page.locator(".trend-point").first()).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.locator("#planner-result")).toHaveText(
    "Deterministic ordering",
  );
  await openTab(page, "Runs");
  const table = page.getByRole("table", { name: "Consumer results" });
  const legacy = table.getByRole("row", { name: /Legacy/ });
  const compatible = table.getByRole("row", { name: /Compatible/ });
  await expect(legacy.getByRole("cell")).toHaveText(["Pass", "Fail"]);
  await expect(compatible.getByRole("cell")).toHaveText(["Pass", "Pass"]);

  await page.getByText("Compare API responses", { exact: true }).click();
  await expect(page.locator("#after-label")).toHaveText("FAIL");
  await page.locator("#probe").selectOption("compatible");
  await expect(page.locator("#after-label")).toHaveText("PASS");
  await expect(
    page.getByRole("link", { name: "Read consumer source" }),
  ).toHaveAttribute("href", "/source/shipment-probes.ts");

  const url = await page
    .getByRole("link", { name: "Open local issue receipt" })
    .getAttribute("href");
  expect(url).toBeTruthy();
  const receiptPage = await page.context().newPage();
  await receiptPage.goto(url ?? "");
  await expect(receiptPage.getByRole("heading", { level: 1 })).toHaveText(
    "Restore shipment state after provider change",
  );
  await expect(
    receiptPage.getByText("Current API: FAIL", { exact: false }),
  ).toBeVisible();
  await receiptPage.close();
  const receipt = await page.request.get(`/api${url}`);
  expect(receipt.ok()).toBeTruthy();
  const downloadEvent = page.waitForEvent("download");
  await page.getByRole("link", { name: "Download evidence JSON" }).click();
  const download = await downloadEvent;
  expect(download.suggestedFilename()).toMatch(/^redpoll-.+\.json$/);
  const exportPath = await download.path();
  const evidence = JSON.parse(await readFile(exportPath, "utf8"));
  expect(evidence.status).toBe("Break verified");
  expect(evidence.changes.removed).toEqual(["state"]);
  expect(evidence.issue.id).toBe((await receipt.json()).id);

  await run(page, "removed");
  await expect(page.locator("#issue")).toContainText("Existing local issue");
  await expect(
    page.getByRole("link", { name: "Open local issue receipt" }),
  ).toHaveAttribute("href", url ?? "");
  await run(page, "handled");
  await expect(page.locator("#verdict")).toHaveText("No break");
  await expect(
    page.getByRole("link", { name: "Open local issue receipt" }),
  ).toBeHidden();

  await page.reload();
  await expect(page.locator("#verdict")).toHaveText("No break");
  await openTab(page, "Runs");
  await page.locator("#history-filter").selectOption("Break verified");
  await expect(page.locator("#history button")).toHaveCount(2);
  await page.locator("#history button").last().click();
  await expect(page.locator("#verdict")).toHaveText("Break verified");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBeTruthy();
  expect(errors).toEqual([]);
});

test("model route probe reports the deterministic fallback without credentials", async ({
  page,
}) => {
  await page.goto("/");
  const probe = await page.request.post("/api/planner/probe", {
    data: {},
  });
  expect(probe.status()).toBe(200);
  expect(await probe.json()).toMatchObject({
    configured: false,
    mode: "offline",
    source: "deterministic",
    accepted: "legacy → compatible",
  });
  expect(
    (
      await page.request.post("/api/planner/probe", { data: { scenario: 1 } })
    ).status(),
  ).toBe(200);
  await expect(page.locator("#probe-route")).toBeDisabled();
  await expect(page.locator("#planner-mode")).toHaveText(/local ranking/);
});

test("the run analyst answers from the recorded evidence", async ({ page }) => {
  await page.goto("/");
  await run(page, "removed");
  await expect(page.locator("#verdict")).toHaveText("Break verified");
  await openTab(page, "Ask");
  await expect(page.locator("#chat .panel.chat")).toBeVisible();
  const send = page.getByRole("button", { name: "Send question" });
  await expect(send).toBeVisible();
  await expect(send).toBeDisabled();
  await page
    .locator("#chat-question")
    .fill("Why did the legacy consumer fail?");
  await expect(send).toBeEnabled();

  const suggestions = page.locator(".chat-suggestions button");
  await expect(suggestions).toHaveCount(3);
  await suggestions.first().click();

  const answer = page.locator(".chat-message.analyst").last();
  await expect(answer).toBeVisible({ timeout: 20000 });
  await expect(answer).toContainText("legacy", { timeout: 20000 });
  await expect(answer.locator(".chat-meta")).toContainText("recorded summary");
  await expect(page.getByRole("list", { name: "Tools used" })).toHaveCount(0);
  await page.getByRole("button", { name: "Reuse question" }).click();
  await expect(page.locator("#chat-question")).toHaveValue(/legacy/i);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test("the analyst refuses to answer a run that is still executing", async ({
  page,
}) => {
  await page.goto("/");
  const started = await page.request.post("/api/provider/release", {
    data: { scenario: "delayed" },
  });
  const run = await started.json();
  const asked = await page.request.post(`/api/runs/${run.id}/ask`, {
    data: { question: "Why did it fail?" },
  });
  expect(asked.status()).toBe(409);
  expect(await asked.json()).toMatchObject({ error: /Wait for the verdict/ });
});

test("tabs separate the views, follow keyboard and persist preferences", async ({
  page,
}) => {
  await page.goto("/");
  const tab = (name: string) =>
    page.getByRole("tab", { name: new RegExp(`^${name}`) });

  await expect(page.locator("#panel-overview")).toBeVisible();
  await expect(page.locator("#panel-insights")).toBeHidden();

  await tab("Insights").click();
  await expect(page.locator("#panel-insights")).toBeVisible();
  await expect(page.locator("#panel-overview")).toBeHidden();
  await expect(
    page.getByRole("heading", { name: "Consumer resilience" }),
  ).toBeVisible();
  await expect(page).toHaveURL(/#insights$/);

  await tab("Insights").focus();
  await page.keyboard.press("ArrowRight");
  await expect(tab("Settings")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#panel-settings")).toBeVisible();
  await expect(page.locator("#settings-runtime")).toContainText("Retention");
  await expect(page.locator("#settings-runtime")).toContainText("Hosted mode");

  const select = page.locator("#pref-density");
  await select.selectOption("compact");
  await expect(page.locator("html")).toHaveAttribute("data-density", "compact");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-density", "compact");
  await expect(page).toHaveURL(/#settings$/);
  await select.selectOption("comfortable");

  await tab("Overview").click();
  await expect(page.getByRole("button", { name: "Run replay" })).toBeVisible();
});

test("the custom dropdown drives the native control by keyboard", async ({
  page,
}) => {
  await page.goto("/");
  const trigger = page.getByRole("combobox", { name: "Provider scenario" });
  await trigger.click();
  const listbox = page.getByRole("listbox");
  await expect(listbox).toBeVisible();
  await expect(trigger).toHaveAttribute("aria-expanded", "true");

  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator("#scenario")).toHaveValue("handled");
  await expect(trigger).toContainText("Additive change");

  await trigger.click();
  await page.keyboard.press("Escape");
  await expect(listbox).toBeHidden();
  await expect(page.locator("#scenario")).toHaveValue("handled");
});

test("stop an active replay and recover from a provider outage", async ({
  page,
}) => {
  await page.goto("/");
  await run(page, "delayed");
  await expect(page.locator("#verdict")).toHaveText("Running");
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(page.locator("#verdict")).toHaveText("Stopped");
  await openTab(page, "Runs");
  await expect(
    page.getByRole("link", { name: "Open local issue receipt" }),
  ).toBeHidden();
  await page.getByText("Run trace", { exact: true }).click();
  await expect(page.locator("#events")).toContainText("Run cancelled");
  await run(page, "unavailable");
  await expect(page.locator("#verdict")).toHaveText("Inconclusive");
  await expect(page.locator("#verdict-detail")).toContainText("503");
  await expect(page.getByRole("button", { name: "Run replay" })).toBeEnabled();
});

test("hosted browsers cannot access another session's run or receipt", async ({
  page,
  browser,
  baseURL,
}) => {
  await page.goto("/");
  await run(page, "removed");
  await expect(page.locator("#verdict")).toHaveText("Break verified");
  await openTab(page, "Runs");
  const receipt = (await page.locator("#receipt").getAttribute("href")) ?? "";
  const exported = (await page.locator("#export").getAttribute("href")) ?? "";
  const runPath = exported.replace(/\/export$/, "");
  const other = await browser.newContext({ baseURL });
  try {
    const outsider = await other.newPage();
    await outsider.goto("/");
    expect(await (await outsider.request.get("/api/runs")).json()).toEqual([]);
    for (const path of [
      runPath,
      exported,
      `${runPath}/events`,
      receipt,
      `/api${receipt}`,
    ]) {
      expect((await outsider.request.get(path)).status()).toBe(404);
    }
    expect(
      (await outsider.request.post(`${runPath}/stop`, { data: {} })).status(),
    ).toBe(404);
    expect(
      (
        await outsider.request.post("/api/provider/release", {
          headers: { Origin: "https://example.test" },
          data: { scenario: "removed" },
        })
      ).status(),
    ).toBe(403);
    await run(outsider, "removed");
    await expect(outsider.locator("#issue")).toContainText(
      "Local issue created",
    );
    expect(await outsider.locator("#receipt").getAttribute("href")).not.toBe(
      receipt,
    );
  } finally {
    await other.close();
  }
});
