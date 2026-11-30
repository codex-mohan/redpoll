/** Rasterises docs/logo.svg to the square PNG GitHub wants for an App icon. */
import { join, resolve } from "node:path";
import { chromium } from "@playwright/test";

const size = Number(process.argv[2] ?? 512);
const out = resolve(process.argv[3] ?? "docs/logo-512.png");
const browser = await chromium.launch();
const page = await browser.newPage({
  viewport: { width: size, height: size },
  deviceScaleFactor: 1,
});
await page.goto(
  `file:///${join(resolve("docs"), "logo.svg").replaceAll("\\", "/")}`,
);
await page.waitForTimeout(300);
await page.screenshot({
  path: out,
  clip: { x: 0, y: 0, width: size, height: size },
});
await browser.close();
console.log(`${out} ${size}x${size}`);
