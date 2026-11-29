/**
 * Records the demo video from the real console.
 *
 * This drives the running app with Playwright and captures it at 1920×1080.
 * Nothing is re-enacted: every stage, verdict and receipt in the resulting
 * video came from a real replay of the bundled provider fixture. Motion is
 * limited to the caption bar and the synthetic cursor so a judge can see it is
 * the product, not a mock-up.
 *
 *   node scripts/record-demo.mjs
 *   ffmpeg -i demo/raw.webm -c:v libx264 -pix_fmt yuv420p -crf 20 demo/redpoll-demo.mp4
 */

import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { once } from "node:events";
import { chromium } from "@playwright/test";

const port = 4198;
const origin = `http://127.0.0.1:${port}`;
const data = mkdtempSync(join(tmpdir(), "redpoll-demo-"));
const videoDir = resolve("demo");
mkdirSync(videoDir, { recursive: true });

const runtime = spawn(process.execPath, ["apps/runtime/server.ts"], {
  env: {
    ...process.env,
    REDPOLL_PORT: String(port),
    REDPOLL_DATA_DIR: data,
    REDPOLL_PUBLIC_ORIGIN: "",
  },
  stdio: ["ignore", "pipe", "inherit"],
});
await Promise.race([
  once(runtime.stdout, "data"),
  new Promise((_, reject) =>
    setTimeout(() => reject(new Error("runtime did not start")), 15000),
  ),
]);

// Seed real runs before recording so the charts are populated rather than empty.
for (const scenario of [
  "removed",
  "removed",
  "handled",
  "delayed",
  "removed",
  "unavailable",
]) {
  await fetch(`${origin}/api/provider/release`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ scenario }),
  });
  await new Promise((done) => setTimeout(done, 450));
}

const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 1920, height: 1080 },
  deviceScaleFactor: 1,
  recordVideo: { dir: videoDir, size: { width: 1920, height: 1080 } },
});
const page = await context.newPage();
const beat = (ms) => page.waitForTimeout(ms);

async function decorate() {
  await page.evaluate(() => {
    // Scale the UI to fill the frame; the caption bar is fixed and unaffected.
    document.documentElement.style.zoom = "1.14";
    const cursor = document.createElement("div");
    cursor.id = "demo-cursor";
    cursor.style.cssText =
      "position:fixed;z-index:2147483647;width:16px;height:16px;margin:-8px 0 0 -8px;border:2px solid #e3b878;border-radius:50%;background:rgba(227,184,120,.22);pointer-events:none;transition:transform .06s ease";
    document.body.append(cursor);
    window.addEventListener(
      "mousemove",
      (event) => {
        cursor.style.left = `${event.clientX}px`;
        cursor.style.top = `${event.clientY}px`;
      },
      { passive: true },
    );
    const bar = document.createElement("div");
    bar.id = "demo-caption";
    bar.style.cssText =
      "position:fixed;left:0;right:0;bottom:0;z-index:2147483646;display:flex;gap:20px;align-items:baseline;padding:30px 44px 34px;border-top:1px solid #33322c;background:#131311;font:500 26px/1.4 Commit,ui-monospace,monospace;color:#f2eee2;pointer-events:none";
    document.body.append(bar);
  });
}

const cues = [];
const started = Date.now();

async function caption(step, text) {
  cues.push({
    at: Number(((Date.now() - started) / 1000).toFixed(2)),
    step,
    text,
  });
  await page.evaluate(
    ({ step, text }) => {
      const bar = document.getElementById("demo-caption");
      if (!bar) return;
      bar.innerHTML = `<b style="color:#e3b878;font-size:21px;letter-spacing:.1em">${step}</b><span>${text}</span>`;
    },
    { step, text },
  );
}

async function glide(selector) {
  const box = await page.locator(selector).first().boundingBox();
  if (!box) throw new Error(`no box for ${selector}`);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, {
    steps: 22,
  });
  await beat(420);
  return box;
}

async function click(selector, dwell = 260) {
  await glide(selector);
  await page.mouse.down();
  await beat(90);
  await page.mouse.up();
  await beat(dwell);
}

async function pickScenario(label) {
  await click(".dropdown-trigger");
  await beat(320);
  const option = page
    .locator('.dropdown-menu [role="option"]', { hasText: label })
    .first();
  const box = await option.boundingBox();
  if (!box) throw new Error(`no option ${label}`);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, {
    steps: 16,
  });
  await beat(260);
  await page.mouse.down();
  await beat(80);
  await page.mouse.up();
  await beat(360);
}

await page.goto(origin, { waitUntil: "networkidle" });
await page.waitForSelector(".stat-grid");
await decorate();
await page.waitForTimeout(600);

await caption(
  "01 · THE JOB",
  "A provider ships a release. Nothing in the consumer repo changed.",
);
await beat(4200);

await caption(
  "02 · TRIGGER",
  "One replay: the same assertion against the previous and current API.",
);
await pickScenario("Breaking change");
await beat(600);

await click("#run", 400);
await page
  .waitForSelector(".stage-grid li[data-state='Running']", { timeout: 8000 })
  .catch(() => {});
await caption(
  "03 · UNATTENDED",
  "Compare specs → rank checks → replay both sides. No keyboard from here.",
);
await beat(4200);

await click('[role="tab"][data-tab="runs"]', 700);
await page.waitForSelector("#matrix", { state: "visible" });
await caption(
  "04 · EVIDENCE",
  "Same assertion: passes on the previous payload, fails on the current one.",
);
await beat(3800);

await caption(
  "05 · PROOF",
  "The surviving control consumer still passes, so the break is attributable.",
);
await click(".fold > summary", 700);
await beat(2600);
await caption(
  "06 · PROOF",
  "Removed field, raw payloads, and the exact source line of the assertion.",
);
await beat(2400);
await click(".fold > summary", 300);

await caption(
  "07 · RECEIPT",
  "One deduplicated issue receipt. Repeat the release and the id stays the same.",
);
await beat(1400);
await click('[role="tab"][data-tab="overview"]', 500);
await pickScenario("Breaking change");
await click("#run", 400);
await beat(2600);
await click('[role="tab"][data-tab="runs"]', 600);
await page.waitForSelector("#issue", { state: "visible" });
await caption(
  "08 · DEDUPLICATION",
  "Existing local issue — reused, not filed twice.",
);
await beat(2600);

await caption(
  "09 · NO FALSE POSITIVES",
  "Additive control: both checks pass, so nothing is filed.",
);
await click('[role="tab"][data-tab="overview"]', 400);
await pickScenario("Additive change");
await click("#run", 400);
await beat(2600);

await caption(
  "10 · KILL SWITCH",
  "Slow provider. Stop aborts the in-flight read and keeps partial evidence.",
);
await pickScenario("Slow response");
await click("#run", 400);
await beat(900);
await click("#stop", 600);
await beat(1600);
await click('[role="tab"][data-tab="runs"]', 400);
await click("#trace > summary", 600);
await caption(
  "11 · AUDIT TRAIL",
  "Every stage is timestamped, including the cancellation.",
);
await beat(3000);

await caption(
  "12 · AGGREGATES",
  "Insights: outcomes, duration distribution, stage cost, pass rate before/after.",
);
await click('[role="tab"][data-tab="insights"]', 900);
await beat(3600);

await caption(
  "13 · CONFIG",
  "Settings: effective provider route, schedule, delivery, retention.",
);
await click('[role="tab"][data-tab="settings"]', 900);
await beat(3200);

await caption(
  "14 · REPRODUCE",
  "pnpm install --frozen-lockfile && pnpm demo — the same run, in under a minute.",
);
await click('[role="tab"][data-tab="overview"]', 600);
await beat(2600);

writeFileSync(
  join(videoDir, "cues.json"),
  `${JSON.stringify({ durationSeconds: Number(((Date.now() - started) / 1000).toFixed(2)), cues }, null, 2)}\n`,
);
const video = page.video();
await context.close();
const rawPath = join(videoDir, "raw.webm");
if (video) await video.saveAs(rawPath);
await browser.close();

await new Promise((done) => {
  runtime.once("close", done);
  runtime.kill();
});
rmSync(data, { recursive: true, force: true, maxRetries: 3 });
console.log(`recorded ${rawPath}`);
