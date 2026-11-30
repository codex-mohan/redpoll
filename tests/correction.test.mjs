import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createReplay } from "../apps/runtime/replay.ts";
import { correctedConsumers } from "../fixtures/corrected-consumers.ts";
import { createProvider } from "../fixtures/provider.ts";
import { createProviderResolver } from "../fixtures/resolver.ts";
import { verifyCorrection } from "../packages/contracts/correction.ts";
import { parseDeclaredProfile } from "../packages/contracts/profile.ts";

const current = { status: "in_transit" };
const previous = { state: "in_transit" };
const passing = (payload, actual) => ({ payload, actual, passed: true });
const failing = (payload, actual) => ({ payload, actual, passed: false });

const base = {
  legacy: {
    field: "state",
    expected: "in_transit",
    before: passing(previous, "in_transit"),
    after: failing(current, null),
  },
  corrected: {
    field: "status",
    expected: "in_transit",
    before: failing(previous, null),
    after: passing(current, "in_transit"),
  },
  changes: { removed: ["state"], added: ["status"] },
};

test("correction verification accepts a source-linked passing correction", () => {
  assert.equal(verifyCorrection(base).status, "Fix verified");
});

test("an incorrect correction never reports Fix verified", () => {
  const removedField = verifyCorrection({
    ...base,
    corrected: {
      ...base.corrected,
      field: "state",
      after: passing(current, "in_transit"),
    },
  });
  assert.equal(removedField.status, "Fix inconclusive");
  assert.match(removedField.reason, /removed field/);

  const wrongExpected = verifyCorrection({
    ...base,
    corrected: {
      ...base.corrected,
      expected: "delivered",
      after: failing(current, "in_transit"),
    },
  });
  assert.equal(wrongExpected.status, "Fix inconclusive");
  assert.match(wrongExpected.reason, /expected value/);

  const ambiguous = verifyCorrection({ ...base, ambiguous: true });
  assert.equal(ambiguous.status, "Fix inconclusive");
  assert.match(ambiguous.reason, /ambiguous/);

  const changedExpectation = verifyCorrection({
    ...base,
    corrected: { ...base.corrected, expected: "delivered" },
  });
  assert.equal(changedExpectation.status, "Fix inconclusive");
  assert.match(changedExpectation.reason, /expected value/);

  const failingCorrection = verifyCorrection({
    ...base,
    corrected: { ...base.corrected, after: failing(current, null) },
  });
  assert.equal(failingCorrection.status, "Fix inconclusive");
  assert.match(failingCorrection.reason, /does not pass/);

  const absentField = verifyCorrection({
    ...base,
    corrected: {
      ...base.corrected,
      field: "missing",
      after: { ...passing(current, "in_transit"), passed: true },
    },
  });
  assert.equal(absentField.status, "Fix inconclusive");
  assert.match(absentField.reason, /absent/);
});

test("the declared migration checks match the corrected consumers", () => {
  const cases = [
    ["../fixtures/migration-profile.json", correctedConsumers.shipment],
    ["../fixtures/ledger-migration-profile.json", correctedConsumers.ledger],
  ];
  for (const [path, consumer] of cases) {
    const profile = parseDeclaredProfile(
      JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8")),
    );
    assert.equal(profile.checks.length, 1);
    assert.deepEqual(profile.checks[0].fields, [consumer.field]);
    assert.equal(profile.checks[0].equals, consumer.expected);
  }
});

test("both providers replay the unchanged consumer and verify the correction", async () => {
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
  async function finish(provider, operation) {
    const started = replay.start("removed", undefined, "event", {
      provider,
      operation,
    });
    for (let attempt = 0; attempt < 150; attempt++) {
      const run = replay.get(started.id);
      if (run.status !== "Running") return run;
      await delay(20);
    }
    assert.fail("Replay did not finish.");
  }
  try {
    for (const [provider, operation, field] of [
      ["shipment", "shipment", "status"],
      ["ledger", "ledger", "available_cents"],
    ]) {
      const run = await finish(provider, operation);
      assert.equal(run.status, "Break verified");
      assert.equal(run.fix.status, "Fix verified");
      assert.equal(run.fix.previous.passed, true);
      assert.equal(run.fix.brokenCurrent.passed, false);
      assert.equal(run.fix.fixedCurrent.passed, true);

      assert.match(run.fix.consumer.source, /corrected-consumers\.ts:\d+/);
      assert.match(run.fix.consumer.revision, /^[a-f\d]{64}$/);
      assert.match(run.fix.payloads.current.ref, /^[a-f\d]{16}$/);
      assert.match(run.issue.draft, /Fix verified/);
      assert.match(run.issue.draft, new RegExp(field));
      assert.ok(run.specs.previous.hash && run.specs.current.hash);
    }
  } finally {
    const closed = [once(shipment, "close"), once(ledger, "close")];
    shipment.close();
    ledger.close();
    await Promise.all(closed);
    db.close();
  }
});

test("an incorrect correction is recorded as inconclusive and never extends the issue", async () => {
  const db = new DatabaseSync(":memory:");
  const provider = createProvider("shipment").listen(0, "127.0.0.1");
  await once(provider, "listening");
  const replay = createReplay(
    db,
    `http://127.0.0.1:${provider.address().port}`,
    undefined,
    undefined,
    { shipment: correctedConsumers.incorrect.wrongExpected },
  );
  try {
    const started = replay.start("removed");
    let run = replay.get(started.id);
    for (
      let attempt = 0;
      attempt < 150 && run.status === "Running";
      attempt++
    ) {
      await delay(20);
      run = replay.get(started.id);
    }
    assert.equal(run.status, "Break verified");
    assert.equal(run.fix.status, "Fix inconclusive");
    assert.match(run.fix.reason, /expected value/);
    assert.doesNotMatch(run.issue.draft, /Fix verified/);
    assert.match(run.issue.draft, /Suggested migration/);
  } finally {
    const closed = once(provider, "close");
    provider.close();
    await closed;
    db.close();
  }
});

test("a provider outage leaves the correction inconclusive", async () => {
  const db = new DatabaseSync(":memory:");
  const provider = createProvider("shipment").listen(0, "127.0.0.1");
  await once(provider, "listening");
  const replay = createReplay(
    db,
    `http://127.0.0.1:${provider.address().port}`,
  );
  try {
    const started = replay.start("unavailable");
    let run = replay.get(started.id);
    for (
      let attempt = 0;
      attempt < 150 && run.status === "Running";
      attempt++
    ) {
      await delay(20);
      run = replay.get(started.id);
    }
    assert.equal(run.status, "Inconclusive");
    assert.equal(run.fix.status, "Fix inconclusive");
    assert.equal(run.issue, undefined);
  } finally {
    const closed = once(provider, "close");
    provider.close();
    await closed;
    db.close();
  }
});
