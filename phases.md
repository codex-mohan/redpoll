# Redpoll phases

| Phase                        | State                | Exit evidence                                                                                                                                                                                                                                                                                |
| ---------------------------- | -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0. Concept and design        | Implemented          | Near-black geometric console, square edges, hairline rules, discrete hatching, bundled type and a sample workflow.                                                                                                                                                                           |
| 1. Runtime replay            | Verified locally     | HTTP release event, old/new provider comparison, pinned consumer source, SSE, cancellation, issue deduplication and restart recovery.                                                                                                                                                        |
| 2. CLI and integrations      | Verified locally     | User-facing commands and exit codes, profile checks and watch; GitHub delivery and planning exercised against simulated services.                                                                                                                                                            |
| 3. Packaging and hosting     | Implemented locally  | Fixture-only hosted mode, session-scoped evidence, request budgets, health endpoint, Dockerfile, Compose and CI workflow.                                                                                                                                                                    |
| 3b. Console and planner      | Verified locally     | Four metric cards, stage timeline revealed from the recorded event sequence at reading pace, Bklit duration chart with keyboard points and a per-repository legend, outcome ring, scenario mix, roadmap panel, and a provider route probe.                                                   |
| 3c. Agent tooling and cron   | Verified locally     | Four read-only planner tools with a multi-step tool loop and trace entry, plus a Mastra scheduled workflow firing runs with no HTTP trigger.                                                                                                                                                 |
| 3d. Hostile input corpus     | Verified locally     | 14 internal Trap Pack cases over model output, provider specs and payloads; results committed in `traces/trap-pack.json`.                                                                                                                                                                    |
| 3e. Tabbed console           | Verified locally     | Overview, Runs, Agents, Ask, Insights and Settings use keyboard tabs and hash URLs. Desktop and mobile Chromium fixtures exercise live activity updates, run links, and workflow controls in Agents.                                                                                         |
| 4. Watched repositories      | Verified locally     | Repository set in SQLite with per-repo consumers, checkout and graph; declared `redpoll.profile.json` drives the verdict; console add, remove and reindex; each review replay is recorded as a run carrying its repository, so charts and the watched list attribute results per repository. |
| 5. Pull request review       | Tested against mocks | Graph mapping, replay of the repository's checks, one comment updated in place, `redpoll/replay` check run, scope guard and dry mode. Live write pending token.                                                                                                                              |
| 6. Analyst and agent tools   | Verified locally     | Streamed answers over SSE, 15 read-only tools, 14-call budget, per-run history in SQLite, bounded repo reads with secret exclusion.                                                                                                                                                          |
| 7. MCP server                | Verified locally     | `pnpm redpoll mcp` over stdio JSON-RPC: initialize, tools/list, four tools, loopback-only transport, error paths.                                                                                                                                                                            |
| 8. Official Trap Pack        | Verified locally     | Developer-workflow track executed deterministically and live; results and honest misses in `tests/trap-pack/RESULTS.md`.                                                                                                                                                                     |
| 4. Evaluation and submission | In progress          | Judge guide, recorded fixture traces, benchmark sample, and submission metadata included. Live and official evaluation require organizer or account access.                                                                                                                                  |

## Local evaluation

An HTTP benchmark on the Windows development machine with Node 25.2.1 measured 342 ms to start the process, 211 ms for the first scenario, and 79 ms median / 112 ms p95 for 20 warmed breaking replays using a 25 ms polling interval. These timings cover the bundled sandbox and local SQLite. They exclude browser asset load, GitHub, model response time, and larger specs. The Rust toolchain previously compiled a proof of concept. TypeScript remains the runtime because no measured CPU bottleneck justifies a separate binary.

Test with `pnpm verify` after installing Chromium. See [recorded evidence](traces/README.md) and the [judge runbook](JUDGE.md). The official Trap Pack evaluation is separate from the project regression tests.

## Three-minute demo

| Time      | Show                                                                                                             |
| --------- | ---------------------------------------------------------------------------------------------------------------- |
| 0:00–0:20 | Show a provider release where the consumer source is unchanged. Run **Breaking change**.                         |
| 0:20–1:30 | Show the verified field removal, exact source line, legacy fail, compatible pass, and locally persisted receipt. |
| 1:30–1:55 | Repeat the breaking change and verify the receipt ID stays the same. Show the additive control.                  |
| 1:55–2:25 | Run **Slow response**, press **Stop**, and expand the recorded cancellation.                                     |
| 2:25–2:55 | Show the judge quickstart and trace export. Include public URLs or live service evidence after verification.     |

## External gates

- Run the official Trap Pack using the kickoff attachment and record the outcomes.
- Verify one live model run and one live GitHub receipt against explicitly configured test accounts.
- Publish the public repository, deploy to an authorized HTTPS target, and verify the public URL anonymously.
- Record and verify public access to a video of at most three minutes. Submit it with the repository and evidence through the organizer's official form.

## Dashboard and Mastra verification

- The official Agentware Trap Pack, developer-workflow track, ran twice: deterministically through the code paths (`tests/trap-pack-run.test.mjs`) and live through the analyst. Results, including one honest miss, are in `tests/trap-pack/RESULTS.md`.
- Desktop and mobile Chromium exercise the dashboard bundle against intercepted HTTP and SSE using recorded replay data: chart rendering, keyboard run selection, responsive width, persisted history and planner evidence. The suite also covers the live loopback runtime for compare, export, stop and session isolation.
- The console was rebuilt with Bklit-style primitives in `apps/web/charts.tsx`. `pnpm test:e2e` and a manual 1440 px and 390 px pass exercised the metric cards, stage timeline, duration chart, outcome ring, scenario mix, planner route and roadmap panel with no horizontal overflow.
- Mastra wiring was verified end to end against a local OpenAI-compatible mock: `POST /api/planner/probe` returned `source: model`, the accepted order and token usage, and a following replay recorded `Plan: model` in its evidence. Native providers reach their real endpoints and fail with authentication errors under invalid keys, which confirms resolution without spending credits.
- `tests/mastra.test.mjs` covers ordered failover, validated probe selection, token accounting, cache reuse, omission of unregistered fields, compatible-provider validation and a real chat-completions round trip through the adapter.
- Live credentialed runs are recorded: the planner on `openrouter/anthropic/claude-haiku-5.5` and the analyst on `openrouter/deepseek/deepseek-v4.1-flash-1017`, with token usage in the run trace and in chat metadata.
- The tool loop was verified end to end against a local OpenAI-compatible mock that emits a `inspect_consumer_checks` tool call before answering: the run trace recorded `Planner tools: inspect_consumer_checks.` and usage summed across both steps (330 in / 23 out).
- The scheduled trigger was verified with `REDPOLL_SCHEDULE_CRON='*/5 * * * * *'`: two runs appeared in SQLite within 17 seconds with no HTTP request, both marked `Scheduled release event received`, reusing the same issue receipt.
- Current model identifiers were confirmed to resolve through Mastra for openai, anthropic, google, deepseek, xai, mistral and cerebras by observing provider authentication errors against a dummy key.
