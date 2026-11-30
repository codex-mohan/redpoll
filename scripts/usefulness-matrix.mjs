/**
 * Usefulness matrix audit.
 *
 * Runs the declared corpus across two providers and two operations through the
 * real replay engine, verifies the correction negative cases, and writes only
 * sanitized observations under traces/. Any incorrect verdict fails the audit.
 */

import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createReplay } from "../apps/runtime/replay.ts";
import { createProvider } from "../fixtures/provider.ts";
import { createProviderResolver } from "../fixtures/resolver.ts";
import { verifyCorrection } from "../packages/contracts/correction.ts";
import { redact } from "../packages/contracts/redact.ts";
import { evaluateCorpus } from "../packages/evaluation/corpus.ts";

const shipment = createProvider("shipment").listen(0, "127.0.0.1");
const ledger = createProvider("ledger").listen(0, "127.0.0.1");
await Promise.all([once(shipment, "listening"), once(ledger, "listening")]);
const resolver = createProviderResolver({
  bases: {
    shipment: `http://127.0.0.1:${shipment.address().port}`,
    ledger: `http://127.0.0.1:${ledger.address().port}`,
  },
});
const database = new DatabaseSync(":memory:");
const replay = createReplay(database, { resolver });

const results = await evaluateCorpus({
  replay,
  providers: ["shipment", "ledger"],
  operations: ["shipment", "ledger"],
});

const current = { status: "in_transit" };
const previous = { state: "in_transit" };
const pass = (payload, actual) => ({ payload, actual, passed: true });
const fail = (payload, actual) => ({ payload, actual, passed: false });
const baseline = {
  legacy: {
    field: "state",
    expected: "in_transit",
    before: pass(previous, "in_transit"),
    after: fail(current, null),
  },
  corrected: {
    field: "status",
    expected: "in_transit",
    before: fail(previous, null),
    after: pass(current, "in_transit"),
  },
  changes: { removed: ["state"], added: ["status"] },
};
const negatives = [
  ["correct", baseline],
  [
    "removed-field",
    { ...baseline, corrected: { ...baseline.corrected, field: "state" } },
  ],
  [
    "wrong-expected",
    {
      ...baseline,
      corrected: { ...baseline.corrected, expected: "delivered" },
    },
  ],
  ["ambiguous", { ...baseline, ambiguous: true }],
  [
    "failing-correction",
    {
      ...baseline,
      corrected: { ...baseline.corrected, after: fail(current, null) },
    },
  ],
].map(([name, input]) => {
  const verdict = verifyCorrection(input);
  return {
    case: name,
    status: verdict.status,
    reason: redact(verdict.reason),
    expected: name === "correct" ? "Fix verified" : "Fix inconclusive",
    passed:
      verdict.status ===
      (name === "correct" ? "Fix verified" : "Fix inconclusive"),
  };
});

const sanitized = results.map((result) => ({
  ...result,
  failureDetail: result.failureDetail ? redact(result.failureDetail) : null,
}));
const summary = {
  generatedAt: new Date().toISOString(),
  node: process.version,
  matrix: {
    cases: sanitized.length,
    passed: sanitized.filter(({ passed }) => passed).length,
    medianLatencyMs: median(sanitized.map(({ latencyMs }) => latencyMs)),
    maxLatencyMs: Math.max(...sanitized.map(({ latencyMs }) => latencyMs)),
  },
  corrections: {
    cases: negatives.length,
    passed: negatives.filter(({ passed }) => passed).length,
  },
  results: sanitized,
  negativeCases: negatives,
};
mkdirSync(dirname(resolve("traces/usefulness-matrix.json")), {
  recursive: true,
});
writeFileSync(
  resolve("traces/usefulness-matrix.json"),
  `${JSON.stringify(summary, null, 2)}\n`,
);

console.log(
  `usefulness matrix: ${summary.matrix.passed}/${summary.matrix.cases} verdicts correct, ${summary.corrections.passed}/${summary.corrections.cases} correction cases correct, median ${summary.matrix.medianLatencyMs} ms`,
);
for (const result of sanitized)
  if (!result.passed)
    console.error(
      `wrong verdict: ${result.provider}/${result.operation}/${result.scenario} expected ${result.expectedVerdict} got ${result.observedVerdict}`,
    );
for (const negative of negatives)
  if (!negative.passed)
    console.error(`wrong correction verdict: ${negative.case}`);

for (const sandbox of [shipment, ledger]) sandbox.close();
database.close();
if (
  summary.matrix.passed !== summary.matrix.cases ||
  summary.corrections.passed !== summary.corrections.cases
)
  process.exitCode = 1;

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)] : 0;
}
