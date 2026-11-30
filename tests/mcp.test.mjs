import assert from "node:assert/strict";
import { test } from "node:test";
import { handle } from "../apps/mcp/server.ts";

function fakeFetch(responses = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, method: init.method ?? "GET", body: init.body });
    const path = new URL(url).pathname;
    const handler = responses[path];
    if (!handler) return new Response("{}", { status: 404 });
    const result = handler(init);
    return new Response(JSON.stringify(result.body), {
      status: result.status ?? 200,
    });
  };
  return { fetchImpl, calls };
}

test("initialize and tools/list describe the four tools", async () => {
  const init = await handle({ jsonrpc: "2.0", id: 1, method: "initialize" });
  assert.equal(init.result.serverInfo.name, "redpoll");
  assert.equal(init.result.protocolVersion, "2024-11-05");

  const listed = await handle({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  assert.deepEqual(
    listed.result.tools.map(({ name }) => name),
    ["redpoll_watch", "redpoll_review", "redpoll_run", "redpoll_verdict"],
  );
  for (const tool of listed.result.tools) {
    assert.equal(tool.inputSchema.type, "object");
    assert.ok(tool.description.length > 20);
  }
});

test("tools/call reaches the runtime over loopback and returns text content", async () => {
  const { fetchImpl, calls } = fakeFetch({
    "/api/watch": () => ({
      body: { repos: [{ repo: "acme/checkout" }], graphify: true },
    }),
    "/api/review": (init) => ({
      body: {
        state: "skipped",
        reason: "no consumer",
        echoed: JSON.parse(init.body),
      },
    }),
  });

  const watch = await handle(
    {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "redpoll_watch", arguments: {} },
    },
    fetchImpl,
  );
  assert.match(watch.result.content[0].text, /acme\/checkout/);
  assert.equal(calls[0].url, "http://127.0.0.1:4173/api/watch");

  const review = await handle(
    {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: {
        name: "redpoll_review",
        arguments: {
          url: "https://github.com/acme/checkout/pull/7",
          dry: true,
        },
      },
    },
    fetchImpl,
  );
  assert.equal(calls[1].method, "POST");
  assert.deepEqual(JSON.parse(calls[1].body), {
    url: "https://github.com/acme/checkout/pull/7",
    dry: true,
  });
  assert.match(review.result.content[0].text, /skipped/);
});

test("unknown tools, unknown methods and runtime failures are reported", async () => {
  const unknown = await handle({
    jsonrpc: "2.0",
    id: 5,
    method: "tools/call",
    params: { name: "redpoll_shell", arguments: {} },
  });
  assert.equal(unknown.error.code, -32602);

  const method = await handle({
    jsonrpc: "2.0",
    id: 6,
    method: "sampling/create",
  });
  assert.equal(method.error.code, -32601);

  const { fetchImpl } = fakeFetch({
    "/api/watch": () => ({ status: 503, body: { error: "Chat is disabled." } }),
  });
  const failed = await handle(
    {
      jsonrpc: "2.0",
      id: 7,
      method: "tools/call",
      params: { name: "redpoll_watch", arguments: {} },
    },
    fetchImpl,
  );
  assert.equal(failed.result.isError, true);
  assert.match(failed.result.content[0].text, /Chat is disabled/);
});

test("notifications are acknowledged without a reply", async () => {
  assert.equal(
    await handle({ jsonrpc: "2.0", method: "notifications/initialized" }),
    undefined,
  );
});
