# Judge quickstart

## Three minutes: the proof already on GitHub

A sample customer repository, [codex-mohan/redpoll-demo-service](https://github.com/codex-mohan/redpoll-demo-service), is a small shipment tracker. Its provider released `v1.5.0`, which renamed `state` to `status`. The pull request that pins the new release is [PR #1](https://github.com/codex-mohan/redpoll-demo-service/pull/1), and Redpoll acted on it through its GitHub App:

| Where                                                                            | What you will see                                                                                                                                                                |
| -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [PR #1 conversation](https://github.com/codex-mohan/redpoll-demo-service/pull/1) | One Redpoll comment: mapping through the code graph, the provider delta, and the declared checks — `lifecycle field` passes before and fails after, `compatibility field` holds. |
| [Checks](https://github.com/codex-mohan/redpoll-demo-service/pull/1/checks)      | The repository's own CI is red, and the Redpoll App check is on the same commit.                                                                                                 |
| [Issue #3](https://github.com/codex-mohan/redpoll-demo-service/issues/3)         | The receipt Redpoll filed: profile, field, both sides, mapping, suggested migration.                                                                                             |
| [Actions run](https://github.com/codex-mohan/redpoll-demo-service/actions)       | The CI job that the provider release broke.                                                                                                                                      |

Nothing in that repository was edited by Redpoll. It read the pull request, replayed the repository's declared checks against the previous and current provider payloads, and wrote the verdict where the developer already looks. The App installation covers all repositories; the demo repository is the watched set for this scenario.

## Fifteen minutes: run it yourself

Node.js 24 or newer and pnpm 10.

Start the project with Node.js 24 or newer and pnpm 10:

```sh
pnpm install --frozen-lockfile
pnpm demo
```

Open [the local console](http://127.0.0.1:4173) and run these replays. Use the history filter or download a JSON trace to inspect any result.

| Scenario                 | Expected result                                                                                     |
| ------------------------ | --------------------------------------------------------------------------------------------------- |
| Breaking change          | Legacy check passes before and fails after. Compatible check passes twice. One local issue receipt. |
| Repeat field removal     | Same issue ID, marked existing.                                                                     |
| Additive change          | Both checks pass on both versions.                                                                  |
| Failing baseline         | Inconclusive, with a failed previous check and zero issue receipts for this run.                    |
| Provider unavailable     | Inconclusive, with the provider's HTTP 503 reported in the trace.                                   |
| Slow response, then Stop | Stopped, with completed evidence retained and no issue receipt for this run.                        |

The checked-in [trace exports](traces/README.md) show representative results. [Hosting instructions](docs/deploy.md) cover the isolated browser demo.

## What the console shows

The console has five tabs. Each is a real `role="tab"` with keyboard navigation and a hash URL.

| Tab      | What it proves                                                                                                                   |
| -------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Overview | Metric cards, per-stage timing, duration trend and the planner result for the selected run.                                      |
| Runs     | History, the change, consumer matrix, raw payload comparison, issue receipt, run trace and the roadmap.                          |
| Ask      | A streaming analyst scoped to the selected run with fifteen read-only tools, persisted conversations and cited evidence.         |
| Insights | Outcome ring, duration distribution, average stage cost, consumer pass rate before and after, scenario coverage and planner mix. |
| Settings | Watched repositories with their declared profiles and code graphs, effective runtime config, provider route probe, preferences.  |

## Terminal verification

```sh
pnpm redpoll scenarios
pnpm --silent redpoll run removed --json
pnpm redpoll runs
pnpm redpoll inspect
pnpm test
pnpm trap-pack
pnpm redpoll repo
pnpm redpoll review https://github.com/codex-mohan/redpoll-demo-service/pull/1 --dry
pnpm redpoll mcp
```

`pnpm trap-pack` runs the internal hostile-input corpus and rewrites `traces/trap-pack.json`; the official Agentware Trap Pack, developer-workflow track, is recorded in [tests/trap-pack/RESULTS.md](tests/trap-pack/RESULTS.md). The schedule is optional: set `REDPOLL_SCHEDULE_CRON=*/30 * * * *` before `pnpm demo` and the runtime replays a scenario on that cron with no HTTP trigger, shown in the planner card.

The verified regression command exits with status 1. See [Integration profiles](docs/profiles.md) to verify a configurable pair of versions independently of the console. The quickstart saves a local issue receipt. A configured [model planner](docs/model-planner.md) or [GitHub destination](docs/github.md) can be exercised separately.
