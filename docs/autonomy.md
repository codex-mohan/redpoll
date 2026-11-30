# Autonomy audit

What "hands-free" means here: no human input between an upstream release and a
written verdict, deterministic authorisation, recovery after a crash, and a
visible failure when something is missing. `scripts/audit-autonomy.mjs` starts a
throwaway runtime (separate port, temporary database, no credentials), lets it
run unattended, kills it mid-flight, restarts it, and replays the failure modes.

## Measured

| Property              | How it was exercised                              | Result                                                               |
| --------------------- | ------------------------------------------------- | -------------------------------------------------------------------- |
| Unattended trigger    | `REDPOLL_SCHEDULE_CRON='*/10 * * * * *'`, no HTTP | 2 runs in 26 s, both with `Scheduled release event received`         |
| Deterministic verdict | same, no model key                                | `Break verified` both times; planner fell back to local ordering     |
| Crash recovery        | `SIGKILL` during a `delayed` run, then restart    | interrupted run persisted as `Inconclusive` with its 6 events intact |
| Deduplication         | five `removed` runs against one database          | one receipt `4ccfe001…`, the four later runs mark `reused: true`     |
| Provider outage       | `unavailable` (HTTP 503)                          | `Inconclusive`, no issue                                             |
| Failing baseline      | `baseline` (previous side already fails)          | `Inconclusive`, no issue                                             |
| Cancellation          | `POST /api/runs/:id/stop` (JSON body)             | `202 {stopped:true}`, run `Stopped` at 1.0 s                         |
| Model outage          | no `REDPOLL_MODELS`                               | planner deterministic, analyst returns the recorded summary          |

Median replay is 2–4 s on loopback; the cron path adds no model latency when no
key is configured.

## Where it is not yet hands-free

1. **No webhook intake.** The trigger is a cron or an HTTP release event. A
   provider that only announces changes by webhook still needs the operator to
   point it at the runtime.
2. **No delivery retry or alerting.** A pending GitHub write is reported as
   `pending` and reconciled on the next publish; nothing retries on its own and
   nothing pages a human when it stays pending.
3. **No dead-man's switch.** If the process is down, the cron does not fire and
   no one is told. There is no heartbeat to an external monitor.
4. **Deduplication is keyed to content.** Any edit to the consumer file or its
   declared profile changes the revision and therefore the fingerprint; the same
   break then produces a second receipt by design, not by accident.
5. **`stop` requires a JSON body.** A bare POST returns `400 Expected
   application/json`. Clients must send `{}`; this costs nothing in the console
   but is an API sharp edge for scripted operators.

## Score against the published weights

| Weight | Area        | Evidence                                                                                                    | Assessment                                                                               |
| ------ | ----------- | ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| 30%    | Autonomy    | cron trigger, deterministic gate, dedup, crash recovery                                                     | strong: the loop closes without a human, but it closes only on schedule or an HTTP nudge |
| 25%    | Usefulness  | live PR comment, check run and issue on the sample repository; declared profiles own the verdict            | strong for the break path; no fix verification, one provider sandbox                     |
| 20%    | Reliability | recovery, inconclusive on outage, dedup, bounded HTTP, redaction, 82 tests                                  | good; retries and alerting are the holes                                                 |
| 15%    | Engineering | strict TypeScript, 15 analyst tools, MCP server, App auth, trap-pack results                                | strong                                                                                   |
| 10%    | Demo        | 2:32 narrated, real GitHub proof, correct icon                                                              | strong                                                                                   |
| bonus  | Safety      | data-not-instructions, allowlisted fetches, secret exclusion, hosted credential refusal, outbound redaction | strong                                                                                   |

Rough total: **76–82 of 100** on the published weights, with the safety bonus on
top of that.

## The three changes that would move it a tier

1. **Webhook intake with signature verification** (≈2 h): `pull_request`,
   `release` and `push` events become the trigger, the App installation supplies
   the repository list, and the cron stays as a fallback.
2. **Delivery supervision** (≈1 h): exponential backoff for `pending` writes,
   a receipt read-back on every pass, and a structured log line that an external
   monitor can alert on.
3. **Heartbeat** (≈20 min): one `POST` every N minutes to a webhook URL, so a
   dead runtime is visible instead of silent.
