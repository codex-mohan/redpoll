import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { createProvider } from "../fixtures/provider.ts";

test("CLI validates and checks a configured integration", {
  timeout: 15000,
}, async (t) => {
  const parent = resolve(".redpoll");
  mkdirSync(parent, { recursive: true });
  const directory = mkdtempSync(join(parent, "profile-test-"));
  const provider = createProvider().listen(0, "127.0.0.1");
  await once(provider, "listening");
  t.after(async () => {
    const closed = once(provider, "close");
    provider.close();
    await closed;
    rmSync(directory, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${provider.address().port}`;
  const path = join(directory, "profile.json");
  const target = (version) => ({
    spec: `${base}/${version}/openapi.json`,
    request: `${base}/${version}/shipments/demo`,
  });
  const profile = {
    name: "Published shipping API",
    operation: "/shipments/{id}",
    previous: target("previous"),
    current: target("removed"),
    checks: [
      { name: "legacy", fields: ["state"], equals: "in_transit" },
      { name: "compatible", fields: ["status", "state"], equals: "in_transit" },
    ],
  };
  const cli = (...args) =>
    new Promise((done) => {
      execFile(
        process.execPath,
        ["apps/cli/redpoll.ts", ...args],
        { timeout: 5000 },
        (error, stdout, stderr) => {
          done({ code: error?.code ?? 0, stdout, stderr });
        },
      );
    });
  writeFileSync(path, JSON.stringify(profile));
  const invalidOptions = await cli("plan", path, "--every", "10");
  assert.equal(invalidOptions.code, 2);
  const plan = await cli("plan", path, "--json");
  assert.equal(plan.code, 0, plan.stderr);
  assert.equal(JSON.parse(plan.stdout).checks.length, 2);
  const failed = await cli("check", path, "--json");
  assert.equal(failed.code, 1, failed.stderr);
  const result = JSON.parse(failed.stdout);
  assert.equal(result.status, "Break verified");
  assert.deepEqual(
    result.checks.map(({ before, after }) => [before, after]),
    [
      [true, false],
      [true, true],
    ],
  );
  assert.equal(failed.stdout.includes("in_transit"), false);
  profile.current = target("handled");
  writeFileSync(path, JSON.stringify(profile));
  assert.equal((await cli("check", path)).code, 0);
  profile.previous = target("unstable");
  writeFileSync(path, JSON.stringify(profile));
  assert.equal((await cli("check", path)).code, 2);
  profile.previous.spec = "http://example.com/spec";
  writeFileSync(path, JSON.stringify(profile));
  assert.equal((await cli("plan", path)).code, 2);
});

test("CLI watch reports once at startup and replays a later field change", {
  timeout: 20_000,
}, async (t) => {
  const parent = resolve(".redpoll");
  mkdirSync(parent, { recursive: true });
  const directory = mkdtempSync(join(parent, "watch-test-"));
  const provider = createProvider();
  const respond = provider.listeners("request")[0];
  let latest = "handled";
  provider.removeAllListeners("request");
  provider.on("request", (req, res) => {
    req.url = req.url.replace(/^\/latest(?=\/)/, `/${latest}`);
    respond.call(provider, req, res);
  });
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  const base = `http://127.0.0.1:${provider.address().port}`;
  const path = join(directory, "watch.json");
  const target = (version) => ({
    spec: `${base}/${version}/openapi.json`,
    request: `${base}/${version}/shipments/demo`,
  });
  writeFileSync(
    path,
    JSON.stringify({
      name: "Watchable shipment API",
      operation: "/shipments/{id}",
      previous: target("previous"),
      current: target("latest"),
      checks: [{ name: "legacy", fields: ["state"], equals: "in_transit" }],
    }),
  );
  const watcher = spawn(
    process.execPath,
    ["apps/cli/redpoll.ts", "watch", path, "--every", "10", "--json"],
    { stdio: ["ignore", "pipe", "inherit"], windowsHide: true },
  );
  const exited = once(watcher, "exit");
  const lines = createInterface({ input: watcher.stdout });
  t.after(async () => {
    lines.close();
    watcher.kill();
    await exited;
    const closed = once(provider, "close");
    provider.close();
    await closed;
    rmSync(directory, { recursive: true, force: true });
  });
  const reports = lines[Symbol.asyncIterator]();
  assert.equal(JSON.parse((await reports.next()).value).status, "No break");
  latest = "removed";
  const changed = JSON.parse((await reports.next()).value);
  assert.equal(changed.status, "Break verified");
  assert.deepEqual(changed.changes.removed, ["state"]);
});
