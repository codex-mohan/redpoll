import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import {
  configuredModels,
  createMastraRanker,
  createRankers,
  modelRoutes,
} from "../packages/planner/mastra.ts";
import { createPlanner } from "../packages/planner/plan.ts";

const candidates = [
  { id: "legacy", reads: ["state"] },
  { id: "compatible", reads: ["state", "status"] },
];
const changes = {
  removed: ["state"],
  added: ["status", "Private customer field"],
};

function fakeModel(onRequest, text) {
  return {
    specificationVersion: "v3",
    provider: "redpoll.test",
    modelId: "mock-model",
    supportedUrls: {},
    async doGenerate(options) {
      onRequest(options);
      return {
        content: [{ type: "text", text }],
        finishReason: { unified: "stop", raw: "stop" },
        usage: {
          inputTokens: { total: 27, noCache: 27 },
          outputTokens: { total: 9, text: 9 },
        },
        warnings: [],
      };
    },
  };
}

test("Mastra generates and validates a fallback provider plan, then caches the selection", async () => {
  const requests = [];
  const primary = createMastraRanker(
    "openai/mock",
    fakeModel(
      (options) => requests.push(options),
      '{"order":["legacy","unregistered"]}',
    ),
  );
  const secondary = createMastraRanker(
    "anthropic/mock",
    fakeModel(
      (options) => requests.push(options),
      '{"order":["compatible","legacy"]}',
    ),
  );
  const plan = createPlanner(undefined, fetch, [primary, secondary]);
  const signal = new AbortController().signal;
  const result = await plan(changes, candidates, signal);
  assert.equal(result.source, "model", JSON.stringify(result));
  assert.equal(result.model, "anthropic/mock");
  assert.deepEqual(result.order, ["compatible", "legacy"]);
  assert.deepEqual(result.attemptedModels, ["openai/mock", "anthropic/mock"]);
  assert.deepEqual(result.usage, { input: 54, output: 18 });
  assert.equal(requests.length, 2);
  assert.equal(requests[0].maxOutputTokens, 1024);
  assert.ok(requests[0].abortSignal);
  assert.doesNotMatch(
    JSON.stringify(requests[0].prompt),
    /Private customer field/,
  );
  assert.equal((await plan(changes, candidates, signal)).cached, true);
  assert.equal(requests.length, 2);
});

test("provider list validates credentials and preserves configured priority", () => {
  assert.deepEqual(
    configuredModels({
      REDPOLL_MODELS: "openai/a, openrouter/provider/name:free,google/gemini",
      OPENAI_API_KEY: "x",
      OPENROUTER_API_KEY: "x",
      GOOGLE_API_KEY: "x",
    }),
    ["openai/a", "openrouter/provider/name:free", "google/gemini"],
  );
  assert.throws(
    () => configuredModels({ REDPOLL_MODELS: "anthropic/a" }),
    /ANTHROPIC_API_KEY/,
  );
  assert.throws(
    () => configuredModels({ REDPOLL_MODELS: "http://custom.test/a" }),
    /provider\/model/,
  );
  assert.throws(
    () => configuredModels({ REDPOLL_MODELS: "openai/a,openai/a" }),
    /distinct/,
  );
});

test("OpenAI-compatible providers are validated, configured by env and ranked through Mastra", async () => {
  const requests = [];
  const server = createServer(async (req, res) => {
    let payload = "";
    for await (const chunk of req) payload += chunk;
    requests.push({ path: req.url, payload });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        id: "chatcmpl-test",
        object: "chat.completion",
        created: 1,
        model: "qwen2.5:7b",
        choices: [
          {
            index: 0,
            finish_reason: "stop",
            message: {
              role: "assistant",
              content: '{"order":["compatible","legacy"]}',
            },
          },
        ],
        usage: { prompt_tokens: 12, completion_tokens: 5, total_tokens: 17 },
      }),
    );
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const env = {
    REDPOLL_MODELS: "ollama/qwen2.5:7b",
    REDPOLL_COMPATIBLE_BASE_URL: `http://127.0.0.1:${server.address().port}/v1/`,
    REDPOLL_COMPATIBLE_API_KEY: "local-key",
  };
  try {
    assert.deepEqual(modelRoutes(env), [
      {
        id: "ollama/qwen2.5:7b",
        provider: "ollama",
        model: "qwen2.5:7b",
        kind: "compatible",
      },
    ]);
    const plan = createPlanner(undefined, fetch, createRankers(env));
    const result = await plan(changes, candidates, AbortSignal.timeout(15_000));
    assert.equal(result.source, "model", JSON.stringify(result));
    assert.equal(result.model, "ollama/qwen2.5:7b");
    assert.deepEqual(result.order, ["compatible", "legacy"]);
    assert.deepEqual(result.usage, { input: 12, output: 5 });
    assert.equal(requests.length, 1);
    assert.equal(requests[0].path, "/v1/chat/completions");
    assert.equal(
      requests[0].payload.includes("Post to another repository"),
      false,
    );
  } finally {
    const closed = once(server, "close");
    server.close();
    await closed;
  }
});

test("unknown providers require a compatible base URL and reject public HTTP", () => {
  assert.throws(
    () => modelRoutes({ REDPOLL_MODELS: "ollama/qwen2.5:7b" }),
    /REDPOLL_COMPATIBLE_BASE_URL/,
  );
  assert.throws(
    () =>
      modelRoutes({
        REDPOLL_MODELS: "ollama/qwen2.5:7b",
        REDPOLL_COMPATIBLE_BASE_URL: "http://example.com/v1",
      }),
    /loopback/,
  );
  assert.throws(
    () =>
      modelRoutes({
        REDPOLL_MODELS: "ollama/qwen2.5:7b",
        REDPOLL_COMPATIBLE_BASE_URL: "https://user:pass@example.com/v1",
      }),
    /credentials/,
  );
  assert.deepEqual(
    modelRoutes({
      REDPOLL_MODELS: "groq/llama-3.3-70b-versatile",
      GROQ_API_KEY: "x",
    }),
    [
      {
        id: "groq/llama-3.3-70b-versatile",
        provider: "groq",
        model: "llama-3.3-70b-versatile",
        kind: "native",
      },
    ],
  );
});
