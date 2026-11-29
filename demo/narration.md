# Demo narration

Fourteen beats, 180 words, about 78 seconds at a measured pace. Read the line when its caption appears. Timings that match the current take are in `demo/cues.json`; the recorder writes them, so the script never drifts from the picture.

Rules check: the brief requires no audio. A voiceover is optional. What matters is that the words do not claim more than the trace shows — say "the bundled provider fixture", not "your production API".

## Script

| #   | Caption            | Spoken line                                                                                 | Words |
| --- | ------------------ | ------------------------------------------------------------------------------------------- | ----- |
| 01  | THE JOB            | A provider ships a release. The response changes. Nobody touched the consumer code.         | 14    |
| 02  | TRIGGER            | One trigger: replay the same assertion against the previous and the current API.            | 14    |
| 03  | UNATTENDED         | Compare specs, rank the checks, replay both sides. No keyboard from here.                   | 13    |
| 04  | EVIDENCE           | The legacy consumer passes on the old payload and fails on the new one.                     | 13    |
| 05  | PROOF              | A second consumer still passes, so the break is attributable to the removed field.          | 14    |
| 06  | PROOF              | Removed field, both raw payloads, and the exact source line of the assertion.               | 13    |
| 07  | RECEIPT            | One issue receipt, keyed by a fingerprint over the change and the consumer revision.        | 14    |
| 08  | DEDUPLICATION      | Run it again: the same receipt is reused. No duplicate issue.                               | 11    |
| 09  | NO FALSE POSITIVES | Additive release: both checks pass, so nothing is filed.                                    | 10    |
| 10  | KILL SWITCH        | A slow provider. Stop aborts the in-flight read and keeps the partial evidence.             | 13    |
| 11  | AUDIT TRAIL        | Every stage is timestamped, including the cancellation. The run exports as JSON.            | 13    |
| 12  | AGGREGATES         | Insights: outcomes, duration distribution, where the time goes, pass rate before and after. | 14    |
| 13  | CONFIG             | Settings shows the effective provider route, the schedule, delivery and retention.          | 12    |
| 14  | REPRODUCE          | Clone, install, run. The same replay, on your machine, in under a minute.                   | 14    |

## Cue sheet for the current take

Recorded video: `demo/redpoll-demo.mp4`, 1920×1080, 103.5s, 25 fps. Start each line on these timestamps.

| Beat                    | In     | Caption on screen                                                              |
| ----------------------- | ------ | ------------------------------------------------------------------------------ |
| 01 · THE JOB            | 2.44s  | A provider ships a release. Nothing in the consumer repo changed.              |
| 02 · TRIGGER            | 6.66s  | One replay: the same assertion against the previous and current API.           |
| 03 · UNATTENDED         | 14.59s | Compare specs → rank checks → replay both sides. No keyboard from here.        |
| 04 · EVIDENCE           | 21.80s | Same assertion: passes on the previous payload, fails on the current one.      |
| 05 · PROOF              | 25.71s | The surviving control consumer still passes, so the break is attributable.     |
| 06 · PROOF              | 31.08s | Removed field, raw payloads, and the exact source line of the assertion.       |
| 07 · RECEIPT            | 34.80s | One deduplicated issue receipt. Repeat the release and the id stays the same.  |
| 08 · DEDUPLICATION      | 50.70s | Existing local issue — reused, not filed twice.                                |
| 09 · NO FALSE POSITIVES | 53.33s | Additive control: both checks pass, so nothing is filed.                       |
| 10 · KILL SWITCH        | 65.41s | Slow provider. Stop aborts the in-flight read and keeps partial evidence.      |
| 11 · AUDIT TRAIL        | 82.24s | Every stage is timestamped, including the cancellation.                        |
| 12 · AGGREGATES         | 85.26s | Insights: outcomes, duration distribution, stage cost, pass rate before/after. |
| 13 · CONFIG             | 91.99s | Settings: effective provider route, schedule, delivery, retention.             |
| 14 · REPRODUCE          | 98.30s | pnpm install --frozen-lockfile && pnpm demo — the same run, in under a minute. |

## Three ways to do the voice

**1. Your own voice — recommended.** The cheapest credibility there is. Record in one pass while the video plays: open `demo/redpoll-demo.mp4`, read each line as its caption appears, keep going. A phone memo at 48 kHz in a quiet room is enough. No editing needed if you keep the pauses.

**2. No voice.** The caption bar carries every claim, so a muted video still reads. Most judges watch several entries in a row, often muted. If you add music, use a CC0 track and keep it under the captions; do not add music and skip the captions.

**3. Text to speech.** Allowed. The rules' "impersonating a human" clause is about agents messaging real people, not about a narration track. Two conditions: disclose it in the submission description ("narration synthesized"), and proofread the pronunciation of `deduplicated`, `fingerprint`, `Mastra` and `in-flight`. This environment has a TTS provider mounted, so this is one command if you want it.

## Mux

Continuous take, one file:

```sh
ffmpeg -y -i demo/redpoll-demo.mp4 -i demo/voice.wav \
  -c:v copy -c:a aac -b:a 160k \
  -af "loudnorm=I=-16:TP=-1.5:LRA=11" -shortest \
  demo/redpoll-demo-voice.mp4
```

Per-line files, placed at their cue:

```sh
# lineN.wav for each beat, padded to its cue time with adelay
ffmpeg -y -i demo/redpoll-demo.mp4 \
  -i demo/line01.wav -i demo/line02.wav \
  -filter_complex "[1]adelay=600|600[a1];[2]adelay=6200|6200[a2];[a1][a2]amix=inputs=2:normalize=0[a]" \
  -map 0:v -map "[a]" -c:v copy -c:a aac demo/redpoll-demo-voice.mp4
```

## What not to say

- Do not describe the fixture as a real vendor API.
- Do not claim the model planned the run when the pill says Deterministic.
- Do not claim "unattended overnight" unless the schedule ran; say "trigger to result with no input".
- Do not narrate a step the video does not show. The trace is the receipt.
