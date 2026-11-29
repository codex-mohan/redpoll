# Demo narration

`demo/redpoll-demo-voice.mp4` — 2:29.8, 1920×1080, H.264 + AAC 48 kHz, 13.7 MB.

Recorded from the running console. The first 31 seconds are the title sequence in `demo/intro.html`; the rest is a real capture with the Mastra route live. Nothing is re-enacted.

## Voice

Microsoft Edge neural TTS (`edge-tts` 7.4.1), voice `en-US-AndrewNeural`, rate `-4%`, 48 kHz mono. Each line is synthesised separately so it can sit on its cue, then normalised to −18 LUFS on its own — that is what stops the level jumping between sentences. The limiter is the only thing applied to the mix.

Regenerate: `node scripts/narrate.mjs` (needs `python -m pip install edge-tts`), then `node scripts/mux-voice.mjs`.

## Cue sheet

| Line | In      | Beat               | Spoken                                                                                                                          |
| ---- | ------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| 1    | 1.80s   | intro              | Provider releases break consumers that nobody changed.                                                                          |
| 2    | 7.20s   | intro              | It replays the same assertion on both API versions. Nothing is filed unless it passes before and fails after.                   |
| 3    | 15.20s  | intro              | Verified proof, one deduplicated receipt, a planning agent with read-only tools, and an unattended schedule with a kill switch. |
| 4    | 25.40s  | intro              | This is the console, recorded live.                                                                                             |
| 5    | 32.15s  | THE JOB            | A provider ships a release, and the response changes. No one touched the consumer code.                                         |
| 6    | 38.58s  | TRIGGER            | Redpoll replays the same assertion against the previous and the current API.                                                    |
| 7    | 45.00s  | UNATTENDED         | Compare the specs, rank the checks, replay both sides. No input from here.                                                      |
| 8    | 52.74s  | EVIDENCE           | The legacy consumer passes on the old payload, and fails on the new one.                                                        |
| 9    | 58.57s  | PROOF              | A second consumer still passes, so the break is attributable to the removed field.                                              |
| 10   | 66.89s  | PROOF              | Removed field, both raw payloads, and the exact source line of the assertion.                                                   |
| 11   | 73.57s  | RECEIPT            | One issue receipt, keyed by a fingerprint over the change and the consumer revision.                                            |
| 12   | 87.07s  | DEDUPLICATION      | Run it again. The same receipt is reused, so there is no duplicate issue.                                                       |
| 13   | 99.13s  | NO FALSE POSITIVES | An additive release: both checks pass, so nothing is filed.                                                                     |
| 14   | 104.26s | KILL SWITCH        | A slow provider. Stop aborts the read in flight, and keeps the partial evidence.                                                |
| 15   | 114.60s | AUDIT TRAIL        | Every stage is timestamped, including the cancellation. The run exports as JSON.                                                |
| 16   | 123.28s | AGGREGATES         | Insights: outcomes, duration distribution, where the time goes, pass rate before and after.                                     |
| 17   | 134.05s | CONFIG             | Settings shows the effective provider route, the schedule, delivery, and retention.                                             |
| 18   | 142.31s | REPRODUCE          | Clone it, install it, run it. The same replay, on your machine, in under a minute.                                              |

## What the film has to prove

- A real run, trigger to verdict, with no input between.
- The model planned it (the planner pill reads Mastra, `MODEL-PLANNED` is non-zero, the trace has the tool call).
- Deduplication: the second run reuses the same receipt.
- No false positives: the additive release files nothing.
- Kill switch: Stop cancels the in-flight read and keeps partial evidence.
- Audit: the trace is timestamped and exports as JSON.
