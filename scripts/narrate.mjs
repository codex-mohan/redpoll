/**
 * Synthesises the narration with Microsoft's neural voices (edge-tts).
 *
 * Each line is generated separately so it can be placed on its cue, then
 * normalised to the same integrated loudness — that is what stops the level
 * jumping between sentences.
 *
 *   python -m pip install edge-tts
 *   node scripts/narrate.mjs
 */

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const artifacts =
  process.env.REDPOLL_DEMO_DIR ?? resolve(homedir(), "redpoll-demo-artifacts");
const script = JSON.parse(readFileSync(join(artifacts, "script.json"), "utf8"));
const out = join(artifacts, "voice2");
mkdirSync(out, { recursive: true });

const python = process.env.PYTHON ?? "python";
const probe = (file) =>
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
      { encoding: "utf8" },
    ).trim(),
  );

const lines = [...script.intro, ...script.run];
const manifest = [];

for (const { line, text } of lines) {
  const mp3 = join(out, `line${line}.mp3`);
  const wav = join(out, `line${line}.wav`);
  execFileSync(
    python,
    [
      "-m",
      "edge_tts",
      "--voice",
      script.voice,
      `--rate=${script.rate}`,
      "--text",
      text,
      "--write-media",
      mp3,
    ],
    { stdio: "inherit" },
  );
  // 48 kHz mono, each line held at -18 LUFS so the mix never pumps.
  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      "-i",
      mp3,
      "-ar",
      "48000",
      "-ac",
      "1",
      "-af",
      "loudnorm=I=-18:TP=-2:LRA=6",
      wav,
    ],
    { stdio: "inherit" },
  );
  manifest.push({ line, text, file: wav, duration: probe(wav) });
}

writeFileSync(
  join(out, "manifest.json"),
  `${JSON.stringify({ voice: script.voice, rate: script.rate, lines: manifest }, null, 2)}\n`,
);
for (const { line, duration } of manifest)
  console.log(`line ${String(line).padStart(2)}  ${duration.toFixed(2)}s`);
console.log(
  `total speech ${manifest.reduce((sum, l) => sum + l.duration, 0).toFixed(1)}s`,
);
