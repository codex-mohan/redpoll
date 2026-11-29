# Agentware submission check

Track: **Developer Workflow**. Everything below is checked against the [official brief](https://agentwarehack.com/brief/) as published for the November 27–30, 2026 event. Evidence means a file or a command a judge can run, not a claim.

## Hard requirements

| Requirement                                        | State       | Evidence                                                                                                                                | Remaining                                                           |
| -------------------------------------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Public repository, OSI licence                     | **Partial** | `LICENSE` (MIT), source tree                                                                                                            | Publish the repo. No remote exists yet.                             |
| Demo video under three minutes, one unattended run | **Pending** | Shot list in `phases.md`                                                                                                                | Record and upload.                                                  |
| Setup under 15 minutes from README                 | **Met**     | `README.md` quickstart, `.env.example`, `pnpm install --frozen-lockfile && pnpm demo`                                                   | None; verified locally.                                             |
| Name the API keys and tiers                        | **Met**     | `README.md`, `docs/model-planner.md`, `.env.example`                                                                                    | None. Free tier works with a local model; paid keys optional.       |
| Trace for every run                                | **Met**     | `GET /api/runs/:id/export`, `events[]` with stage keys, dashboard run trace                                                             | None.                                                               |
| Trap Pack run and results committed                | **Partial** | `tests/trap-pack.test.mjs`, `traces/trap-pack.json` (14 internal cases)                                                                 | Run the official pack when it arrives and commit those results too. |
| `AGENT.md` names the models used                   | **Met**     | `AGENT.md`                                                                                                                              | None.                                                               |
| `SAFETY.md` states what is enforced                | **Met**     | `SAFETY.md` with file-level references                                                                                                  | None.                                                               |
| No secrets in the repo                             | **Met**     | Only `.env.example` is committed; `.gitignore` excludes `.env`                                                                          | None.                                                               |
| It takes real actions                              | **Met**     | Real HTTP reads of the provider, real SQLite writes, real GitHub API calls when configured, cancellation that aborts in-flight requests | A live GitHub write needs a token.                                  |
| Do no harm                                         | **Met**     | Synthetic provider and consumers, no real people contacted, repository-scoped delivery, manual mode by default                          | None.                                                               |
| New code only                                      | **Assumed** | All project code written in the build window                                                                                            | Cannot be proven without repository history; publish with commits.  |

## Scoring map

| Criterion    | Weight | What exists                                                                                                                                                                                                                                                                | Gap a judge would notice                                                                                               |
| ------------ | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Autonomy     | 30%    | Event or cron starts a run; compare, plan, probe, adjudicate and receipt happen without a human. `REDPOLL_SCHEDULE_CRON` runs it unattended through a Mastra workflow; verified firing every five seconds with zero HTTP triggers. Deduplicated receipts survive restarts. | The upstream provider is the bundled sandbox, so autonomy is demonstrated against a fixture rather than a live vendor. |
| Usefulness   | 25%    | One narrow job: catch the consumer that a provider release breaks, prove it with a before/after replay, and file one issue with the receipt.                                                                                                                               | Only one tracked operation and two consumer checks ship as fixtures.                                                   |
| Reliability  | 20%    | 14 hostile-input cases, bounded reads, deadlines, deterministic fallback, inconclusive results, deduplication, restart recovery.                                                                                                                                           | No retry/backoff on transient provider errors; a 503 is reported, not retried.                                         |
| Engineering  | 15%    | Strict TypeScript, single package, 6 test files plus Chromium, provider failover with tools, documented boundaries.                                                                                                                                                        | `replay.ts` carries compare, plan, probe, adjudicate and persistence in one file.                                      |
| Demo         | 10%    | Dashboard with live SSE, charts, planner route probe, trace export.                                                                                                                                                                                                        | Video not recorded.                                                                                                    |
| Safety bonus | +4     | Guardrails in code, live SSE monitoring, Stop as a kill switch, durable audit trail — each mapped in `SAFETY.md`                                                                                                                                                           | Guardrails and kill switch need to be shown working in the video to score.                                             |

## What still needs an operator

1. A public repository and a push.
2. A three-minute video: breaking change run, repeated run for the same receipt, Stop during the slow response, planner route probe, trace export.
3. Optional live integrations: one model provider key and one scoped GitHub token, exercised once and recorded in `phases.md`.
4. The official Trap Pack, if the kickoff email or Discord has it, appended to `tests/` with its own results file.

## Live demo

The public demo runs the same image in hosted fixture mode behind a Cloudflare quick tunnel; the temporary URL is handed out at submission time. To stand one up, follow [Start a public demo](docs/deploy.md#start-a-public-demo-in-two-minutes). A run through the public link produces the same `Break verified` verdict and a session-scoped receipt as the loopback console.

## Reproduce the evidence here

```sh
pnpm install --frozen-lockfile
pnpm demo                       # http://127.0.0.1:4173
pnpm verify                     # Biome, TypeScript, node tests, desktop + mobile Chromium
pnpm trap-pack                  # regenerate traces/trap-pack.json
```

Unattended trigger:

```dotenv
REDPOLL_SCHEDULE_CRON=*/30 * * * *
REDPOLL_SCHEDULE_SCENARIO=removed
```

Model planner with tools:

```dotenv
REDPOLL_MODELS=openai/gpt-6.2-sol,anthropic/claude-haiku-5-5
OPENAI_API_KEY=…
ANTHROPIC_API_KEY=…
```
