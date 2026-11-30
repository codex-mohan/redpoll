import assert from "node:assert/strict";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createReplay } from "../apps/runtime/replay.ts";
import { createProvider } from "../fixtures/provider.ts";
import { createProviderResolver } from "../fixtures/resolver.ts";
import {
  corpusScenarios,
  evaluateCorpus,
  expectedVerdicts,
} from "../packages/evaluation/corpus.ts";

test("the corpus holds across two providers and two operations", {
  timeout: 30_000,
}, async () => {
  const db = new DatabaseSync(":memory:");
  const shipment = createProvider("shipment").listen(0, "127.0.0.1");
  const ledger = createProvider("ledger").listen(0, "127.0.0.1");
  await Promise.all([once(shipment, "listening"), once(ledger, "listening")]);
  const resolver = createProviderResolver({
    bases: {
      shipment: `http://127.0.0.1:${shipment.address().port}`,
      ledger: `http://127.0.0.1:${ledger.address().port}`,
    },
  });
  const replay = createReplay(db, { resolver });
  try {
    const results = await evaluateCorpus({
      replay,
      providers: ["shipment", "ledger"],
      operations: ["shipment", "ledger"],
    });
    assert.equal(results.length, 16);
    for (const result of results) {
      assert.equal(
        result.observedVerdict,
        expectedVerdicts[result.scenario],
        `${result.provider}/${result.operation}/${result.scenario}`,
      );
      assert.equal(
        result.observedFix,
        result.scenario === "removed" ? "Fix verified" : "Fix inconclusive",
        `${result.provider}/${result.operation}/${result.scenario} fix`,
      );
      assert.equal(result.issueCreated, result.scenario === "removed");
      assert.ok(Number.isInteger(result.latencyMs) && result.latencyMs >= 0);
      if (result.scenario === "unavailable")
        assert.match(result.failureDetail, /HTTP 503/);
      if (result.scenario === "baseline")
        assert.match(
          result.failureDetail,
          /could not verify|No break|Inconclusive/i,
        );
      assert.equal(result.passed, true);
      assert.equal(result.observedProvider, result.provider);
      if (result.scenario !== "unavailable")
        assert.equal(result.payloadProvider, result.provider);
    }
    for (const scenario of corpusScenarios)
      assert.ok(
        results.some(
          (result) =>
            result.provider === "ledger" &&
            result.operation === "shipment" &&
            result.scenario === scenario,
        ),
      );
  } finally {
    const closed = [once(shipment, "close"), once(ledger, "close")];
    shipment.close();
    ledger.close();
    await Promise.all(closed);
    db.close();
  }
});

test("providers are distinct sandboxes and cannot share an issue receipt", {
  timeout: 30_000,
}, async () => {
  const db = new DatabaseSync(":memory:");
  const shipment = createProvider("shipment").listen(0, "127.0.0.1");
  const ledger = createProvider("ledger").listen(0, "127.0.0.1");
  await Promise.all([once(shipment, "listening"), once(ledger, "listening")]);
  const resolver = createProviderResolver({
    bases: {
      shipment: `http://127.0.0.1:${shipment.address().port}`,
      ledger: `http://127.0.0.1:${ledger.address().port}`,
    },
  });
  const replay = createReplay(db, { resolver });
  async function finish(provider) {
    const started = replay.start("removed", undefined, "event", {
      provider,
      operation: "shipment",
    });
    assert.ok(started);
    for (let attempt = 0; attempt < 150; attempt++) {
      const run = replay.get(started.id);
      if (run.status !== "Running") return run;
      await delay(20);
    }
    assert.fail(`${provider} replay did not finish.`);
  }
  try {
    const [a, b] = await Promise.all([finish("shipment"), finish("ledger")]);
    assert.equal(a.status, "Break verified");
    assert.equal(b.status, "Break verified");
    assert.equal(a.operation, "/shipments/{id}");
    assert.equal(b.operation, "/shipments/{id}");
    assert.notEqual(a.specs.current.hash, b.specs.current.hash);
    assert.equal(a.probes[0].before.payload.provider, "shipment");
    assert.equal(b.probes[0].before.payload.provider, "ledger");
    // Same operation and scenario, different provider: the receipt must not
    // be deduplicated onto the other provider's issue.
    assert.notEqual(a.issue.id, b.issue.id);
    assert.equal(a.issue.reused, false);
    assert.equal(b.issue.reused, false);
  } finally {
    const closed = [once(shipment, "close"), once(ledger, "close")];
    shipment.close();
    ledger.close();
    await Promise.all(closed);
    db.close();
  }
});
