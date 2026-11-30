/** Captures the GitHub proof pages for the demo video. */
import { mkdirSync } from "node:fs";
import { chromium } from "@playwright/test";

const pages = [
  ["pr", "https://github.com/codex-mohan/redpoll-demo-service/pull/1"],
  [
    "checks",
    "https://github.com/codex-mohan/redpoll-demo-service/pull/1/checks",
  ],
  ["issue", "https://github.com/codex-mohan/redpoll-demo-service/issues/3"],
];
mkdirSync("demo/proof", { recursive: true });
const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 1512, height: 900 },
  deviceScaleFactor: 1,
});
for (const [name, url] of pages) {
  const page = await context.newPage();
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
  await page.waitForTimeout(3500);
  await page.screenshot({ path: `demo/proof/${name}.png` });
  console.log(name, page.url());
  await page.close();
}
await browser.close();
