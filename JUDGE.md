# Judge quickstart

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

The console has four tabs. Each is a real `role="tab"` with keyboard navigation and a hash URL.

| Tab      | What it proves                                                                                                                   |
| -------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Overview | Metric cards, per-stage timing, duration trend and the planner result for the selected run.                                      |
| Runs     | History, the change, consumer matrix, raw payload comparison, issue receipt, run trace and the roadmap.                          |
| Insights | Outcome ring, duration distribution, average stage cost, consumer pass rate before and after, scenario coverage and planner mix. |
| Settings | Effective runtime config, provider route with **Test model route**, browser preferences and safe actions.                        |

## Terminal verification

```sh
pnpm redpoll scenarios
pnpm --silent redpoll run removed --json
pnpm redpoll runs
pnpm redpoll inspect
pnpm test
pnpm trap-pack
```

`pnpm trap-pack` runs the internal hostile-input corpus and rewrites `traces/trap-pack.json`. The schedule is optional: set `REDPOLL_SCHEDULE_CRON=*/30 * * * *` before `pnpm demo` and the runtime replays a scenario on that cron with no HTTP trigger, shown in the planner card.

The verified regression command exits with status 1. See [Integration profiles](docs/profiles.md) to verify a configurable pair of versions independently of the console. The quickstart saves a local issue receipt. A configured [model planner](docs/model-planner.md) or [GitHub destination](docs/github.md) can be exercised separately.
