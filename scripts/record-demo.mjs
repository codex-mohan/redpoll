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
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "@playwright/test";

const port = 4198;
const origin = `http://127.0.0.1:${port}`;
const data = mkdtempSync(join(tmpdir(), "redpoll-demo-"));
const videoDir = process.env.REDPOLL_DEMO_DIR
  ? resolve(process.env.REDPOLL_DEMO_DIR)
  : resolve(homedir(), "redpoll-demo-artifacts");
mkdirSync(videoDir, { recursive: true });

const manifest = (() => {
  const parsed = JSON.parse(
    readFileSync(join(videoDir, "voice2", "manifest.json"), "utf8"),
  );
  return Array.isArray(parsed) ? parsed : parsed.lines;
})();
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

// Seed the watch the way an operator would, so the console is not empty.
for (const [repo, checkout, consumers] of [
  [
    "codex-mohan/redpoll-demo-service",
    resolve(".redpoll/checkouts/codex-mohan/redpoll-demo-service"),
    ["src/shipments.js", "contract/versions.json"],
  ],
  ["codex-mohan/redpoll", process.cwd(), ["fixtures/shipment-probes.ts"]],
]) {
  await fetch(`${origin}/api/watch`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ repo, checkout, consumers }),
  });
}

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

await page.goto(origin, { waitUntil: "domcontentloaded" });
await page.waitForSelector(".stat-grid");
await decorate();
await page.waitForTimeout(500);

await caption(
  "01 · THE JOB",
  "A provider ships a release. Nothing in the consumer repository changed.",
);
await hold(5);

await caption(
  "02 · WATCHED REPOSITORIES",
  "Each repository declares what it reads. Those checks own the verdict.",
);
await glide("#watched");
await hold(6);

await caption(
  "03 · TRIGGER",
  "A breaking release: compare the specifications, then replay both sides.",
);
await pickScenario("Breaking change");
await click("#run", 300);
await settled();
await hold(7);

await click('[role="tab"][data-tab="runs"]', 400);
await page.waitForSelector("#matrix", { state: "visible" });
await caption(
  "04 · EVIDENCE",
  "Same assertion: passes on the previous payload, fails on the current one.",
);
await hold(8);

await caption(
  "05 · PROOF",
  "The surviving control consumer still passes, so the break is attributable.",
);
await hold(9);

await click(".fold > summary", 500);
await caption(
  "06 · PROOF",
  "Removed field, both raw payloads, and the exact source line.",
);
await hold(10);

await caption(
  "07 · RECEIPT",
  "One receipt, keyed by the change and the consumer revision.",
);
await hold(11);

await click('[role="tab"][data-tab="ask"]', 500);
await page.waitForSelector("#chat .panel.chat", { state: "visible" });
const suggestions = page.locator(".chat-suggestions button");
if (await suggestions.count()) await click(".chat-suggestions button");
else {
  await click("#chat-question", 200);
  await page.keyboard.type("Why did the legacy consumer fail?");
  await page.keyboard.press("Enter");
}
await page.waitForSelector(".chat-message.analyst", { timeout: 45000 });
await page
  .waitForFunction(
    () => {
      const bubbles = [...document.querySelectorAll(".chat-message.analyst")];
      const last = bubbles[bubbles.length - 1];
      return Boolean(last && (last.textContent ?? "").trim().length > 80);
    },
    null,
    { timeout: 60000 },
  )
  .catch(() => undefined);
await page.waitForTimeout(1200);
await caption(
  "08 · ANALYST",
  "The answer streams, and it reads the run, the project, and the watched checkout.",
);
await hold(12);

await click('[role="tab"][data-tab="overview"]', 250);
await runScenario("Additive change");
await caption(
  "09 · NO FALSE POSITIVES",
  "Additive release: both checks pass, so nothing is filed.",
);
await hold(13);

await caption(
  "09 · GITHUB APP",
  "One comment, one check run on the head commit, one issue with the receipt.",
);
const proof = ["pr", "checks", "issue"].map((name) => {
  const bytes = readFileSync(resolve("demo/proof", `${name}.png`));
  return `data:image/png;base64,${bytes.toString("base64")}`;
});
await page.evaluate((images) => {
  const overlay = document.createElement("div");
  overlay.id = "proof-overlay";
  overlay.style.cssText =
    "position:fixed;inset:0;z-index:2147483645;background:#0a0b0c;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;padding:24px 24px 92px";
  const title = document.createElement("div");
  title.textContent =
    "github.com/codex-mohan/redpoll-demo-service · pull request #1 · checks · issue #3";
  title.style.cssText =
    "font:500 15px Commit,ui-monospace,monospace;letter-spacing:.08em;color:#a1a7a7";
  const img = new Image();
  img.src = images[0];
  img.style.cssText = "max-width:100%;max-height:80vh;border:1px solid #353638";
  overlay.append(title, img);
  document.body.append(overlay);
  let index = 0;
  window.setInterval(() => {
    index = (index + 1) % images.length;
    img.src = images[index];
  }, 2800);
}, proof);
await page.waitForTimeout(1200);
await hold(14);
await page.evaluate(() => document.getElementById("proof-overlay")?.remove());

await click('[role="tab"][data-tab="insights"]', 700);
await caption(
  "10 · AGGREGATES",
  "Insights: outcomes, duration distribution, stage cost, pass rate before and after.",
);
await hold(15);

await click('[role="tab"][data-tab="settings"]', 700);
await glide("#watch-repos");
await caption(
  "11 · CONFIGURATION",
  "Watched repositories with their profiles and graphs, the provider route, the schedule.",
);
await hold(16);

await click('[role="tab"][data-tab="overview"]', 400);
await caption(
  "12 · REPRODUCE",
  "Review maps a pull request through the code graph; agents call the same evidence over MCP. Clone it and run it.",
);
await hold(17);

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
