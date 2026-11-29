/**
 * Encodes the capture and lays the narration on its cues.
 *
 *   node scripts/mux-voice.mjs
 *
 * Input:  demo/raw.webm, demo/cues.json, demo/voice/manifest.json, demo/voice/line*.wav
 * Output: demo/redpoll-demo.mp4 (silent master), demo/redpoll-demo-voice.mp4 (narrated)
 */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const dir = "demo";
const raw = join(dir, "raw.webm");
const silent = join(dir, "redpoll-demo.mp4");
const voiced = join(dir, "redpoll-demo-voice.mp4");
if (!existsSync(raw))
  throw new Error(`missing ${raw} — run scripts/record-demo.mjs first`);

const cues = JSON.parse(readFileSync(join(dir, "cues.json"), "utf8")).cues;
const manifest = JSON.parse(
  readFileSync(join(dir, "voice", "manifest.json"), "utf8"),
);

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
    "20",
    "-pix_fmt",
    "yuv420p",
    "-movflags",
    "+faststart",
    silent,
  ],
  { stdio: "inherit" },
);

const inputs = manifest.map(({ file }) => ["-i", file]).flat();
const delays = manifest.map(({ line, file }, index) => {
  const cue = cues[index];
  if (!cue) throw new Error(`no cue for line ${line} (${file})`);
  const ms = Math.round(cue.at * 1000);
  return `[${index + 1}]adelay=${ms}|${ms}[a${index + 1}]`;
});
const mixed = manifest.map(({ line }) => `[a${line}]`).join("");
const filter = `${delays.join(";")};${mixed}amix=inputs=${manifest.length}:normalize=0:dropout_transition=0,loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000,apad[a]`;

execFileSync(
  "ffmpeg",
  [
    "-y",
    "-hide_banner",
    "-loglevel",
    "error",
    "-i",
    silent,
    ...inputs,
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

const probe = (file) =>
  execFileSync(
    "ffprobe",
    [
      "-v",
      "error",
      "-show_entries",
      "format=duration,size",
      "-of",
      "json",
      file,
    ],
    { encoding: "utf8" },
  );

for (const file of [silent, voiced]) {
  const { duration, size } = JSON.parse(probe(file)).format;
  console.log(
    `${file}  ${Number(duration).toFixed(1)}s  ${(Number(size) / 1e6).toFixed(1)} MB`,
  );
}
console.log(
  `narration: ${manifest.length} lines placed on ${cues.length} cues`,
);
