import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

test("HTTP release, replay, stop, receipts and restart", {
  timeout: 20_000,
}, async (t) => {
  const parent = resolve(".redpoll");
  mkdirSync(parent, { recursive: true });
  const directory = mkdtempSync(join(parent, "test-"));
  let child;
  t.after(async () => {
    if (child?.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
    rmSync(directory, { recursive: true, force: true });
  });

  async function launch() {
    child = spawn(process.execPath, ["apps/runtime/server.ts"], {
      env: {
        ...process.env,
        REDPOLL_PORT: "0",
        REDPOLL_DATA_DIR: directory,
        REDPOLL_GITHUB_MODE: "manual",
        REDPOLL_GITHUB_REPO: "",
        REDPOLL_GITHUB_TOKEN: "",
        REDPOLL_MODEL: "",
        REDPOLL_MODEL_URL: "",
        REDPOLL_MODEL_TOKEN: "",
      },
      stdio: ["ignore", "pipe", "inherit"],
      windowsHide: true,
    });
    const [data] = await Promise.race([
      once(child.stdout, "data"),
      once(child, "exit").then(([code]) => {
        throw new Error(`Runtime exited: ${code}`);
      }),
    ]);
    const match = String(data).match(/http:\/\/127\.0\.0\.1:\d+/);
    assert.ok(match, String(data));
    return match[0];
  }

  let origin = await launch();
  const post = (path, data) =>
    fetch(origin + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
  const read = async (path) => {
    const response = await fetch(origin + path);
    assert.equal(response.status, 200);
    return response.json();
  };
  const start = async (scenario) => {
    const response = await post("/api/provider/release", { scenario });
    assert.equal(response.status, 202);
    return response.json();
  };
  async function finish(id) {
    for (let attempt = 0; attempt < 100; attempt++) {
      const run = await read(`/api/runs/${id}`);
      if (run.status !== "Running") return run;
      await sleep(25);
    }
    assert.fail(`Run ${id} never finished.`);
  }

  assert.equal(
    (await post("/api/provider/release", { scenario: "unknown" })).status,
    400,
  );
  const [first, repeat] = await Promise.all([
    start("removed"),
    start("removed"),
  ]);
  const [a, b] = await Promise.all([finish(first.id), finish(repeat.id)]);
  assert.equal(a.status, "Break verified");
  assert.equal(b.status, "Break verified");
  assert.equal(a.issue.id, b.issue.id);
  assert.notEqual(a.issue.reused, b.issue.reused);
  assert.match(
    a.probes[0].source,
    /shipment-probes\.ts:[1-9]\d* · shipment\.state/,
  );
  assert.deepEqual(a.changes, { removed: ["state"], added: ["status"] });
  assert.deepEqual(
    a.probes.map((probe) => [probe.before.passed, probe.after.passed]),
    [
      [true, false],
      [true, true],
    ],
  );
  assert.equal((await read(`/api/issues/${a.issue.id}`)).id, a.issue.id);

  const additive = await finish((await start("handled")).id);
  assert.equal(additive.status, "No break");
  assert.equal(additive.issue, undefined);

  const [baseline, unavailable] = await Promise.all([
    start("baseline").then(({ id }) => finish(id)),
    start("unavailable").then(({ id }) => finish(id)),
  ]);
  assert.equal(baseline.status, "Inconclusive");
  assert.equal(baseline.probes[0].before.passed, false);
  assert.equal(baseline.issue, undefined);
  assert.equal(unavailable.status, "Inconclusive");
  assert.match(unavailable.events.at(-1).message, /HTTP 503/);
  assert.equal(unavailable.issue, undefined);
  const exported = await fetch(`${origin}/api/runs/${a.id}/export`);
  assert.match(exported.headers.get("content-disposition"), /^attachment;/);
  assert.deepEqual(await exported.json(), a);

  const slow = await start("delayed");
  const stream = await fetch(`${origin}/api/runs/${slow.id}/events`);
  assert.match(stream.headers.get("content-type"), /^text\/event-stream/);
  const reader = stream.body.getReader();
  let frames = "";
  while (!frames.includes("previous API over HTTP")) {
    const chunk = await reader.read();
    assert.equal(chunk.done, false);
    frames += new TextDecoder().decode(chunk.value);
  }
  assert.equal((await post(`/api/runs/${slow.id}/stop`, {})).status, 202);
  const stopped = await finish(slow.id);
  assert.equal(stopped.status, "Stopped");
  assert.equal(stopped.issue, undefined);
  await reader.cancel();

  const exited = once(child, "exit");
  child.kill();
  await exited;
  origin = await launch();
  assert.equal((await read(`/api/runs/${a.id}`)).issue.id, a.issue.id);
  assert.equal((await read(`/api/issues/${a.issue.id}`)).id, a.issue.id);
  assert.equal((await read("/api/runs")).length, 6);
});
