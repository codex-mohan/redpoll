<h1 align="center">Redpoll</h1>

<p align="center">
  <strong>Find the consumer that broke when your provider shipped.</strong>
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
  <a href="JUDGE.md"
    ><img
      alt="Agentware Developer Workflow"
      src="https://img.shields.io/badge/Agentware-Developer_Workflow-353638?style=flat-square"
    ></a
  >
</p>
<p align="center">
  <a href="#quickstart">Quickstart</a> ·
  <a href="#terminal">CLI</a> ·
  <a href="JUDGE.md">Judge guide</a> ·
  <a href="ARCHITECTURE.md">Architecture</a> ·
  <a href="SAFETY.md">Safety</a>
</p>

An upstream API can change without a commit in your repository. Redpoll replays the same consumer assertions against both provider versions, shows exactly what changed, and writes one issue draft when it verifies a regression. The report includes the source line, old and new responses, and a second consumer that still works. The fixture runs on synthetic shipment data and works offline after dependencies are installed. Add provider credentials to enable Mastra model ranking.

## Quickstart

Use Node.js 24 or newer and pnpm 10.

```sh
pnpm install --frozen-lockfile
pnpm demo
```

Open [127.0.0.1:4173](http://127.0.0.1:4173). Select **Breaking change**, then click **Run replay**. The legacy reader passes against the old response and fails against the new one. The compatibility reader passes both times. Open the issue receipt, compare the raw responses, or download the run as JSON.

Try **Additive change** for a passing control and **Slow response** to test Stop. Run **Breaking change** again to see the same issue ID reused. History and local issue receipts survive restarts in `.redpoll/redpoll.sqlite`.

| Entry point    | Workflow                                                                                                             |
| -------------- | -------------------------------------------------------------------------------------------------------------------- |
| Dashboard      | Run a scenario, compare consumer outcomes, inspect source and payloads, cancel, filter history, and export evidence. |
| Terminal       | Run and inspect fixture replays, produce JSON, and check or watch your own provider profile.                         |
| GitHub         | Preview a verified issue draft, then publish manually or enable automatic delivery to a dedicated repository.        |
| Hosted fixture | Run the dashboard on one origin with per-browser run history and a read-only local issue receipt.                    |

## Dashboard and AI planner

The console is split into four views instead of one long page. **Overview** carries the live run: metric cards, the stage timeline and the duration chart. **Runs** is the evidence browser: history on the left, the consumer matrix, payload diff, issue receipt and run trace on the right. **Insights** aggregates: outcome ring, duration distribution, average stage cost, consumer pass rate before and after, scenario coverage and planner mix. **Settings** shows the effective runtime (mode, models, tools, schedule, delivery, retention, data path), the provider route with a live probe, browser preferences and safe actions.

Four metric cards summarise replays, verified breaks, median latency and model usage, each with an animated sparkline. The duration chart plots every finished replay and opens its evidence on click, hover or keyboard focus, with a median reference line. Views are real tabs: `aria-selected`, arrow-key navigation, hash URLs and per-tab state.

Set an ordered provider list in `.env` to enable Mastra. Redpoll supports OpenAI, Anthropic, Google, OpenRouter, Groq, DeepSeek, Mistral, Cerebras and xAI natively, and any OpenAI-compatible endpoint, including Ollama and vLLM, through `REDPOLL_COMPATIBLE_BASE_URL`. Verified planner models are `openai/gpt-6.2-sol` and `anthropic/claude-haiku-5-5`; a local `ollama/qwen2.5:7b` was used for the recorded tool-loop run.

The planner is an agent with four read-only tools over the registered checks and the changed field names, so its ordering is inspectable instead of guessed. Each run records the tool calls and summed token usage. **Test model route** exercises the configured route without starting a replay. See [provider setup](docs/model-planner.md).

Runs can also start unattended. Set `REDPOLL_SCHEDULE_CRON` and `REDPOLL_SCHEDULE_SCENARIO` and a Mastra workflow replays that scenario on the cron while the runtime is up; the console shows the active schedule in the planner card. See [submission check](SUBMISSION.md).

## Terminal

With `pnpm demo` running in another terminal:

```sh
pnpm redpoll scenarios
pnpm redpoll run break
pnpm redpoll run pass
pnpm redpoll inspect
pnpm redpoll stop
pnpm --silent redpoll runs --json
```

`inspect` defaults to the latest run. `stop` targets the latest active run. Both also accept a run ID. For `run` and `check`, exit status **0** means pass, **1** means a verified regression, and **2** means inconclusive, stopped or error. Use `pnpm --silent redpoll <command> --json` for machine-readable output.

For a real controlled API, describe the previous and current specs, their read-only probe URLs, and expected fields in a profile. To try the sample, start `pnpm redpoll fixture` in one terminal and run these commands in another:

```sh
pnpm redpoll plan examples/shipment.profile.json
pnpm redpoll check examples/shipment.profile.json
pnpm redpoll watch examples/shipment.profile.json --every 30
```

`watch` checks immediately, then reruns when the tracked response field set changes. Use Ctrl+C to stop. See [profile configuration](docs/profiles.md), [GitHub delivery](docs/github.md), and the optional [model planner](docs/model-planner.md).

## Demo video

[`demo/redpoll-demo-voice.mp4`](demo/redpoll-demo-voice.mp4) — 2:29, 1080p, narrated. Opens on a 31-second title sequence (`demo/intro.html`, animated CSS), then cuts to the console. Every frame is a real capture of this console against the running runtime: the run is planned by Mastra, the tool call is in the trace, the verdict comes from the replay.

Reproduce it: `node scripts/record-intro.mjs && node scripts/record-demo.mjs && node scripts/narrate.mjs && node scripts/mux-voice.mjs`. The recorder drives the real UI, waits for each run to settle, writes `demo/cues.json`, and the mux places the narration on those cues. Script and cue table: [demo/narration.md](demo/narration.md).

## Deploy and verify

Two supported run paths. A judge can use either; both serve the same console.

```sh
# Path 1 — Node on loopback, live model and GitHub available
pnpm install --frozen-lockfile && pnpm demo

# Path 2 — container, hosted fixture mode, nothing to install but Docker
docker compose up --build
```

Both answer on [127.0.0.1:4173](http://127.0.0.1:4173) and expose `/healthz`. The [deploy guide](docs/deploy.md) covers the hosted HTTPS variant, the exact environment variables, the security boundary between the two modes, and troubleshooting.

`docker compose up --build` starts the fixture console on loopback with a persistent volume. For an HTTPS deployment, see [hosting](docs/deploy.md). Optional local settings are documented in [.env.example](.env.example).

```sh
pnpm install --frozen-lockfile
pnpm exec playwright install chromium
pnpm verify
```

`verify` runs Biome, TypeScript, HTTP and integration checks, and Chromium on desktop and mobile viewports. [Recorded runs](traces/README.md) and the [judge guide](JUDGE.md) are included. The [phase log](phases.md) records local timings and remaining submission checks.

## Roadmap

Now: verified replay with deduplicated receipts, Mastra planner with ordered provider failover, hosted fixture budgets, and the charted console.

Next: scheduled profile watches, side-by-side run comparison, and a provider evaluation matrix covering selection accuracy, latency, token usage and fallback rate.

Later: GitHub App installations, multi-operation coverage, durable execution and native spec ingestion. The [roadmap](docs/roadmap.md) states acceptance criteria for every item, plus what is explicitly out of scope.

## Design credits

Redpoll bundles [BDO Grotesk](https://github.com/LCTipografi/BDO-Grotesk) and [Commit Mono](https://github.com/eigilnikolajsen/commit-mono). Charts follow the MIT-licensed [Bklit UI](https://github.com/bklit/bklit-ui) ring and grid components, with [Framer Motion](https://motion.dev/docs/react) for motion. See the [font licenses](apps/web/fonts/) and [chart license](apps/web/vendor/bklit/LICENSE).
