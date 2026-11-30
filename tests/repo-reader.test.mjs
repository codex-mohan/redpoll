import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createRepoReader } from "../packages/planner/repo.ts";

function checkout() {
  const root = mkdtempSync(join(tmpdir(), "redpoll-repo-"));
  mkdirSync(join(root, "src"), { recursive: true });
  mkdirSync(join(root, "node_modules", "pkg"), { recursive: true });
  writeFileSync(
    join(root, "src", "consumer.ts"),
    "export const reads = 'state';\nexport const other = 'status';\n",
  );
  writeFileSync(join(root, "README.md"), "# sample\n");
  writeFileSync(join(root, "node_modules", "pkg", "index.js"), "reads state\n");
  writeFileSync(join(root, ".env"), "SECRET=1\n");
  return root;
}

const reader = (root) =>
  createRepoReader(() => [{ repo: "acme/checkout", root }]);

test("reads a file with a line window", () => {
  const root = checkout();
  const result = reader(root).read("acme/checkout", "src/consumer.ts", {
    from: 2,
    lines: 1,
  });
  assert.equal(result.path, "src/consumer.ts");
  assert.equal(result.from, 2);
  assert.equal(result.lines, 1);
  assert.equal(result.totalLines, 3);
  assert.match(result.text, /^2: export const other/);
  assert.equal(result.truncated, true);
});

test("refuses paths outside the checkout and excluded directories", () => {
  const root = checkout();
  const repo = reader(root);
  for (const bad of [
    "../secret.txt",
    "src/../../escape.txt",
    "node_modules/pkg/index.js",
    ".env",
    "README.md::$DATA",
    "src/consumer.ts:stream",
    "/etc/passwd",
    "C:\\Windows\\win.ini",
  ])
    assert.throws(() => repo.read("acme/checkout", bad), Error, bad);
  assert.throws(
    () => repo.read("acme/unknown", "src/consumer.ts"),
    /No watched repository/,
  );
});

test("lists one directory without excluded entries", () => {
  const root = checkout();
  const result = reader(root).list("acme/checkout", ".");
  const names = result.entries.map(({ name }) => name).sort();
  assert.deepEqual(names, ["README.md", "src"]);
  assert.equal(
    result.entries.find(({ name }) => name === "src").type,
    "directory",
  );
});

test("searches text files and skips excluded trees", () => {
  const root = checkout();
  const result = reader(root).search("acme/checkout", "state");
  assert.deepEqual(
    result.matches.map(({ file, line }) => `${file}:${line}`),
    ["src/consumer.ts:1"],
  );
  const scoped = reader(root).search("acme/checkout", "status", ".ts");
  assert.equal(scoped.matches.length, 1);
  assert.throws(
    () => reader(root).search("acme/checkout", "s"),
    /two characters/,
  );
});

test("a repository without a checkout is reported", () => {
  const repo = createRepoReader(() => [
    { repo: "acme/gone", root: join(tmpdir(), "redpoll-missing-checkout") },
  ]);
  assert.throws(
    () => repo.list("acme/gone"),
    /checkout for acme\/gone is missing/,
  );
});
