# Redpoll agent

Redpoll is entered in Agentware's **Developer Workflow** track. It accepts a release event, computes a schema change, plans the order of registered read-only probes, runs them against both provider versions, and records an issue receipt when the same consumer revision passes before and fails after a verified field removal.

The default local run uses deterministic ordering. An optional model sees registered probe IDs and relevant field intersections, then returns an ordered list. Both probes remain mandatory. The verdict, issue text, repository and send policy are determined by the runtime.

The bundled agent tools are HTTP spec and response reads, registered TypeScript checks, and SQLite evidence writes. An optional GitHub delivery tool uses the server-configured test repository. The recorded fixture traces use the credential-free planner.

## Models and tools

The runtime default is deterministic ranking with no model call. When `REDPOLL_MODELS` is set, a Mastra Agent receives four read-only tools — `inspect_changed_fields`, `inspect_consumer_checks`, `inspect_check` and `inspect_field` — each answering only from registered check identifiers and the changed field names those checks read. The agent may take up to four steps before it must return the ordering, and the run trace records every tool call and the summed token usage.

Models are resolved by Mastra's registry. The configuration this build was verified against:

| Role     | Model                                                 | Notes                                                |
| -------- | ----------------------------------------------------- | ---------------------------------------------------- |
| Primary  | `openai/gpt-6.2-sol`                                  | Fast, $10/M output                                   |
| Fallback | `anthropic/claude-haiku-5-5`                          | Cheapest sensible planner at $0.50/M output          |
| Local    | `ollama/qwen2.5:7b` via `REDPOLL_COMPATIBLE_BASE_URL` | No key, no cost, used for the verified tool-loop run |

An unattended run can also be triggered by a Mastra workflow schedule: set `REDPOLL_SCHEDULE_CRON` and `REDPOLL_SCHEDULE_SCENARIO` and the workflow replays that scenario on the cron while the runtime is up. The schedule is disabled in public mode.

Start with the credential-free [judge quickstart](JUDGE.md). The [model planner](docs/model-planner.md) and [GitHub delivery](docs/github.md) guides describe the optional integrations. A run's evidence download preserves the plan, outcomes, source references, trace and issue receipts.

## Provider-backed planning

The fixture release workflow invokes a Mastra Agent when `REDPOLL_MODELS` is configured and a schema change intersects registered checks. The operator sets a primary and up to two fallback models. Nine providers resolve natively through Mastra, and any other prefix is treated as an OpenAI-compatible endpoint through `REDPOLL_COMPATIBLE_BASE_URL`, which covers Ollama, vLLM and gateways. The adapter receives probe and field identifiers only, and the runtime requires a complete ordering of the existing checks.

`POST /api/planner/probe`, exposed as **Test model route**, exercises the configured route with a fixed change set and reports the source, model, attempts, tokens and timing without starting a replay. See [model setup](docs/model-planner.md) and the [roadmap](docs/roadmap.md).

## Build tooling

Redpoll was built during the Agentware build window using **Oh My Pi** as the coding harness, alongside **DeepSeek V4.1 Flash (1017)** and **ChatGPT Codex**.
