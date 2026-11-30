import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { createProvider } from "../fixtures/provider.ts";
import { createProviderResolver } from "../fixtures/resolver.ts";
import {
  createSnapshotCache,
  parseSnapshotSources,
} from "../packages/contracts/snapshot.ts";

const spec = (fields) => ({
  openapi: "3.1.0",
  paths: {
    "/shipments/{id}": {
      get: {
        responses: {
          200: {
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: Object.fromEntries(
                    fields.map((field) => [field, { type: "string" }]),
                  ),
                },
              },
            },
          },
        },
      },
    },
  },
});

test("snapshot sources are allowlisted and validated", () => {
  assert.deepEqual(
    parseSnapshotSources(
      "shipment-current=https://specs.example.com/current.json",
    ),
    [
      {
        name: "shipment-current",
        url: "https://specs.example.com/current.json",
      },
    ],
  );
  assert.throws(
    () => parseSnapshotSources("shipment-current=not-a-url"),
    /Invalid URL/,
  );
  assert.throws(
    () => parseSnapshotSources("shipment-current=http://example.com/x"),
    /HTTPS/,
  );
  assert.throws(
    () => parseSnapshotSources("Bad Name=https://example.com/x"),
    /Invalid snapshot name/,
  );
});

test("snapshots use conditional requests, stable hashes and parsed caching", async () => {
  const requests = [];
  let calls = 0;
  const cache = createSnapshotCache({
    sources: [
      { name: "shipment-current", url: "https://specs.example.com/current" },
    ],
    request: async (url, init) => {
      calls += 1;
      requests.push({ url, headers: init.headers });
      if (calls === 1)
        return Response.json(spec(["status"]), {
          headers: { etag: '"v1"' },
        });
      return new Response(null, { status: 304 });
    },
  });
  const first = await cache.load(
    "shipment-current",
    new AbortController().signal,
  );
  assert.match(first.hash, /^[a-f\d]{64}$/);
  assert.equal(first.notModified, false);
  const second = await cache.load(
    "shipment-current",
    new AbortController().signal,
  );
  assert.equal(second.hash, first.hash);
  assert.equal(second.notModified, true);
  assert.equal(requests[1].headers["If-None-Match"], '"v1"');
  assert.equal(cache.parsed(first.hash)?.spec, first.spec);
  await assert.rejects(
    cache.load("unknown", new AbortController().signal),
    /not allowlisted/,
  );
});

test("a resolver can pin the current OpenAPI spec while payloads stay local", async () => {
  const provider = createProvider("shipment").listen(0, "127.0.0.1");
  await once(provider, "listening");
  const base = `http://127.0.0.1:${provider.address().port}`;
  const resolver = createProviderResolver({
    bases: { shipment: base, ledger: base },
    snapshots: [
      {
        name: "shipment-shipment-removed-current",
        url: "https://specs.example.com/current",
      },
    ],
    request: async () => Response.json(spec(["status", "carrier"])),
  });
  try {
    const current = await resolver.readSpec(
      "shipment",
      "current",
      "removed",
      new AbortController().signal,
      "shipment",
    );
    assert.equal(current.source, "snapshot");
    assert.equal(current.snapshot, "shipment-shipment-removed-current");
    const previous = await resolver.readSpec(
      "shipment",
      "previous",
      "removed",
      new AbortController().signal,
      "shipment",
    );
    assert.equal(previous.source, "fixture");
    // A pinned removed schema answers only the release it was registered for;
    // the handled scenario and the other side must fall back to the fixture.
    const handled = await resolver.readSpec(
      "shipment",
      "current",
      "handled",
      new AbortController().signal,
      "shipment",
    );
    assert.equal(handled.source, "fixture");
    const otherOperation = await resolver.readSpec(
      "shipment",
      "current",
      "removed",
      new AbortController().signal,
      "ledger",
    );
    assert.equal(otherOperation.source, "fixture");
    const otherProvider = await resolver.readSpec(
      "ledger",
      "current",
      "removed",
      new AbortController().signal,
      "shipment",
    );
    assert.equal(otherProvider.source, "fixture");
    const resolved = resolver.resolve("shipment", "removed", "ledger");
    assert.equal(resolved.operation.operation, "/ledger/accounts/{id}");
    assert.match(
      resolved.current.payload,
      /\/removed\/ledger\/accounts\/demo$/,
    );
  } finally {
    const closed = once(provider, "close");
    provider.close();
    await closed;
  }
});
