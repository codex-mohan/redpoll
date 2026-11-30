# Redpoll roadmap

Ordered by leverage. Each item states what ships and how it is accepted. "Now" is implemented in this repository; anything else is planned and not claimed as verified.

## Now

| Capability                                         | Acceptance                                                                                                                                        |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Verified old/new replay with deduplicated receipts | The same consumer revision passes before and fails after the change, and a repeat replay reuses the identical issue fingerprint.                  |
| Mastra planner with ordered provider failover      | The configured route is validated at startup, an invalid plan advances to the next provider, and usage and attempts are reported.                 |
| Hosted fixture with session budgets                | Per-browser run history and receipts, per-session and global budgets, request deadlines and a cancel path.                                        |
| Console with Bklit charts and Framer Motion        | Real run data in every chart, keyboard-operable points, reduced-motion support and no horizontal overflow at 390 px.                              |
| Unattended cron trigger                            | A Mastra workflow replays a configured scenario on a cron with no HTTP request, and each fire leaves the same trace.                              |
| Tool-using planner                                 | The agent inspects changed fields and registered checks through four read-only tools, and the trace records each call.                            |
| Durable release and push intake                    | Deliveries wait at replay capacity, link to one run ID, and recover queued or interrupted work after restart.                                     |
| Complete GitHub review recovery                    | The outbox persists the comment, check run, and any verified issue together before sending the first write.                                       |
| Agent activity and workflow controls               | Agents shows live replay stages, active PR reviews, queued webhooks, and recent GitHub delivery. Pause, Resume, and Stop sit above that activity. |

## Next

4. **Provider revisions per watch.** Select the baseline and current revisions from the trigger, record both in the run, and skip unchanged snapshots.
5. **Run evidence.** Present the trigger, affected source line, before and after assertions, planner route, tool usage, and GitHub delivery status in Runs. Link to the same evidence from Ask.
6. **Planner evaluation.** Compare model-assisted and deterministic ordering on the same cases. Record the time until a verified failure is visible to the operator, total latency, and token cost.
7. **Custom reviewer profiles.** Register named watchers with a trigger, consumer group, model route, and report format. Keep verified verdicts and GitHub write authorization in the runtime.

### Additional improvements

| Capability                      | Acceptance                                                                                                                   |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Scheduled profile watches       | Start and pause per-profile watches from the dashboard, see the last successful poll and open the evidence each poll writes. |
| Run comparison across revisions | Select two runs and see field changes, consumer outcomes and stage timings side by side, attributed to provider revisions.   |
| Retention and trend window      | Configure how many runs are retained and show trends beyond the current 48-run window without re-querying every row.         |

## Later

| Capability               | Acceptance                                                                                                           |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| GitHub App installations | Scope delivery by installation and repository, reconcile receipts and surface delivery retries in the dashboard.     |
| Multi-operation coverage | Map changes across several operations to source-linked checks and make uncovered operations visible.                 |
| Durable execution        | Resume work after restart and expose watcher health, backoff and cancellation from the console.                      |
| Native spec ingestion    | Fetch and diff pinned upstream specs with conditional requests, size caps and content-hash caching across providers. |

## Explicitly out of scope

- Accepting arbitrary repositories, URLs or shell commands from a public endpoint.
- Letting a model decide the verdict, the issue body or the destination.
- A Rust rewrite: the measured stages are dominated by HTTP and SQLite, so a separate binary would add setup cost without a proven gain.
