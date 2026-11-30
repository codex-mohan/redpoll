# Model planner

Redpoll uses a Mastra Agent to rank registered consumer checks after a relevant contract change. The runtime then runs every check against both versions and uses the observed results to adjudicate regressions and prepare issue evidence. The model never decides the verdict, the issue text or the destination.

## Configure providers

Copy the relevant lines into the local `.env` file and run `pnpm demo`. The order of `REDPOLL_MODELS` sets the primary model and up to two fallbacks.

```dotenv
REDPOLL_MODELS=openai/gpt-6.2-sol,anthropic/claude-haiku-5-5
OPENAI_API_KEY=your-key
ANTHROPIC_API_KEY=your-key
```

Model identifiers are resolved by Mastra's registry, so they must exist in the current catalogue. Verified against this build (November 2026):

| Router prefix | Required credential  | Recommended model ID           | Output cost |
| ------------- | -------------------- | ------------------------------ | ----------- |
| `openai`      | `OPENAI_API_KEY`     | `openai/gpt-6.2-sol`           | $10 / M     |
| `anthropic`   | `ANTHROPIC_API_KEY`  | `anthropic/claude-haiku-5-5`   | $0.50 / M   |
| `google`      | `GOOGLE_API_KEY`     | `google/gemini-flash-latest`   | $3.75 / M   |
| `openrouter`  | `OPENROUTER_API_KEY` | any catalogue id               | varies      |
| `groq`        | `GROQ_API_KEY`       | `groq/llama-3.3-70b-versatile` | $0.79 / M   |
| `deepseek`    | `DEEPSEEK_API_KEY`   | `deepseek/deepseek-v4-flash`   | $0.60 / M   |
| `mistral`     | `MISTRAL_API_KEY`    | `mistral/mistral-large-4`      | $2.10 / M   |
| `cerebras`    | `CEREBRAS_API_KEY`   | `cerebras/qwen-3.8-27b`        | $1.49 / M   |
| `xai`         | `XAI_API_KEY`        | `xai/grok-4.7`                 | $6 / M      |

The planner makes a short ranking call, up to 120 output tokens, so a fast cheap model is the right choice. Check the live catalogue at [mastra.ai/models](https://mastra.ai/models) before a demo; provider catalogues move.

### One key for every provider (OpenRouter)

OpenRouter keeps vendor and model in the id, so the entry has three segments. Verified pairs:

```dotenv
REDPOLL_MODELS=openrouter/anthropic/claude-haiku-5.5,openrouter/openai/gpt-6.2-sol
OPENROUTER_API_KEY=your-key
```

`openrouter/deepseek/deepseek-v4-flash` costs $0.18/M output if you want a cheaper fallback.

### OpenAI-compatible and local providers

Any prefix that is not in the table above is treated as an OpenAI-compatible endpoint. It requires a base URL and accepts an optional key, which makes local and self-hosted models usable without a vendor SDK.

```dotenv
# Ollama
REDPOLL_MODELS=ollama/qwen2.5:7b
REDPOLL_COMPATIBLE_BASE_URL=http://127.0.0.1:11434/v1
REDPOLL_COMPATIBLE_API_KEY=ollama
```

```dotenv
# vLLM, LM Studio, Azure OpenAI or a gateway
REDPOLL_MODELS=gateway/qwen2.5-72b-instruct
REDPOLL_COMPATIBLE_BASE_URL=https://gateway.example/v1
REDPOLL_COMPATIBLE_API_KEY=your-key
```

The base URL must be HTTPS, or HTTP on a loopback host. It cannot carry credentials, a query string or a fragment. The runtime rejects a missing configuration at startup instead of failing during a run.

With no configuration the local fixture and the profile CLI use deterministic ranking. The legacy single-endpoint `REDPOLL_MODEL`, `REDPOLL_MODEL_URL` and optional `REDPOLL_MODEL_TOKEN` variables still work; set one format per runtime. Hosted fixture mode always uses deterministic ranking and refuses credentials.

## Run analyst

The console can answer questions about a single stored run. It is a separate,
optional surface from the planner:

- `REDPOLL_CHAT_MODELS` may name a different, cheaper route than `REDPOLL_MODELS`, because chat tolerates latency while the planner has a deadline. Example: planner `openrouter/anthropic/claude-haiku-5.5`, analyst `openrouter/deepseek/deepseek-v4.1-flash-1017`.
- `REDPOLL_CHAT=off` disables the endpoint entirely.
- The model gets a ~2 KB digest plus eight read-only tools scoped to that run: `run_summary`, `field_changes`, `list_checks`, `check_detail`, `payload_field`, `plan_detail`, `search_events`, `issue_draft`. No tool reaches the network, the filesystem, another run, or a repository.
- The tools it called are returned with the answer and shown as "Based on" chips, so a reader can check the claim instead of trusting it.
- Without a model the endpoint still answers, from recorded facts only, labelled `recorded summary`.
- Limits: 10 questions per run, 30 per session, 300-character questions, 25 s deadline. Threads live in `sessionStorage`; nothing is persisted server-side.

## Prove the wiring

`POST /api/planner/probe` runs the configured route against a fixed change set and returns the outcome without starting a replay. The dashboard exposes the same call as **Test model route**.

```sh
curl -s -X POST -H 'Content-Type: application/json' -d '{}' \
  http://127.0.0.1:4173/api/planner/probe
```

```json
{
  "configured": true,
  "mode": "mastra",
  "accepted": "compatible → legacy",
  "source": "model",
  "model": "ollama/qwen2.5:7b",
  "durationMs": 267,
  "usage": { "input": 96, "output": 11 },
  "attemptedModels": ["ollama/qwen2.5:7b"]
}
```

`source` is `model` on success, `fallback` when every provider failed, and `deterministic` when no provider is configured or the change does not intersect a check.

## What the agent can do

The planner is a Mastra Agent with four read-only tools, all derived from the registered checks and the changed field names those checks read:

| Tool                      | Answers                                                                            |
| ------------------------- | ---------------------------------------------------------------------------------- |
| `inspect_changed_fields`  | Which response fields the release removed and added                                |
| `inspect_consumer_checks` | Every registered check with the changed fields it reads                            |
| `inspect_check`           | One check by identifier, or `found: false`                                         |
| `inspect_field`           | Whether a name was removed or added, and which checks read it, or `tracked: false` |

The agent may take up to four steps. It cannot fetch, write, reach the filesystem or name a repository: the tools close over the same bounded context that is already in the prompt. Set `REDPOLL_TOOLS=off` for providers that reject tool definitions; the agent then answers in one step.

Each run records the tool calls in its trace (`Planner tools: inspect_consumer_checks.`) and sums token usage across steps.

## What you can inspect

- The dashboard shows the provider order, the selected run's planner outcome, the accepted order and token usage.
- Each attempt is bounded to 120 output tokens and a 4-second deadline. The combined deadline is 9 seconds. Failed requests and invalid plans advance to the next provider. Cancelling a replay aborts planning.
- The model gets registered probe identifiers and matching changed field names only. Unregistered fields never reach the prompt. The runtime validates that the result ranks every registered check exactly once.
- Evidence exports include the successful model, attempted models, available token totals, duration, fallback reason and cache status. An equivalent successful planning input reuses the cached order.

See [Mastra Agents](https://mastra.ai/docs/agents/overview) and the [model catalog](https://mastra.ai/models).
