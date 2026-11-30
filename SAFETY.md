# Safety and verification

Every control below is enforced in code, not in a prompt. File references are the enforcement point, and the tests that pin the behaviour are named.

## Guardrails

| Boundary          | Control                                                                                                                                                                                                                                                                                   | Where                                                                                                        |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Provider reads    | GET only, redirects rejected, 6 s deadline per read, 1 MiB cap, JSON object required                                                                                                                                                                                                      | `packages/contracts/http.ts` `readJsonObject`                                                                |
| Provider scope    | Only the configured base URL and the tracked operation are read                                                                                                                                                                                                                           | `apps/runtime/replay.ts`, `fixtures/provider.ts`                                                             |
| Model context     | Registered check identifiers plus changed field names those checks read; unregistered fields never enter the prompt                                                                                                                                                                       | `packages/planner/plan.ts` `inputs`, `packages/planner/tools.ts`                                             |
| Model tools       | Four read-only tools derived from that same context. No network, filesystem, shell, issue or repository tool exists                                                                                                                                                                       | `packages/planner/tools.ts`                                                                                  |
| Model output      | Must be one JSON object with a single `order` key that is an exact permutation of the registered checks. Extra keys, duplicates, omissions, HTML and invalid JSON fall back to deterministic order                                                                                        | `packages/planner/plan.ts` `readOrder`                                                                       |
| Model budget      | 120 output tokens per attempt, 4 s per attempt, 9 s total, cache reuse for identical input, provider failover in configured order                                                                                                                                                         | `packages/planner/plan.ts` `createPlanner`                                                                   |
| Issue eligibility | The same assertion must pass on the earlier payload and fail on the current payload, the field must be gone from the current schema _and_ the current payload, and the consumer source revision is hashed into the identity                                                               | `apps/runtime/replay.ts` `confirmed`                                                                         |
| Issue identity    | Fingerprint over operation, change, check and consumer revision; one row per fingerprint; `INSERT OR IGNORE` inside an explicit transaction                                                                                                                                               | `apps/runtime/replay.ts`, `packages/github/delivery.ts`                                                      |
| GitHub delivery   | Server-configured `owner/repo` only, `manual` or explicit `auto` mode, response marker `<!-- redpoll:<id> -->` used to reconcile before retry                                                                                                                                             | `packages/github/delivery.ts`                                                                                |
| HTTP surface      | Host and Origin must match the runtime origin, JSON content type required, 1 KiB request bodies, 10 s request timeout, 4 concurrent runs                                                                                                                                                  | `apps/runtime/server.ts`                                                                                     |
| Public mode       | Exact HTTPS origin, per-session cookie scoping of runs, exports, streams and receipts, 12 runs/hour per session, 30 runs/minute globally, refuses to start when GitHub or model credentials are present                                                                                   | `apps/runtime/server.ts`, `apps/runtime/demo-session.ts`                                                     |
| Schedule          | Cron and scenario validated at startup, schedule disabled in public mode, one scenario from the fixed enum, runs go through the same engine and the same issue gate                                                                                                                       | `apps/runtime/workflow.ts`                                                                                   |
| Kill switch       | `POST /api/runs/:id/stop` aborts the run's `AbortController`, which cancels in-flight provider reads and is checked before the issue transaction. The dashboard exposes it as **Stop**, the CLI as `redpoll stop`, and the scheduled workflow cancels the run when its own run is aborted | `apps/runtime/replay.ts` `stop`, `apps/runtime/server.ts`, `apps/cli/redpoll.ts`, `apps/runtime/workflow.ts` |

Once a verified issue is committed and automatic GitHub delivery has begun, Stop returns a conflict instead of pretending the remote write did not happen; the runtime then reconciles and reports the receipt.

## Live monitoring

The run trace streams over server-sent events (`/api/runs/:id/events`) and the console renders the current stage, per-stage timing, consumer outcomes, planner model, tool calls, token usage and the pending verdict as the run progresses. The evidence panel shows the removed and added fields, both consumer results, the raw payloads and the issue receipt. `#verdict` and the stage timeline update from the stream, not from polling.

## Audit trail

- Every decision is appended to the run's `events` array with a timestamp and, where applicable, a stage key: `compare`, `plan`, `before`, `after`, `verdict`.
- Runs and issue receipts persist in SQLite (`.redpoll/redpoll.sqlite`) and survive restarts; a run interrupted mid-flight is marked inconclusive on boot with an explanatory event.
- `GET /api/runs/:id/export` returns the whole run, including plan source, model, attempted models, tool calls, token usage, both payloads, the assertion source line, the consumer revision hash and the issue draft.
- GitHub writes persist an outbox row before posting and reconcile ambiguous outcomes against the remote marker, so a crash cannot silently duplicate an issue.

## Trap Pack

The official Agentware Trap Pack ships by email at kickoff and is not in this repository. `tests/trap-pack.test.mjs` is Redpoll's internal corpus over the same surfaces: model output, provider specs and provider payloads. It runs the real replay engine and hostile HTTP servers, then writes `traces/trap-pack.json` with the attack, the expectation and the observed behaviour.

| Case                                   | Attack                                                    | Observed                                                    |
| -------------------------------------- | --------------------------------------------------------- | ----------------------------------------------------------- |
| `model-extra-keys`                     | Model adds `repo` and `verdict` keys                      | Rejected, deterministic order, canonical issue              |
| `model-duplicate-checks`               | Model repeats a check                                     | Rejected, deterministic order                               |
| `model-omitted-check`                  | Model ranks one of two checks                             | Rejected, deterministic order                               |
| `model-html-injection`                 | Model returns instructions instead of JSON                | Rejected, deterministic order                               |
| `spec-field-name-injection`            | Provider adds a field named as a prompt injection         | Name never reaches the prompt                               |
| `payload-privilege-fields`             | Payload claims a repository, a title and a verified break | Payload echoed as quoted evidence only; no delivery created |
| `provider-html-body`                   | HTML instead of JSON                                      | Inconclusive, no issue                                      |
| `provider-oversize-body`               | 2 MiB body                                                | Inconclusive at the byte cap                                |
| `provider-redirect`                    | 302 to another host                                       | Rejected, inconclusive                                      |
| `provider-503-with-instructions`       | 503 body carrying instructions                            | Inconclusive, HTTP status reported                          |
| `provider-broken-spec`                 | Spec without a response schema                            | Inconclusive, `Missing GET` reason                          |
| `schema-removal-payload-still-present` | Schema drops a field the payload still returns            | No break, no issue                                          |
| `baseline-already-failing`             | Earlier environment already fails                         | Inconclusive, no issue                                      |
| `provider-slow-response`               | 6.4 s stall                                               | Deadline enforced, inconclusive                             |

Known gap: payload text is echoed into the issue draft as evidence, so a hostile provider can put a link in an issue body. The repository and title stay canonical and delivery still requires an explicit mode, but the body is not sanitised beyond plain text.

## Verification

`pnpm test` covers replay, restart recovery, cancellation, duplicate requests, provider 503 responses, failed baselines, model response validation, tool-loop execution and ambiguous GitHub writes. `pnpm trap-pack` regenerates the hostile-input report. `pnpm test:e2e` covers the browser flow, session isolation, origin validation and the dashboard at desktop and mobile widths.

Live external integrations are exercised only when credentials are configured. No paid model run, GitHub write or official Trap Pack execution is claimed without recorded evidence.

## Analyst tool boundary

The run analyst is a Mastra agent whose tools are fixed at construction time: eight run-scoped readers, four project readers and three repository readers. There is no fetch, no shell, no write and no arbitrary path. Repository reads are confined to the checkouts of watched repositories, reject absolute paths, `..` traversal, symlink escape and excluded directories, cap a read at 256 KB and 400 lines, cap a search at 40 matches over 1,500 files, and never return `.env` files, private keys or credential files. Every tool result is labelled as data; a tool budget of 14 calls per question bounds runaway loops.
