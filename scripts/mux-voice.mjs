/**
 * Assembles the film: title sequence + live capture, with the narration on cue.
 *
 *   node scripts/mux-voice.mjs
 *
 * Input:  demo/intro.mp4, demo/intro-cues.json
 *         demo/redpoll-demo.mp4, demo/cues.json
 *         demo/voice2/manifest.json, demo/voice2/line*.wav
 * Output: demo/redpoll-demo-voice.mp4
 */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.env.REDPOLL_DEMO_DIR
  ? resolve(process.env.REDPOLL_DEMO_DIR)
  : resolve(homedir(), "redpoll-demo-artifacts");
const master = join(dir, "master.mp4");
const voiced = join(dir, "redpoll-demo-voice.mp4");

for (const file of ["intro.mp4", "raw.webm", "intro-cues.json", "cues.json"])
  if (!existsSync(join(dir, file))) throw new Error(`missing demo/${file}`);

// Silent master of the live capture.
execFileSync(
  "ffmpeg",
  [
    "-y",
    "-hide_banner",
    "-loglevel",
    "error",
    "-i",
    join(dir, "raw.webm"),
    "-c:v",
    "libx264",
    "-preset",
    "slow",
    "-crf",
    "20",
    "-pix_fmt",
    "yuv420p",
    "-movflags",
    "+faststart",
    join(dir, "redpoll-demo.mp4"),
  ],
  { stdio: "inherit" },
);

const introCues = JSON.parse(
  readFileSync(join(dir, "intro-cues.json"), "utf8"),
).cues;
const runCues = JSON.parse(readFileSync(join(dir, "cues.json"), "utf8")).cues;
const manifest = JSON.parse(
  readFileSync(join(dir, "voice2", "manifest.json"), "utf8"),
).lines;
const duration = (file) =>
  Number(
    execFileSync(
      "ffprobe",
      [
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "csv=p=0",
        file,
      ],
      {
        encoding: "utf8",
      },
    ).trim(),
  );
const introLength = duration(join(dir, "intro.mp4"));

// Title sequence, then the live capture, re-encoded so the join is seamless.
writeFileSync(
  join(dir, "concat.txt"),
  `file 'intro.mp4'\nfile 'redpoll-demo.mp4'\n`,
);
execFileSync(
  "ffmpeg",
  [
    "-y",
    "-hide_banner",
    "-loglevel",
    "error",
    "-f",
    "concat",
    "-safe",
    "0",
    "-i",
    join(dir, "concat.txt"),
    "-c:v",
    "libx264",
    "-preset",
    "slow",
    "-crf",
    "20",
    "-pix_fmt",
    "yuv420p",
    "-movflags",
    "+faststart",
    master,
  ],
  { stdio: "inherit" },
);

// Every line already sits at -18 LUFS, so no global normaliser: a limiter only.
const placement = [
  ...introCues.map(({ line, at }) => ({ line, at })),
  ...runCues.map(({ at }, index) => ({
    line: index + 5,
    at: at + introLength,
  })),
];
const filter = [
  ...placement.map(({ at }, index) => {
    const ms = Math.round(at * 1000);
    return `[${index + 1}]adelay=${ms}|${ms}[a${index + 1}]`;
  }),
  `${placement.map((_entry, index) => `[a${index + 1}]`).join("")}amix=inputs=${placement.length}:normalize=0:dropout_transition=0,alimiter=limit=0.89,apad[a]`,
].join(";");

execFileSync(
  "ffmpeg",
  [
    "-y",
    "-hide_banner",
    "-loglevel",
    "error",
    "-i",
    master,
    ...placement.flatMap(({ line }) => [
      "-i",
      join(dir, "voice2", `line${line}.wav`),
    ]),
    "-filter_complex",
    filter,
    "-map",
    "0:v",
    "-map",
    "[a]",
    "-c:v",
    "copy",
    "-c:a",
    "aac",
    "-b:a",
    "192k",
    "-shortest",
    voiced,
  ],
  { stdio: "inherit" },
);

console.log(`intro    ${introLength.toFixed(1)}s`);
console.log(`${master}    ${duration(master).toFixed(1)}s`);
console.log(`${voiced}    ${duration(voiced).toFixed(1)}s`);
console.log(
  `narration ${manifest.length} lines · ${placement.length} placements`,
);
