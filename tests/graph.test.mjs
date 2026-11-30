import assert from "node:assert/strict";
import { test } from "node:test";
import {
  affectedFiles,
  consumersTouched,
  loadGraph,
} from "../packages/review/graph.ts";

const graph = loadGraph("graphify-out/graph.json");

test("the committed code graph is present and well formed", () => {
  assert.ok(graph, "run: python -m graphify update .");
  assert.ok(graph.nodes.length > 100);
  assert.ok(graph.links.length > 100);
  assert.ok(
    graph.links.every((link) => typeof link.source === "string"),
    "every link has endpoints",
  );
});

test("a changed provider module reaches its importers in one hop", () => {
  const affected = affectedFiles(graph, ["fixtures/provider.ts"]);
  const replay = affected.find(({ file }) => file === "apps/runtime/replay.ts");
  assert.ok(replay, "replay.ts should depend on the provider fixture");
  assert.equal(replay.hops, 1);
  assert.match(replay.via, /imports_from/);
  assert.equal(replay.confidence, "EXTRACTED");
});

test("a changed consumer is matched directly, and unrelated files match nothing", () => {
  const direct = consumersTouched(
    graph,
    ["fixtures/shipment-probes.ts"],
    ["fixtures/shipment-probes.ts"],
  );
  assert.equal(direct.length, 1);
  assert.equal(direct[0].hops, 0);

  const unrelated = consumersTouched(
    graph,
    ["apps/runtime/replay.ts"],
    ["fixtures/shipment-probes.ts"],
  );
  assert.deepEqual(unrelated, []);

  const nothing = affectedFiles(graph, ["docs/roadmap.md"]);
  assert.deepEqual(nothing, []);
});

test("hops are bounded", () => {
  const one = affectedFiles(graph, ["fixtures/provider.ts"], { maxHops: 1 });
  const three = affectedFiles(graph, ["fixtures/provider.ts"], { maxHops: 3 });
  assert.ok(three.length >= one.length);
  assert.ok(three.every(({ hops }) => hops >= 1 && hops <= 3));
});
