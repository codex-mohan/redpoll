# Redpoll architecture

Redpoll responds to a vendor API release, verifies downstream impact against unchanged consumer code, and records the evidence someone needs to fix it.

```mermaid
flowchart TD
    UI["Evidence console"] -->|"Run fixture replay"| HTTP["Runtime HTTP API"]
    HTTP --> RUN["Replay engine"]
    RUN -->|"Fetch old and new specs and responses"| PROVIDER["Versioned provider sandbox"]
    RUN -->|"Run the same checks twice"| CHECKS["Pinned consumer checks"]
    RUN --> GATE{"Verified regression?"}
    GATE -->|"Pass before, fail after, removed field"| ISSUE["Deduplicated local issue"]
    GATE -->|"Pass, stop, or insufficient evidence"| TRACE["Run evidence and trace"]
    ISSUE -->|"Configured loopback runtime"| GH["GitHub delivery"]
    ISSUE --> TRACE
    TRACE -->|"Server-sent events"| UI
```

## App structure

| Path                          | Responsibility                                                                   |
| ----------------------------- | -------------------------------------------------------------------------------- |
| `apps/web/index.html`         | Evidence console markup and bundled design assets                                |
| `apps/web/charts.tsx`         | Bklit-style area, sparkline, histogram and bar primitives                        |
| `apps/web/dropdown.ts`        | Custom combobox that drives the native select                                    |
| `apps/web/console.css`        | Design system: square panels, hairline rules, hatching, responsive breakpoints   |
| `apps/web/runtime.ts`         | Tabs, API calls, live run stream, compare view, history, stop, planner, settings |
| `apps/web/analytics.tsx`      | Overview: metric cards, stage timeline, duration chart                           |
| `apps/web/insights.tsx`       | Insights: outcome ring, distribution, stage cost, resilience, coverage, mix      |
| `apps/cli/redpoll.ts`         | Local runtime commands and direct profile check and watch commands               |
| `packages/contracts/`         | Bounded JSON HTTP client, OpenAPI field comparison and declarative profiles      |
| `packages/planner/`           | Bounded planner with failover, Mastra agent and provider configuration           |
| `packages/github/`            | Repository-scoped issue delivery and durable reconciliation                      |
| `apps/runtime/server.ts`      | HTTP routes, origin validation, provider probe and SQLite initialization         |
| `apps/runtime/replay.ts`      | Spec comparison, check selection, cancellation, evidence and issue persistence   |
| `fixtures/provider.ts`        | Versioned HTTP OpenAPI specs and shipment responses                              |
| `fixtures/shipment-probes.ts` | Legacy and compatible consumer assertions                                        |
| `tests/replay.test.mjs`       | End-to-end checks for a break, control, cancellation, duplicates and restart     |

## Behaviors

- **Removed field.** The legacy consumer passes against the previous payload and fails against the current payload. The compatible consumer passes against both. The dashboard includes the actual assertion, its source line and the hash of the unchanged consumer source.
- **Additive release.** Both consumer checks pass. The runtime preserves the OpenAPI change and the replay evidence.
- **Delayed release.** Stop aborts the pending HTTP request. The stopped run and its partial evidence remain available.
- **Repeated release.** SQLite enforces one issue per operation, change, check and source revision. The runtime persists a receipt and streams it to the console.
- **Restart.** Completed runs and issue receipts survive. An interrupted run is marked inconclusive on startup.
- **Configured profile.** The CLI compares two operator-defined targets using the same field comparison as the fixture runtime. It reports evidence directly and can poll for spec changes.

## Deployment boundary

The fixture console and local JSON endpoint accept release events. The Mastra planner ranks registered read-only checks and fails over through the configured models before local ordering; `POST /api/planner/probe` exercises that route without starting a replay. The dashboard uses persisted runs and SSE to update the metric cards, stage timings, duration chart, outcome totals and scenario mix alongside the selected replay evidence. A verified result can go through the repository-scoped GitHub writer on loopback. Hosted mode keeps each browser session's evidence and issue receipts separate, and disables external integrations. [Hosting instructions](docs/deploy.md) describe the proxy and volume setup.

See [phases.md](phases.md) for implementation gates and the demo outline.
