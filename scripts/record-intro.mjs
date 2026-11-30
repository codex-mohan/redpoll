/**
 * Records the title sequence and records its cue times.
 *
 *   node scripts/record-intro.mjs
 *
 * Output: demo/intro.mp4 (30 s, 1080p) and demo/intro-cues.json
 */

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "@playwright/test";

const dir = process.env.REDPOLL_DEMO_DIR
  ? resolve(process.env.REDPOLL_DEMO_DIR)
  : resolve(homedir(), "redpoll-demo-artifacts");
const introFile = resolve("demo/intro.html");
mkdirSync(dir, { recursive: true });

// The animation timeline is authored in the page; these are narration cues in
// seconds from page load, matched to the CSS delays plus a small load offset.
const cues = [
  { line: 1, at: 1.8 },
  { line: 2, at: 7.2 },
  { line: 3, at: 15.2 },
  { line: 4, at: 25.4 },
];

const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 1920, height: 1080 },
  deviceScaleFactor: 1,
  recordVideo: { dir, size: { width: 1920, height: 1080 } },
});
const page = await context.newPage();
await page.goto(`file:///${introFile.replaceAll("\\", "/")}`);
await page.waitForTimeout(30000);
const video = page.video();
await context.close();
const raw = join(dir, "intro.webm");
if (video) await video.saveAs(raw);
await browser.close();

execFileSync(
  "ffmpeg",
  [
    "-y",
    "-hide_banner",
    "-loglevel",
    "error",
    "-i",
    raw,
    "-c:v",
    "libx264",
    "-preset",
    "slow",
    "-crf",
    "18",
    "-pix_fmt",
    "yuv420p",
    "-movflags",
    "+faststart",
    join(dir, "intro.mp4"),
  ],
  { stdio: "inherit" },
);
writeFileSync(
  join(dir, "intro-cues.json"),
  `${JSON.stringify({ cues }, null, 2)}\n`,
);
console.log(`recorded ${join(dir, "intro.mp4")}`);
