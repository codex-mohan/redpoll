import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import {
  createWatch,
  normaliseConsumers,
  parseRepository,
} from "../apps/runtime/watch.ts";

const temporary = () => mkdtempSync(join(tmpdir(), "redpoll-watch-"));
const graph = {
  nodes: [{ id: "a" }, { id: "b" }],
  links: [{ source: "a", target: "b" }],
};

function watchAt(root, extra = {}) {
  const defaultGraphPath = join(root, "default-graph.json");
  writeFileSync(defaultGraphPath, JSON.stringify(graph));
  return createWatch({
    database: new DatabaseSync(join(root, "watch.sqlite")),
    dataDir: root,
    defaultGraphPath,
    detectGraphify: () => true,
    ...extra,
  });
}

test("repository names are validated and normalised", () => {
  assert.equal(
    parseRepository(" Codex-Mohan/Redpoll.git "),
    "codex-mohan/redpoll",
  );
  for (const bad of [
    "redpoll",
    "a/b/c",
    "owner/",
    "/repo",
    "owner/..",
    "ow ner/repo",
  ])
    assert.throws(() => parseRepository(bad), Error, bad);
});

test("consumer paths are normalised and deduplicated", () => {
  assert.deepEqual(
    normaliseConsumers([
      "fixtures\\\\a.ts",
      "./fixtures/a.ts",
      " src/b.ts ",
      "",
    ]),
    ["fixtures/a.ts", "src/b.ts"],
  );
});

test("the watch is a set: every repository keeps its own consumers", () => {
  const root = temporary();
  const watch = watchAt(root);
  assert.deepEqual(watch.state().repos, []);

  watch.add("acme/checkout", { consumers: ["src/consumer.ts"] });
  const state = watch.add("acme/billing", {
    consumers: ["src/billing/consumer.ts", "src/shared.ts"],
  });

  assert.deepEqual(
    state.repos.map(({ repo }) => repo),
    ["acme/billing", "acme/checkout"],
  );
  assert.deepEqual(watch.consumersFor("acme/billing"), [
    "src/billing/consumer.ts",
    "src/shared.ts",
  ]);
  assert.deepEqual(watch.consumersFor("acme/checkout"), ["src/consumer.ts"]);
  assert.equal(watch.has("acme/billing"), true);
  assert.equal(watch.has("acme/none"), false);
  assert.deepEqual(
    watch.remove("acme/billing").repos.map(({ repo }) => repo),
    ["acme/checkout"],
  );
});

test("the watch survives a restart", () => {
  const root = temporary();
  const database = join(root, "watch.sqlite");
  const options = {
    dataDir: root,
    defaultGraphPath: join(root, "graph.json"),
    detectGraphify: () => true,
  };
  writeFileSync(options.defaultGraphPath, JSON.stringify(graph));
  createWatch({ database: new DatabaseSync(database), ...options }).add(
    "codex-mohan/redpoll",
    { consumers: ["fixtures/shipment-probes.ts"] },
  );
  const reloaded = createWatch({
    database: new DatabaseSync(database),
    ...options,
  });
  assert.equal(reloaded.state().repos[0]?.repo, "codex-mohan/redpoll");
  assert.deepEqual(reloaded.consumersFor("codex-mohan/redpoll"), [
    "fixtures/shipment-probes.ts",
  ]);
  assert.equal(reloaded.state().repos[0]?.profile, "redpoll.profile.json");
});

test("seeding accepts several repositories and a checkout for the first", () => {
  const root = temporary();
  const seeded = watchAt(root, { seedRepos: "acme/checkout, acme/billing" });
  assert.deepEqual(
    seeded.state().repos.map(({ repo, checkout }) => [repo, checkout]),
    [
      ["acme/billing", join(root, "checkouts", "acme/billing")],
      ["acme/checkout", join(root, "checkouts", "acme/checkout")],
    ],
  );
  const explicit = watchAt(temporary(), {
    seedRepos: "acme/checkout",
    seedCheckout: join(root, "elsewhere"),
  });
  assert.equal(explicit.state().repos[0].checkout, join(root, "elsewhere"));
});

test("each checkout supplies its own graph, falling back to the bundled one", () => {
  const root = temporary();
  const watch = watchAt(root);
  const added = watch.add("acme/checkout", { checkout: join(root, "clone") });
  assert.equal(added.repos[0].graphPath, join(root, "default-graph.json"));
  assert.equal(added.repos[0].nodes, 2);

  mkdirSync(join(root, "clone", "graphify-out"), { recursive: true });
  writeFileSync(
    join(root, "clone", "graphify-out", "graph.json"),
    JSON.stringify({ nodes: [{ id: "x" }], links: [] }),
  );
  watch.add("acme/billing", { checkout: join(root, "other") });

  assert.equal(
    watch.graphPathFor("acme/checkout"),
    join(root, "clone", "graphify-out", "graph.json"),
  );
  assert.equal(
    watch.graphPathFor("acme/billing"),
    join(root, "default-graph.json"),
  );
  assert.equal(
    watch.state().repos.find(({ repo }) => repo === "acme/checkout")?.nodes,
    1,
  );
});

test("indexing refuses without a repository, a checkout or Graphify", () => {
  const root = temporary();
  const watch = watchAt(root);
  assert.throws(() => watch.index(), /No repository is under watch/);
  watch.add("acme/checkout", { checkout: join(root, "missing") });
  assert.throws(() => watch.index(), /No checkout/);
  assert.throws(() => watch.index("acme/none"), /not under watch/);

  const unavailable = watchAt(temporary(), { detectGraphify: () => false });
  unavailable.add("acme/checkout", { checkout: root });
  assert.throws(() => unavailable.index(), /Graphify is not installed/);
});
