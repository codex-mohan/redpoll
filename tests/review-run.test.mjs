import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { replayReview, reviewRun } from "../apps/runtime/review-run.ts";
import { identityAccents, identityOf, revealed } from "../apps/web/metrics.ts";
import { operations } from "../fixtures/catalog.ts";
import { createProvider } from "../fixtures/provider.ts";
import { createProviderResolver } from "../fixtures/resolver.ts";

const declared = {
  name: "shipment reader",
  operation: "/shipments/{id}",
  checks: [
    {
      name: "tracking state",
      fields: ["state"],
      equals: "in_transit",
    },
  ],
};

const report = {
  name: "shipment reader",
  operation: "/shipments/{id}",
  status: "Break verified",
  changes: { removed: ["state"], added: ["status"] },
  checks: [
    {
      name: "tracking state",
      previousField: "state",
      currentField: null,
      before: true,
      after: false,
      confirmed: true,
    },
  ],
};

const observed = [
  {
    name: "tracking state",
    previous: "in_transit",
    current: null,
  },
];

function review(repo, id = repo) {
  return reviewRun({
    id,
    repo,
    scenario: "removed",
    definition: operations.shipment,
    revision: "a".repeat(64),
    declared,
    report,
    observed,
    at: "2026-12-01T10:00:00.000Z",
  });
}

test("a repository replay is attributed to the repository that declared it", () => {
  const run = review("acme/checkout");
  assert.equal(run.origin, "review");
  assert.equal(run.repo, "acme/checkout");
  assert.equal(run.provider, "shipment");
  assert.equal(run.operationKey, "shipment");
  assert.equal(run.operation, "/shipments/{id}");
  assert.equal(run.profile, "shipment reader");
  assert.equal(run.status, "Break verified");
  assert.deepEqual(run.changes, report.changes);
  assert.deepEqual(
    run.events.map(({ stage }) => stage),
    ["compare", "before", "after", "verdict"],
  );
});

test("a repository replay carries the declared check, not a fabricated payload", () => {
  const [probe] = review("acme/checkout").probes;
  assert.equal(probe.name, "tracking state");
  assert.equal(probe.expected, "in_transit");
  assert.equal(probe.before.passed, true);
  assert.equal(probe.after.passed, false);
  // The probe carries the observed values, not the names of the fields.
  assert.equal(probe.before.actual, "in_transit");
  assert.equal(probe.after.actual, null);
  // The profile engine does not keep response bodies, so none is invented.
  assert.equal(probe.before.payload, undefined);
});

test("a mismatching observed value is kept as the actual, not the field name", () => {
  const mismatched = {
    ...report,
    checks: [
      {
        ...report.checks[0],
        currentField: "status",
        after: false,
      },
    ],
  };
  const [probe] = reviewRun({
    id: "acme/checkout",
    repo: "acme/checkout",
    scenario: "removed",
    definition: operations.shipment,
    revision: "a".repeat(64),
    declared,
    report: mismatched,
    observed: [
      {
        name: "tracking state",
        previous: "in_transit",
        current: "delayed",
      },
    ],
    at: "2026-12-01T10:00:00.000Z",
  }).probes;
  assert.equal(probe.before.actual, "in_transit");
  assert.equal(probe.after.actual, "delayed");
  assert.equal(probe.after.actual === probe.expected, false);
});

test("repositories are distinguishable by identity, sandboxes fall back to provider", () => {
  const one = review("acme/checkout");
  const two = review("beta/service");
  assert.equal(identityOf(one), "acme/checkout");
  assert.equal(identityOf({ ...one, repo: undefined }), "shipment");
  const accents = identityAccents([one, two]);
  assert.notEqual(accents.get("acme/checkout"), accents.get("beta/service"));
  assert.ok(accents.get("acme/checkout"));
});

const snapshotSpec = (fields) => ({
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
                    fields.map((name) => [name, { type: "string" }]),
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

test("review replay reads scoped resolver snapshots and records correction evidence", async () => {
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
    request: async () => Response.json(snapshotSpec(["status"])),
  });
  try {
    const { run, report } = await replayReview({
      id: "acme/checkout",
      repo: "acme/checkout",
      declared,
      scenario: "removed",
      resolver,
      signal: new AbortController().signal,
    });
    assert.equal(run.origin, "review");
    assert.equal(run.repo, "acme/checkout");
    assert.equal(report.status, "Break verified");
    assert.equal(run.specs.previous.source, "fixture");
    assert.equal(run.specs.current.source, "snapshot");
    assert.equal(
      run.specs.current.snapshot,
      "shipment-shipment-removed-current",
    );
    assert.equal(run.probes[0].before.actual, "in_transit");
    assert.equal(run.probes[0].after.actual, null);
    assert.equal(run.fix.status, "Fix verified");
    assert.equal(run.fix.fixedCurrent.actual, "in_transit");
    assert.equal(run.fix.payloads.current.version, "removed");
  } finally {
    const closed = once(provider, "close");
    provider.close();
    await closed;
  }
});

test("a walk only shows evidence the recorded sequence has reached", () => {
  const run = {
    ...review("acme/checkout"),
    fix: { status: "Fix verified", reason: "recorded" },
    issue: { id: "1".repeat(16), title: "t", draft: "d", reused: false },
  };
  const start = revealed(run, 0);
  assert.equal(start.status, "Running");
  assert.equal(start.events.length, 0);
  assert.equal(start.changes, undefined);
  assert.equal(start.fix, undefined);
  assert.equal(start.issue, undefined);
  assert.equal(start.probes[0].after, undefined);

  const compared = revealed(run, 1);
  assert.ok(compared.changes);
  assert.equal(compared.fix, undefined);
  assert.equal(compared.probes[0].before, undefined);

  const replayed = revealed(run, 3);
  assert.ok(replayed.probes[0].before);
  assert.ok(replayed.probes[0].after);
  assert.equal(replayed.issue, undefined);

  const done = revealed(run, run.events.length);
  assert.equal(done, run);
});
