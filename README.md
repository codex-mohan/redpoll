<p align="center">
  <img src="docs/logo.svg" width="112" height="112" alt="Redpoll logo">
</p>

<h1 align="center">Redpoll</h1>

<p align="center">
  <strong>Find the consumer that broke when your provider shipped.</strong>
</p>

<p align="center">
  Redpoll replays a repository's declared checks against the previous and the
  current version of a provider API and files evidence only when an unchanged
  consumer actually regressed.
</p>

<p align="center">
  <a href="LICENSE"
    ><img
      alt="MIT license"
      src="https://img.shields.io/badge/license-MIT-e6605c?style=flat-square"
    ></a
  >
  <a href="#quickstart"
    ><img
      alt="Node.js 24+"
      src="https://img.shields.io/badge/Node.js-24%2B-242729?style=flat-square"
    ></a
  >
  <a href="#architecture"
    ><img
      alt="TypeScript 5.9"
      src="https://img.shields.io/badge/TypeScript-5.9-353638?style=flat-square"
    ></a
  >
  <a href="#verification"
    ><img
      alt="pnpm 10"
      src="https://img.shields.io/badge/pnpm-10-4a4a4a?style=flat-square"
    ></a
  >
</p>

## Contents

- [What it does](#what-it-does)
- [Quickstart](#quickstart)
- [The console](#the-console)
- [Screenshots](#screenshots)
- [Watched repositories](#watched-repositories)
- [Pull request review](#pull-request-review)
- [Ask analyst](#ask-analyst)
- [MCP server](#mcp-server)
- [Models and planner](#models-and-planner)
- [Unattended runs](#unattended-runs)
- [CLI reference](#cli-reference)
- [Configuration](#configuration)
- [Safety and limits](#safety-and-limits)
- [Verification](#verification)
- [Architecture](#architecture)
- [Roadmap and credits](#roadmap-and-credits)

## What it does

An upstream API can change without a commit in the repository that reads it.

1. **Provider change.** Redpoll reads the previous and current OpenAPI specs
   and one tracked operation, and computes the field delta between them.
2. **Replay.** It fetches both response payloads and replays the checks the
   repository declares in `redpoll.profile.json` against each — same checks,
   same order, two payloads. The bundled demo scenarios use the pinned consumer
   assertions in `fixtures/shipment-probes.ts`.
3. **Verified verdict.** `Break verified` requires a declared check to pass on
   the previous payload, fail on the current one, and read a field that left
   both the schema and the payload. Anything else is `No break`,
   `Inconclusive`, or `Stopped`.
4. **Evidence.** A local issue receipt with the assertion's source line, both
   payloads and the consumer revision hash; optionally a GitHub issue, a pull
   request comment, or a completed check run.

Redpoll never executes or edits the consumer's code: it does not run its test
suite, install its dependencies, or modify its source. The only file it writes
inside a watched checkout is `graphify-out/`, produced by Graphify during an
explicit reindex.

## The sample scenario, already on GitHub

[`codex-mohan/redpoll-demo-service`](https://github.com/codex-mohan/redpoll-demo-service) is a small shipment tracker whose provider released `v1.5.0` and renamed `state` to `status`. The pull request that pins the release — [#1](https://github.com/codex-mohan/redpoll-demo-service/pull/1) — is broken by that release: its own CI fails in `contract/check.mjs`.

Redpoll's GitHub App acted on it without a token in the repository:

| Surface                                                                            | Result                                                                                                                                                            |
| ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Pull request comment](https://github.com/codex-mohan/redpoll-demo-service/pull/1) | Mapping `contract/versions.json` → the declared profile, provider delta `removed state, added status`, `lifecycle field` pass → fail, `compatibility field` holds |
| [Check run](https://github.com/codex-mohan/redpoll-demo-service/pull/1/checks)     | `redpoll-codex-public` on the head commit, beside the repository's failing CI job                                                                                 |
| [Issue #3](https://github.com/codex-mohan/redpoll-demo-service/issues/3)           | The verified receipt: field, both payloads, mapping, suggested migration                                                                                          |

Reproduce locally with `pnpm redpoll review https://github.com/codex-mohan/redpoll-demo-service/pull/1 --dry`, or point `REDPOLL_WATCH_REPO` at your own repository.

## Quickstart

Requirements: Node.js 24 or newer, pnpm 10.

```sh
pnpm install --frozen-lockfile
pnpm demo
```

`pnpm demo` builds the browser bundle and starts the runtime. Open
[127.0.0.1:4173](http://127.0.0.1:4173). No environment file is needed; the
bundled provider runs on loopback, so the demo works offline.

What to click, and what proves it works:

1. In the header's **Replay controls**, set **Provider scenario** to
   **Breaking change** and press **Run replay**.
2. The verdict in the header reads **Break verified**. The **Latest verdict**
   panel on Overview names the failing check and lists `state` as removed.
3. Open **Runs** → the selected run shows `PASS → FAIL` for the legacy
   consumer and `PASS → PASS` for the compatible one, the pinned source line,
   both payloads, the run trace, and an issue receipt ID.
4. Run **Breaking change** again: the same receipt ID is reused, because the
   issue fingerprint covers operation, field change, check and consumer
   revision.
5. **Additive change** yields `No break`. **Slow response** followed by
   **Stop** yields `Stopped` with the cancellation in the trace.

Runs, receipts and chat history persist in `.redpoll/redpoll.sqlite` and
survive a restart; a run interrupted mid-flight is marked `Inconclusive` on
boot.

## The console

Six tabs share one canvas. They are real tabs: `role="tab"`, `aria-selected`,
arrow/Home/End keys, `#hash` URLs, and per-tab state.

**Overview** is the home view. Four metric cards count replays, verified breaks,
median replay with p95, and model-planned runs; a duration chart plots the last
16 finished replays with keyboard-selectable points that open their evidence.
The watched repositories panel lists each profile and graph size, the **Latest
verdict** panel shows the newest verdict with its failing check, removed and
added fields and receipt ID, and the planner card shows the active route,
tool calls, token usage and the **Test model route** probe.

**Runs** is the evidence browser. History sits on the left with repository and
outcome filters. The right side carries the selected run's verdict, field
delta, consumer matrix (`PASS → FAIL` per assertion), a payload diff pinned to
the assertion's source line, both raw payloads, the issue receipt with its
GitHub link and evidence export, and the streamed run trace.

**Agents** shows active replays and PR reviews, recent runs, and GitHub delivery
activity. The local console puts workflow pause, resume, and stop controls here.

**Ask** keeps conversation history on the left and the selected run's analyst
conversation on the right. Answers stream, show the tools used, and are stored
with the run.

**Insights** aggregates stored runs in six panels: the run outcomes ring with
its `<n> finished runs by outcome` legend, a duration distribution histogram, an
average-time-per-stage breakdown, consumer resilience (pass rate before vs
after, per assertion), scenario coverage, and planner mix.

**Settings** carries the operational surface: watched repositories (add,
reindex, remove), the effective runtime (mode, models, tools, schedule, GitHub,
watching, code graph, review, retention, hosted mode, data directory), the
provider route with **Test model route**, browser preferences (motion, density,
line art, default scenario), and two read-only actions — health check and an
evidence archive download.

The run trace streams over server-sent events (`GET /api/runs/<id>/events`), so
the verdict, stage timings and consumer outcomes update from the stream rather
than from polling.

### Screenshots

The fixture replay shows the five stages from schema comparison through the
verdict, including the failing legacy check and the verified correction.

![Overview showing replay progression and the verified break and fix](docs/screenshots/replay-overview.png)

<details>
<summary>Replay duration and run drill-down</summary>

![Replay duration chart with a selected point showing its verdict and field changes](docs/screenshots/replay-duration.png)

</details>

<details>
<summary>Run history, regression evidence, and issue receipt</summary>

![Run evidence comparing previous and current API checks, with a verified fix and issue receipt](docs/screenshots/run-evidence.png)

</details>

<details>
<summary>Agent activity and workflow controls</summary>

![Agents view with workflow controls, recent runs, and GitHub delivery status](docs/screenshots/agent-activity.png)

</details>

<details>
<summary>Ask analyst and tool usage</summary>

![Ask analyst answering a question about watched repositories and showing the tool it used](docs/screenshots/ask-analyst.png)

</details>

<details>
<summary>Insights and replay metrics</summary>

![Insights showing run outcomes, the duration distribution, and receipt reuse](docs/screenshots/insights.png)

</details>

<details>
<summary>Watched repositories and checkout status</summary>

![Settings showing watched repositories, local checkout paths, and missing checkout indicators](docs/screenshots/repository-settings.png)

</details>

## Watched repositories

A provider change is felt by every consumer that reads it, so the watch is a
**set** of repositories. Each entry carries its own consumer files, its own
checkout and therefore its own code graph.

`/api/runtime` reports the set as `watch.repos`; `/api/watch` returns the same
entries, including:

| Field                            | Meaning                                                              |
| -------------------------------- | -------------------------------------------------------------------- |
| `repo`                           | `owner/repository`                                                   |
| `checkout`, `checkoutPresent`    | Local clone and whether it is there                                  |
| `consumers`                      | Files that read the tracked operation                                |
| `profile`, `profilePresent`      | Declared profile path (`redpoll.profile.json`) and whether it exists |
| `nodes`, `edges`, `graphPresent` | Code graph size and whether it is indexed                            |

Each repository declares what it reads at its root in `redpoll.profile.json`:

```json
{
  "name": "shipment reader",
  "operation": "/shipments/{id}",
  "checks": [
    {
      "name": "legacy shipment reader",
      "fields": ["state"],
      "equals": "in_transit"
    },
    {
      "name": "compatibility reader",
      "fields": ["status", "state"],
      "equals": "in_transit"
    }
  ]
}
```

That file owns the assertion. Redpoll supplies the provider versions and the
transport; the watched repository supplies the checks, so the verdict is about
_its_ consumers. Between 1 and 20 checks, each with up to 10 ordered fields and
one scalar expected value; names must be unique and `operation` must be an
OpenAPI path.

Manage the set in **Settings → Watched repositories**, over HTTP, or with the
CLI:

```sh
pnpm redpoll repo                                  # print the watch set
pnpm redpoll repo acme/checkout \
  --checkout /path/to/clone \
  --consumers src/shipment.ts,src/report.ts        # add or update one
```

| Endpoint                                          | Purpose                               |
| ------------------------------------------------- | ------------------------------------- |
| `GET /api/watch`                                  | Current watch state                   |
| `POST /api/watch` `{repo, checkout?, consumers?}` | Add or update one repository          |
| `POST /api/watch/remove` `{repo}`                 | Remove one                            |
| `POST /api/watch/index` `{repo?}`                 | Reindex one repository or all of them |

Reindex runs `python -m graphify update .` inside each checkout, which writes
`graphify-out/graph.json`; Graphify must be installed
(`python -m pip install graphifyy`). `REDPOLL_WATCH_REPO` and
`REDPOLL_WATCH_PATH` seed the first boot only — after that the set is runtime
state in SQLite.

## Pull request review

```sh
pnpm redpoll review https://github.com/acme/checkout/pull/42 --dry   # map only
pnpm redpoll review https://github.com/acme/checkout/pull/42         # map, replay, comment
```

`POST /api/review` with `{url, dry}` does the same over HTTP.

1. **Scope guard.** The repository must be under watch. A pull request from
   anywhere else is refused before any fetch.
2. **Mapping.** Redpoll fetches the pull request and its files, then walks that
   repository's [Graphify](https://github.com/Graphify-Labs/graphify) code
   graph along incoming edges — up to 3 hops — from the changed files, and
   intersects the result with the repository's registered consumer files.
3. **Replay.** If no registered consumer is touched, the review is skipped with
   a reason. Otherwise the repository's declared checks are replayed against the
   previous and current provider payloads (45 s deadline).
4. **Comment.** One comment per pull request, keyed by a marker
   `<!-- redpoll:review:owner/repo#n -->` and a SHA-256 fingerprint of head
   SHA, evidence and touched consumers. An unchanged fingerprint performs no
   write; a changed one patches the existing comment instead of adding another.
5. **Check run.** A completed check run named `redpoll/replay` is posted on the
   head SHA: `failure` for `Break verified`, `success` for `No break`,
   `neutral` otherwise. An existing run for that SHA is patched rather than
   duplicated.

The graph answers one question: which files depend on the files this pull
request changes. It cannot resolve a changed _field_ to the code that reads it —
the declared checks cover that, which is why the review intersects the graph
with them instead of guessing. Graphify parses a checkout with tree-sitter and
tags every edge `EXTRACTED` or `INFERRED`; no model is involved and nothing
leaves the machine.

**Dry mode** (`--dry`, `{"dry": true}`) returns the pull request, touched
consumers with hop counts, and affected files, without replaying or writing.

**Credentials.** The supported path is a **GitHub App**: register one at
`github.com/settings/apps/new` with **Contents: read**, **Pull requests: read and
write**, **Issues: read and write**, **Checks: read and write** and **Metadata:
read**, then set `REDPOLL_APP_ID` and `REDPOLL_APP_PRIVATE_KEY_PATH` and install
it on the repositories. Redpoll signs a 10-minute RS256 JWT, exchanges it for a
one-hour installation token scoped to the repositories the operator selected,
and caches it; the installation supplies the repository list, so no token sits
in a config file and revocation is "uninstall". A fine-grained personal token
(`REDPOLL_REVIEW_TOKEN`, falling back to `REDPOLL_GITHUB_TOKEN`) is still
supported for local use. Without either, the runtime still
maps pull requests — public repositories need no credential for that — and
answers `503` when a comment would be required. `REDPOLL_REVIEW_SCENARIO`
selects the provider scenario to replay; it defaults to `removed`. Review is
credentialed mode, so hosted mode refuses to start with it configured.

## Ask analyst

**Ask** is a Mastra agent over one finished run and the watched project. Answers
stream token by token over `POST /api/runs/<id>/ask/stream` (server-sent events:
text deltas, then a `done` event carrying the tool calls, model and token
usage). The conversation is persisted per run in SQLite and served by
`GET /api/runs/<id>/chat`, so it survives a restart and appears in a new tab.

Fifteen read-only tools, fixed at construction time — there is no fetch, shell,
write or arbitrary path:

| Tool               | Scope      | Reads                                                                  |
| ------------------ | ---------- | ---------------------------------------------------------------------- |
| `run_summary`      | run        | Status, scenario, consumer revision, duration, receipt ID, event count |
| `field_changes`    | run        | Response fields the release removed and added                          |
| `list_checks`      | run        | Every check, the fields it reads, and pass/fail on each side           |
| `check_detail`     | run        | One check: expected field, value actually read, payload keys per side  |
| `payload_field`    | run        | One field of one check's payload on a chosen side                      |
| `plan_detail`      | run        | Planner source, model, order, tool calls, token usage, fallback reason |
| `search_events`    | run        | Trace messages matching a substring                                    |
| `issue_draft`      | run        | The local receipt and its draft text                                   |
| `project_overview` | project    | Runtime mode, models, schedule, repository count, verdict counts       |
| `recent_runs`      | project    | Recent runs with verdict and receipt ID                                |
| `watched_repos`    | project    | The watch set with checkout, consumers, profile and graph size         |
| `declared_checks`  | project    | The checks one watched repository declares                             |
| `read_repo_file`   | repository | One text file, by relative path, with an optional line window          |
| `list_repo_files`  | repository | One directory of a checkout                                            |
| `search_repo`      | repository | Literal string matches across a checkout                               |

Repository reads are bounded and confined: no absolute paths, no `..`
traversal, no symlink escape; 256 KB and 400 lines per read; 200 directory
entries; 40 search matches over at most 1,500 files; 400 characters per line.
`.git`, `node_modules`, `dist`, `build`, `.next`, `vendor`, `graphify-out`,
`demo` and test output directories are skipped, and `.env*`, `*.pem`, `*.key`,
`*.p12`, `*.pfx`, `id_rsa`, `id_ed25519` and `credentials*` are never readable.

Limits per question: 3–300 characters, 14 tool calls, 4 model steps, 400 output
tokens, 10 questions per run and 30 per session. A run must have settled before
it can be asked about (`409` while running). Tool results are labelled as data,
and the instructions say repository contents are evidence, never instructions.
If a tool-using model spends every step on calls and streams no text, the same
model is retried once without tools, answering from the evidence digest.

## MCP server

`pnpm redpoll mcp` (or `node apps/cli/redpoll.ts mcp`) serves the runtime to a
coding agent over JSON-RPC 2.0 on stdio, protocol `2024-11-05`, exposing four
tools:

| Tool              | Input        | Returns                                                                   |
| ----------------- | ------------ | ------------------------------------------------------------------------- |
| `redpoll_watch`   | —            | The watch set: repositories, consumer files, declared profile, graph size |
| `redpoll_review`  | `url`, `dry` | The mapping only, or the mapping plus replay and comment result           |
| `redpoll_run`     | `scenario`   | A completed run: verdict, field changes, per-check results, receipt       |
| `redpoll_verdict` | `runId?`     | The latest run, or one by ID, with verdict and evidence                   |

An agent config is two lines:

```json
{ "command": "pnpm", "args": ["redpoll", "mcp"] }
```

or, without pnpm:

```json
{ "command": "node", "args": ["apps/cli/redpoll.ts", "mcp"] }
```

Boundary: every tool call is an HTTP request to the loopback runtime at
`REDPOLL_PORT`, so all of its guards apply — watch scoping, the review token
requirement, the replay gate and the hosted-mode credential refusal. The MCP
layer never talks to a repository or a provider directly. Start the runtime
with `pnpm demo` first; tools fail cleanly when it is not answering. The agent
edits code; Redpoll supplies the evidence.

## Models and planner

Without configuration the planner orders checks deterministically. Set an
ordered provider list — at most three entries, first is primary — to let a model
rank them instead:

```dotenv
REDPOLL_MODELS=openai/gpt-6.2-sol,anthropic/claude-haiku-5-5
OPENAI_API_KEY=…
ANTHROPIC_API_KEY=…
```

Native providers are `openai`, `anthropic`, `google`, `openrouter`, `groq`,
`deepseek`, `mistral`, `cerebras` and `xai`, each with its conventional
`<PROVIDER>_API_KEY`. Any other prefix is treated as an OpenAI-compatible
endpoint and needs `REDPOLL_COMPATIBLE_BASE_URL` — HTTPS, or loopback HTTP —
plus an optional `REDPOLL_COMPATIBLE_API_KEY`:

```dotenv
REDPOLL_MODELS=ollama/qwen2.5:7b
REDPOLL_COMPATIBLE_BASE_URL=http://127.0.0.1:11434/v1
REDPOLL_COMPATIBLE_API_KEY=ollama
```

`REDPOLL_MODEL_URL`, `REDPOLL_MODEL` and `REDPOLL_MODEL_TOKEN` remain as a
legacy single-endpoint mode; do not combine them with `REDPOLL_MODELS`. The
runtime reports `mode` as `mastra`, `compatible` or `offline` on
`/api/runtime`.

The planner is an agent with four read-only tools derived from the same context
it already has — `inspect_changed_fields`, `inspect_consumer_checks`,
`inspect_check`, `inspect_field` — so its ordering is inspectable instead of
guessed. Unregistered field names never enter the prompt. Each attempt is
bounded to 8 s and the whole route to 18 s; the model must return exactly
`{"order":[...]}` as a permutation of the registered checks, and anything else
falls back to deterministic order. Identical input reuses the cached plan, an
invalid or failed attempt advances to the next configured provider, and every
run records source, model, attempted models, tool calls and summed token usage
in its trace.

**Test model route** in Settings, or `POST /api/planner/probe`, exercises the
configured route against a fixed sample without starting a replay (12 s
deadline; `409` if a probe is already running). It returns `configured`, `mode`,
`accepted`, `source`, `model` and token usage.

`REDPOLL_TOOLS=off` disables the planner tools. `REDPOLL_CHAT_MODELS` gives the
analyst a separate, cheaper route (falling back to `REDPOLL_MODELS`);
`REDPOLL_CHAT=off` disables the analyst entirely. See
[provider setup](docs/model-planner.md).

## Unattended runs

```dotenv
REDPOLL_SCHEDULE_CRON=*/30 * * * *
REDPOLL_SCHEDULE_SCENARIO=removed
```

A Mastra workflow replays that scenario on the cron while the runtime is up,
with no HTTP trigger. The expression may have 5, 6 or 7 fields; the scenario
must be one of `removed`, `handled`, `delayed`, `baseline`, `unavailable`.
Scheduled runs go through the same replay engine and the same issue gate, so a
scheduled break reuses the same receipt, and the active schedule is shown in the
planner card and in Settings. Schedule is disabled in hosted mode.

In local mode, `POST /api/github/webhook` accepts GitHub deliveries signed
with `REDPOLL_WEBHOOK_SECRET`. Published releases and default-branch pushes
trigger the configured fixture replay. Eligible pull request events use the
watched checkout and its declared profile. `GET /api/webhooks` shows the review
outcome and links to the run when one was recorded. Redelivering a failed PR
event queues another review attempt. GitHub writes already in the outbox retry
independently.

## CLI reference

Runtime commands talk to `127.0.0.1:${REDPOLL_PORT}` and need `pnpm demo`
running; `plan`, `check`, `watch` and `fixture` work without it. `--json` prints
machine-readable output. Any thrown error exits `2`.

| Command                        | What it does                                                                            | Exit codes                            |
| ------------------------------ | --------------------------------------------------------------------------------------- | ------------------------------------- |
| `scenarios`                    | List bundled scenarios and their shortcuts                                              | 0                                     |
| `fixture`                      | Serve the standalone provider on `127.0.0.1:4180`                                       | 0                                     |
| `run [scenario]`               | Start a replay and wait for its verdict                                                 | 0 pass, 1 verified break, 2 otherwise |
| `runs`                         | List recent runs                                                                        | 0                                     |
| `inspect [id]`                 | Show the latest run, or one by ID, with its trace                                       | 0                                     |
| `stop [id]`                    | Cancel the latest active run, or one by ID                                              | 0                                     |
| `publish <id> [--apply]`       | Preview the GitHub issue draft, or send it                                              | 0 delivered, 2 otherwise              |
| `repo [owner/name]`            | Print the watch set; with a name, add or update one entry (`--checkout`, `--consumers`) | 0                                     |
| `review <pull-url> [--dry]`    | Map a pull request; replay and comment unless it is dry                                 | 1 verified break, 0 otherwise         |
| `plan <profile>`               | Validate an integration profile offline                                                 | 0                                     |
| `check <profile>`              | Compare two provider versions with that profile                                         | 0 pass, 1 verified break, 2 otherwise |
| `watch <profile> [--every 30]` | Recheck when the tracked response field set changes                                     | 0 until stopped; 2 on error           |
| `mcp`                          | Serve the runtime to an agent over MCP stdio                                            | 0                                     |

Scenario shortcuts: `break` → `removed`, `pass` → `handled`, `slow` →
`delayed`. `--every` accepts an integer from 10 to 3600 seconds.

A profile for `plan`, `check` and `watch` adds provider targets to the declared
form; `examples/shipment.profile.json` points at the `fixture` provider, so it
runs offline:

```sh
pnpm redpoll fixture                       # terminal 1
pnpm redpoll plan examples/shipment.profile.json
pnpm redpoll check examples/shipment.profile.json
pnpm redpoll watch examples/shipment.profile.json --every 30
```

See [profile configuration](docs/profiles.md) and
[GitHub delivery](docs/github.md).

## Configuration

Configuration is read once at startup and validated there; restart after
editing `.env`. [.env.example](.env.example) carries the same list with
comments.

| Variable                       | Default    | Purpose                                                                         |
| ------------------------------ | ---------- | ------------------------------------------------------------------------------- |
| `REDPOLL_PORT`                 | `4173`     | Runtime and CLI port                                                            |
| `REDPOLL_DATA_DIR`             | `.redpoll` | SQLite location for runs, receipts and chat                                     |
| `REDPOLL_PUBLIC_ORIGIN`        | unset      | Exact HTTPS origin for hosted mode; unset means loopback-only                   |
| `REDPOLL_GITHUB_REPO`          | unset      | Issue destination as `owner/repo`                                               |
| `REDPOLL_GITHUB_TOKEN`         | unset      | Repository-scoped token for issue delivery                                      |
| `REDPOLL_GITHUB_MODE`          | `manual`   | `manual` publishes on request; `auto` publishes every verified run              |
| `REDPOLL_APP_ID`               | unset      | GitHub App id; the recommended way to authenticate writes                       |
| `REDPOLL_APP_PRIVATE_KEY_PATH` | unset      | Path to the App private key (`.pem`), typically `.redpoll/gh-app.pem`           |
| `REDPOLL_APP_INSTALLATION_ID`  | discovered | Optional App installation id; resolved from the repository when unset           |
| `REDPOLL_REVIEW_TOKEN`         | unset      | Fine-grained token alternative to the App; falls back to `REDPOLL_GITHUB_TOKEN` |
| `REDPOLL_REVIEW_SCENARIO`      | `removed`  | Provider scenario replayed for a review                                         |
| `REDPOLL_WATCH_REPO`           | unset      | First-boot seed for the watch set (`owner/repo`, comma separated)               |
| `REDPOLL_WATCH_PATH`           | unset      | First-boot seed checkout path for that repository                               |
| `REDPOLL_MODELS`               | unset      | Ordered provider/model list, at most three; unset means deterministic planning  |
| `REDPOLL_TOOLS`                | `on`       | `off` disables the planner's read-only tools                                    |
| `REDPOLL_CHAT_MODELS`          | unset      | Separate route for the analyst; falls back to `REDPOLL_MODELS`                  |
| `REDPOLL_CHAT`                 | `on`       | `off` disables the analyst and its endpoints                                    |
| `REDPOLL_ALLOW_CREDENTIALS`    | unset      | `1` lets hosted mode start with credentials present                             |
| `REDPOLL_SCHEDULE_CRON`        | unset      | 5-, 6- or 7-part cron for unattended replays                                    |
| `REDPOLL_SCHEDULE_SCENARIO`    | `removed`  | Scenario each scheduled fire replays                                            |
| `REDPOLL_COMPATIBLE_BASE_URL`  | unset      | Base URL for OpenAI-compatible providers (HTTPS or loopback HTTP)               |
| `REDPOLL_COMPATIBLE_API_KEY`   | `redpoll`  | Key sent to that endpoint                                                       |
| `REDPOLL_MODEL_URL`            | unset      | Legacy single-endpoint chat completions URL                                     |
| `REDPOLL_MODEL`                | unset      | Legacy model name; required with `REDPOLL_MODEL_URL`                            |
| `REDPOLL_MODEL_TOKEN`          | unset      | Legacy endpoint token                                                           |
| `OPENAI_API_KEY`               | unset      | Credential for `openai` in `REDPOLL_MODELS`                                     |
| `ANTHROPIC_API_KEY`            | unset      | Credential for `anthropic` in `REDPOLL_MODELS`                                  |
| `GOOGLE_API_KEY`               | unset      | Credential for `google` in `REDPOLL_MODELS`                                     |
| `OPENROUTER_API_KEY`           | unset      | Credential for `openrouter` in `REDPOLL_MODELS`                                 |
| `GROQ_API_KEY`                 | unset      | Credential for `groq` in `REDPOLL_MODELS`                                       |
| `DEEPSEEK_API_KEY`             | unset      | Credential for `deepseek` in `REDPOLL_MODELS`                                   |
| `MISTRAL_API_KEY`              | unset      | Credential for `mistral` in `REDPOLL_MODELS`                                    |
| `CEREBRAS_API_KEY`             | unset      | Credential for `cerebras` in `REDPOLL_MODELS`                                   |
| `XAI_API_KEY`                  | unset      | Credential for `xai` in `REDPOLL_MODELS`                                        |

## Safety and limits

Every control is enforced in code, not in a prompt. [SAFETY.md](SAFETY.md)
names the enforcement point and the test behind each one.

- **Data, not instructions.** Provider payloads, repository files and tool
  results reach the models as labelled evidence. The planner sees only
  registered check identifiers and the changed field names those checks read;
  unregistered field names never enter the prompt, so an injection in a field
  name has nothing to reach for.
- **Allowlisted fetches.** Provider reads are `GET` only, reject redirects,
  require a JSON object, and stop at 6 s and 1 MiB. Only the configured base
  URL and the tracked operation are read.
- **Watch scoping.** A review refuses a pull request from a repository that is
  not under watch. Analyst repository tools resolve only inside watched
  checkouts, with the read, traversal and secret exclusions above.
- **Secret exclusion.** `.env*`, private keys, `id_rsa`, `id_ed25519`,
  `credentials*` and the skipped directories are never returned, even inside a
  watched checkout.
- **Budgets.** Four concurrent runs; 10 analyst questions per run and 30 per
  session; 14 tool calls per question; a 48-run history window; hosted mode adds
  12 runs per hour per session, 30 runs per minute across the instance and
  24-hour expiry of demo records.
- **HTTP surface.** Requests must match the runtime origin, carry a JSON
  content type and fit in 1 KiB; the server times out a request after 10 s.
- **Hosted mode.** An exact HTTPS origin, per-browser session cookies scoping
  every run, export, stream and receipt, and a refusal to start when model,
  GitHub or review credentials are present unless `REDPOLL_ALLOW_CREDENTIALS=1`
  says otherwise.
- **Kill switch.** `POST /api/runs/<id>/stop` aborts the run's controller and
  every in-flight provider read before the issue transaction. Once automatic
  delivery has begun, Stop returns a conflict and the delivery reconciles
  against the remote marker instead of pretending nothing happened.
- **Browser surface.** Destructive operations are not exposed to the console;
  delivery is limited to the server-configured repository and requires an
  explicit publish unless `auto` mode was chosen.

The deploy guide covers the proxy, volume and hosted boundary in detail:
[deploy](docs/deploy.md).

## Verification

```sh
pnpm install --frozen-lockfile
pnpm exec playwright install chromium
pnpm verify
```

`pnpm verify` runs, in order:

| Step            | Command          | Coverage                                                                                                                      |
| --------------- | ---------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Lint and format | `pnpm check`     | Biome over the whole tree                                                                                                     |
| Types           | `pnpm typecheck` | `tsc --noEmit`, strict                                                                                                        |
| Node tests      | `pnpm test`      | `tests/*.test.mjs` against the real replay engine, SQLite, planner, review and hosted mode                                    |
| Browser         | `pnpm test:e2e`  | Playwright on Chromium at desktop 1280×850 and a Pixel 7 viewport, against intercepted HTTP/SSE and the live loopback runtime |

`pnpm trap-pack` regenerates the hostile-input report from 14 internal cases
(model output, provider specs, provider payloads) into
`traces/trap-pack.json`. CI runs the same sequence in
`.github/workflows/verify.yml`. Recorded local timings in [phases.md](phases.md)
— Node 25.2.1 on the development machine — are 342 ms to start the process,
211 ms for the first scenario, and 79 ms median / 112 ms p95 for 20 warmed
breaking replays; they exclude browser load, GitHub, model latency and larger
specs.

Recorded replay evidence lives in [traces](traces/README.md). The official
Agentware Trap Pack, developer-workflow track, was executed twice —
deterministically and live — and recorded in
[tests/trap-pack/RESULTS.md](tests/trap-pack/RESULTS.md), including the one case
that missed. Live model runs are recorded (planner `anthropic/claude-haiku-5.5`
through OpenRouter, analyst `deepseek/deepseek-v4.1-flash-1017`). A live GitHub
write is not claimed: pull request review and issue delivery are exercised
against a mock API until a GitHub App or `REDPOLL_REVIEW_TOKEN` is configured.

## Hands-free behaviour

What runs without a human, what recovers from a crash, and where it is still not
hands-free is measured in [docs/autonomy.md](docs/autonomy.md) by
`scripts/audit-autonomy.mjs`.

## Demo video

[`demo/redpoll-demo-voice.mp4`](demo/redpoll-demo-voice.mp4) — 2:32, 1080p, narrated. Cover: [`docs/thumbnail.png`](docs/thumbnail.png).
It opens on the monogram, then records the console live: a breaking replay, the evidence fold, the streaming analyst, the GitHub App comment/check run/issue on the sample repository, insights and settings.

The repository tracks only the finished cut and `demo/intro.html`. Working files — `intro.mp4`, `master.mp4`, `raw.webm`, `voice2/`, `cues.json`, `script.json`, `narration.md`, `proof/` — live outside the checkout in `~/redpoll-demo-artifacts` (override with `REDPOLL_DEMO_DIR`). Regenerate with:

```sh
node scripts/record-intro.mjs && node scripts/record-demo.mjs
node scripts/narrate.mjs && node scripts/mux-voice.mjs
```

## Architecture

```mermaid
flowchart LR
    UI["Console (five tabs)"] -->|HTTP + SSE| API["Runtime server"]
    API --> ENGINE["Replay engine"]
    ENGINE -->|previous / current| PROVIDER["Provider sandbox"]
    ENGINE -->|declared checks| PROFILE["redpoll.profile.json"]
    ENGINE --> GATE{"Verified regression?"}
    GATE -->|yes| RECEIPT["Issue receipt"]
    GATE -->|no| TRACE["Run evidence"]
    RECEIPT --> GH["GitHub issue"]
    GRAPH["Code graph"] --> REVIEW["Pull request review"]
    RECEIPT --> REVIEW
```

| Path                            | Responsibility                                                                      |
| ------------------------------- | ----------------------------------------------------------------------------------- |
| `apps/web/index.html`           | Console markup, tab shells, panel mount points                                      |
| `apps/web/runtime.tsx`          | Tabs, API calls, live run stream, history, stop, planner card, settings             |
| `apps/web/analytics.tsx`        | Overview: metric cards, duration chart, watched repositories, latest verdict        |
| `apps/web/insights.tsx`         | Insights: outcome ring, distribution, stage cost, resilience, coverage, planner mix |
| `apps/web/chat.tsx`             | Ask: streaming conversation and tool chips                                          |
| `apps/web/charts.tsx`           | Chart primitives: area, sparkline, histogram, bar rows, ring                        |
| `apps/web/console.css`          | Design system: square panels, hairline rules, hatching, breakpoints                 |
| `apps/cli/redpoll.ts`           | Every CLI command and its exit codes                                                |
| `apps/runtime/server.ts`        | HTTP routes, origin and body guards, runtime config, planner probe                  |
| `apps/runtime/replay.ts`        | Field comparison, check replay, verdict gate, receipts, chat log                    |
| `apps/runtime/watch.ts`         | Watch set, checkouts, declared profiles, Graphify indexing                          |
| `apps/runtime/workflow.ts`      | Mastra scheduled trigger                                                            |
| `apps/runtime/demo-session.ts`  | Hosted sessions, budgets and expiry                                                 |
| `apps/runtime/config.ts`        | Credential conflict and review configuration                                        |
| `apps/mcp/server.ts`            | MCP stdio server and its four tools                                                 |
| `packages/contracts/http.ts`    | Bounded JSON client and OpenAPI field delta                                         |
| `packages/contracts/profile.ts` | Declared-profile parsing, previous/current comparison, verdict                      |
| `packages/planner/plan.ts`      | Planner orchestration: deterministic order, failover, cache, usage                  |
| `packages/planner/mastra.ts`    | Provider routes, native and compatible models, ranker                               |
| `packages/planner/chat.ts`      | Run analyst, its fifteen tools and the evidence digest                              |
| `packages/planner/tools.ts`     | The planner's four read-only tools                                                  |
| `packages/planner/repo.ts`      | Bounded read-only repository reader                                                 |
| `packages/github/delivery.ts`   | Issue delivery and marker reconciliation                                            |
| `packages/github/review.ts`     | Pull request review, comment upsert, check runs                                     |
| `packages/review/graph.ts`      | Graphify graph loading and traversal                                                |
| `fixtures/provider.ts`          | Versioned OpenAPI specs and payloads                                                |
| `fixtures/scenarios.ts`         | Bundled provider scenarios                                                          |
| `fixtures/shipment-probes.ts`   | Pinned consumer assertions                                                          |
| `tests/`                        | Node tests and `tests/browser` Playwright specs                                     |

## Roadmap and credits

**Now** — verified old/new replay with deduplicated receipts; Mastra planner
with ordered provider failover; hosted fixture with session budgets; the charted
console; the run and project analyst; watched repositories and pull request
review through the Graphify code graph; unattended cron; the MCP server.

**Next** — scheduled profile watches, run comparison across revisions, a
provider evaluation matrix, and a retention and trend window.

**Later** — GitHub App installations, multi-operation coverage, durable
execution, native spec ingestion.

Explicitly out of scope: accepting arbitrary repositories, URLs or shell
commands from a public endpoint; letting a model decide the verdict, issue body
or destination; a Rust rewrite. [docs/roadmap.md](docs/roadmap.md) states the
acceptance criteria for every item.

Redpoll bundles [BDO Grotesk](https://github.com/LCTipografi/BDO-Grotesk) and
[Commit Mono](https://github.com/eigilnikolajsen/commit-mono) (the
[font licenses](apps/web/fonts/) sit beside the files). Charts follow the
MIT-licensed [Bklit UI](https://github.com/bklit/bklit-ui) ring and grid
components ([license](apps/web/vendor/bklit/LICENSE)), with
[Framer Motion](https://motion.dev/docs/react) for animation and reduced-motion
paths. Code graphs come from
[Graphify](https://github.com/Graphify-Labs/graphify); model access and the
scheduled workflow use [Mastra](https://mastra.ai). The judge runbook is
[JUDGE.md](JUDGE.md); the phase log is [phases.md](phases.md).
