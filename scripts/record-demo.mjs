/**
 * Records the demo from the real console, paced to the narration.
 *
 * The runtime is started with `.env`, so when a model key is present the run is
 * planned by Mastra and the trace shows the tool calls. Every beat holds long
 * enough for its narration line to finish, and the exact cue times are written
 * to `demo/cues.json` so the audio mux lands on the picture.
 *
 *   node scripts/record-demo.mjs
 *   node scripts/mux-voice.mjs      # builds demo/redpoll-demo-voice.mp4
 */

import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "@playwright/test";

const port = 4198;
const origin = `http://127.0.0.1:${port}`;
const data = mkdtempSync(join(tmpdir(), "redpoll-demo-"));
const videoDir = resolve("demo");
mkdirSync(videoDir, { recursive: true });

const manifest = JSON.parse(
  readFileSync(join(videoDir, "voice", "manifest.json"), "utf8"),
);
const lineMs = (line) => Math.round((manifest[line - 1].duration + 0.7) * 1000);

let runtime = spawn(
  process.execPath,
  ["--env-file-if-exists=.env", "apps/runtime/server.ts"],
  {
    env: {
      ...process.env,
      REDPOLL_PORT: String(port),
      REDPOLL_DATA_DIR: data,
      REDPOLL_PUBLIC_ORIGIN: "",
    },
    stdio: ["ignore", "pipe", "inherit"],
  },
);
await Promise.race([
  once(runtime.stdout, "data"),
  new Promise((_, reject) =>
    setTimeout(() => reject(new Error("runtime did not start")), 15000),
  ),
]);

// Real runs before recording, so the charts are populated. The last one must
// be a clean "No break", otherwise the console opens on an inconclusive run.
for (const scenario of [
  "removed",
  "handled",
  "removed",
  "delayed",
  "removed",
  "unavailable",
  "handled",
]) {
  await fetch(`${origin}/api/provider/release`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ scenario }),
  });
  await new Promise((done) => setTimeout(done, 1200));
}

// Restart with the same data directory: history survives, the in-process
// planner cache does not, so the recorded run makes a real model call instead
// of replaying a cached plan.
await new Promise((done) => {
  runtime.once("close", done);
  runtime.kill();
});
runtime = spawn(
  process.execPath,
  ["--env-file-if-exists=.env", "apps/runtime/server.ts"],
  {
    env: {
      ...process.env,
      REDPOLL_PORT: String(port),
      REDPOLL_DATA_DIR: data,
      REDPOLL_PUBLIC_ORIGIN: "",
    },
    stdio: ["ignore", "pipe", "inherit"],
  },
);
await once(runtime.stdout, "data");

const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 1920, height: 1080 },
  deviceScaleFactor: 1,
  recordVideo: { dir: videoDir, size: { width: 1920, height: 1080 } },
});
const page = await context.newPage();
const cues = [];
let captionAt = Date.now();
const started = Date.now();

async function decorate() {
  await page.evaluate(() => {
    document.documentElement.style.zoom = "1.14";
    const cursor = document.createElement("div");
    cursor.id = "demo-cursor";
    cursor.style.cssText =
      "position:fixed;z-index:2147483647;width:16px;height:16px;margin:-8px 0 0 -8px;border:2px solid #e3b878;border-radius:50%;background:rgba(227,184,120,.22);pointer-events:none";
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

async function caption(step, text) {
  captionAt = Date.now();
  cues.push({
    at: Number(((captionAt - started) / 1000).toFixed(2)),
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

/** Holds until the narration line has had its duration plus a breath. */
async function hold(line) {
  const remaining = lineMs(line) - (Date.now() - captionAt);
  if (remaining > 0) await page.waitForTimeout(remaining);
}

async function glide(selector) {
  const box = await page.locator(selector).first().boundingBox();
  if (!box) throw new Error(`no box for ${selector}`);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, {
    steps: 20,
  });
  await page.waitForTimeout(380);
}

async function click(selector, dwell = 240) {
  await glide(selector);
  await page.mouse.down();
  await page.waitForTimeout(90);
  await page.mouse.up();
  await page.waitForTimeout(dwell);
}

async function pickScenario(label) {
  await click(".dropdown-trigger");
  await page.waitForTimeout(300);
  const option = page
    .locator('.dropdown-menu [role="option"]', { hasText: label })
    .first();
  const box = await option.boundingBox();
  if (!box) throw new Error(`no option ${label}`);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, {
    steps: 14,
  });
  await page.waitForTimeout(240);
  await page.mouse.down();
  await page.waitForTimeout(80);
  await page.mouse.up();
  await page.waitForTimeout(320);
}

/** Waits for the selected run to leave the Running state. */
async function settled(timeout = 45000) {
  await page.waitForFunction(
    () => {
      const verdict = document.getElementById("verdict");
      const status = verdict?.textContent ?? "";
      return status !== "" && status !== "Running" && status !== "Ready";
    },
    null,
    { timeout },
  );
  await page.waitForTimeout(400);
}

async function runScenario(label) {
  await pickScenario(label);
  await click("#run", 300);
  await settled();
}

await page.goto(origin, { waitUntil: "networkidle" });
await page.waitForSelector(".stat-grid");
await decorate();
await page.waitForTimeout(500);

await caption(
  "01 · THE JOB",
  "A provider ships a release. Nothing in the consumer repo changed.",
);
await hold(1);

await caption(
  "02 · TRIGGER",
  "One replay: the same assertion against the previous and current API.",
);
await pickScenario("Breaking change");
await hold(2);

await caption(
  "03 · UNATTENDED",
  "Compare specs → rank checks → replay both sides. No keyboard from here.",
);
await click("#run", 300);
await settled();
await hold(3);

await click('[role="tab"][data-tab="runs"]', 400);
await page.waitForSelector("#matrix", { state: "visible" });
await caption(
  "04 · EVIDENCE",
  "Same assertion: passes on the previous payload, fails on the current one.",
);
await hold(4);

await caption(
  "05 · PROOF",
  "The surviving control consumer still passes, so the break is attributable.",
);
await hold(5);

await click(".fold > summary", 500);
await caption(
  "06 · PROOF",
  "Removed field, both raw payloads, and the exact source line.",
);
await hold(6);

await caption(
  "07 · RECEIPT",
  "One issue receipt, keyed by a fingerprint over the change and the consumer revision.",
);
await click(".fold > summary", 250);
await hold(7);

await click('[role="tab"][data-tab="overview"]', 250);
await runScenario("Breaking change");
await click('[role="tab"][data-tab="runs"]', 350);
await page.waitForSelector("#issue", { state: "visible" });
await caption(
  "08 · DEDUPLICATION",
  "Run it again: the same receipt is reused. No duplicate issue.",
);
await hold(8);

await click('[role="tab"][data-tab="overview"]', 250);
await runScenario("Additive change");
await caption(
  "09 · NO FALSE POSITIVES",
  "Additive release: both checks pass, so nothing is filed.",
);
await hold(9);

await caption(
  "10 · KILL SWITCH",
  "A slow provider. Stop aborts the in-flight read and keeps partial evidence.",
);
await pickScenario("Slow response");
await click("#run", 250);
await page.waitForTimeout(700);
await click("#stop", 500);
await settled(20000);
await hold(10);

await click('[role="tab"][data-tab="runs"]', 350);
await click("#trace > summary", 450);
await caption(
  "11 · AUDIT TRAIL",
  "Every stage is timestamped, including the cancellation. The run exports as JSON.",
);
await hold(11);

await click('[role="tab"][data-tab="insights"]', 700);
await caption(
  "12 · AGGREGATES",
  "Insights: outcomes, duration distribution, stage cost, pass rate before and after.",
);
await hold(12);

await click('[role="tab"][data-tab="settings"]', 700);
await caption(
  "13 · CONFIG",
  "Settings: effective provider route, schedule, delivery, retention.",
);
await hold(13);

await click('[role="tab"][data-tab="overview"]', 400);
await caption(
  "14 · REPRODUCE",
  "Clone it, install it, run it. The same replay, on your machine, in under a minute.",
);
await hold(14);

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
