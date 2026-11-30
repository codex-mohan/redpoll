# Demo narration

The generated files (`intro.mp4`, `master.mp4`, `redpoll-demo.mp4`, `raw.webm`, `voice2/`, `cues.json`, `intro-cues.json`, `proof/`) stay outside the repository, in `~/redpoll-demo-artifacts`. Rebuild them with the commands below; only the finished `redpoll-demo-voice.mp4` is tracked.

Recorded against the running runtime: `node scripts/record-intro.mjs && node scripts/record-demo.mjs && node scripts/narrate.mjs && node scripts/mux-voice.mjs`.
`record-demo.mjs` writes `demo/cues.json`; `mux-voice.mjs` places each line on its cue. The GitHub beat
navigates to the live pull request, so the video shows the App's comment, check run and issue.

Voice: en-US-AndrewNeural, -4%. Output: `demo/redpoll-demo-voice.mp4` — 2:32, 17 lines. The GitHub beat cycles the real pull request, checks and issue pages captured in `demo/proof/`.

| Line | Intro at | Narration                                                                                                                                 |
| ---- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | 1.8      | Provider releases break consumers that nobody changed.                                                                                    |
| 2    | 7.0      | Redpoll replays a repository's declared checks against the previous and the current API. It acts only on a pass that becomes a failure.   |
| 3    | 17.0     | A watched repository, a declared profile, a streaming analyst, pull request review with a check run, and an MCP server for coding agents. |
| 4    | 28.0     | This is the console, recorded live.                                                                                                       |
| 5    | —        | Overview: the last verdict, the replay metrics, the duration chart, and the repositories under watch.                                     |
| 6    | —        | Each repository declares what it reads in a profile. Those checks own the verdict, not the model.                                         |
| 7    | —        | A breaking release. Compare the specifications, then replay.                                                                              |
| 8    | —        | The legacy consumer passes on the previous payload and fails on the current one.                                                          |
| 9    | —        | A second consumer still passes, so the break is attributable to the removed field.                                                        |
| 10   | —        | Removed field, both raw payloads, and the source line of the assertion.                                                                   |
| 11   | —        | One receipt, keyed by the change and the consumer revision.                                                                               |
| 12   | —        | Ask the analyst. The answer streams, and it reads the run, the project, and the watched checkout.                                         |
| 13   | —        | An additive release: both checks pass, so nothing is filed.                                                                               |
| 14   | —        | On GitHub, the App has already acted: one review comment, one check run on the head commit, and one issue with the receipt.               |
| 15   | —        | Insights: outcomes, duration distribution, where the time goes.                                                                           |
| 16   | —        | Settings: the watched repositories, their profiles and graphs, the provider route, the schedule.                                          |
| 17   | —        | Review maps a pull request through the code graph, and coding agents call the same evidence over MCP. Clone it and run it.                |
