import assert from "node:assert/strict";
import { test } from "node:test";
import { createHeartbeat, heartbeatConfig } from "../apps/runtime/heartbeat.ts";

function scheduler() {
  const queue = [];
  return {
    schedule(task, ms) {
      queue.push({ task, at: ms, cancelled: false });
      return queue.length - 1;
    },
    cancel(handle) {
      if (queue[handle]) queue[handle].cancelled = true;
    },
    next() {
      return queue.filter((entry) => !entry.cancelled).at(-1);
    },
    fire() {
      const entry = this.next();
      entry.cancelled = true;
      entry.task();
    },
  };
}

test("heartbeat configuration validates the endpoint and defaults", () => {
  assert.equal(heartbeatConfig({}), undefined);
  assert.deepEqual(
    heartbeatConfig({ REDPOLL_HEARTBEAT_URL: "http://127.0.0.1:9000/ping" }),
    {
      url: "http://127.0.0.1:9000/ping",
      intervalMs: 60_000,
      timeoutMs: 5000,
    },
  );
  assert.throws(
    () => heartbeatConfig({ REDPOLL_HEARTBEAT_URL: "http://example.com/ping" }),
    /HTTPS/,
  );
  assert.throws(
    () =>
      heartbeatConfig({
        REDPOLL_HEARTBEAT_URL: "https://example.com/ping",
        REDPOLL_HEARTBEAT_INTERVAL_MS: "10",
      }),
    /between 1000/,
  );
});

test("heartbeat pings after start, continues, and never overlaps", async () => {
  const time = scheduler();
  const logs = [];
  let requests = 0;
  let release;
  const heartbeat = createHeartbeat({
    config: {
      url: "http://127.0.0.1:9000/ping",
      intervalMs: 1000,
      timeoutMs: 500,
    },
    schedule: time.schedule.bind(time),
    cancel: time.cancel.bind(time),
    log: (event) => logs.push(event),
    request: async () => {
      requests += 1;
      if (requests === 1)
        await new Promise((resolve) => {
          release = resolve;
        });
      return new Response(null, { status: 204 });
    },
  });
  heartbeat.start();
  assert.equal(requests, 1);
  assert.equal(heartbeat.status().running, true);
  // The timer is only scheduled after the in-flight request settles.
  assert.equal(time.next(), undefined);
  release();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(heartbeat.status().lastOk, true);
  const timer = time.next();
  assert.equal(timer.at, 1000);
  time.fire();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(requests, 2);
  assert.equal(heartbeat.status().attempts, 2);
  assert.ok(logs.some(({ event }) => event === "heartbeat"));
  heartbeat.close();
  assert.equal(requests, 2);
});

test("a non-2xx heartbeat alerts once and reports the rejection", async () => {
  const time = scheduler();
  const alerts = [];
  const heartbeat = createHeartbeat({
    config: {
      url: "http://127.0.0.1:9000/ping",
      intervalMs: 1000,
      timeoutMs: 500,
    },
    schedule: time.schedule.bind(time),
    cancel: time.cancel.bind(time),
    log: () => {},
    alert: (event) => alerts.push(event),
    request: async () => new Response(null, { status: 503 }),
  });
  heartbeat.start();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(heartbeat.status().attempts, 1);
  assert.equal(heartbeat.status().failures, 1);
  assert.equal(heartbeat.status().lastOk, false);
  assert.equal(heartbeat.status().lastStatus, 503);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].event, "heartbeat-failed");
  assert.equal(alerts[0].status, 503);
  assert.match(alerts[0].detail, /HTTP 503/);
  assert.ok(time.next());
  heartbeat.close();
});

test("heartbeat reports a timeout and shutdown aborts the request", async () => {
  const time = scheduler();
  const alerts = [];
  let aborted = false;
  const heartbeat = createHeartbeat({
    config: {
      url: "http://127.0.0.1:9000/ping",
      intervalMs: 1000,
      timeoutMs: 50,
    },
    schedule: time.schedule.bind(time),
    cancel: time.cancel.bind(time),
    log: () => {},
    alert: (event) => alerts.push(event),
    request: async (_url, init) => {
      if (aborted) return new Response(null, { status: 204 });
      await new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => {
          aborted = true;
          reject(new Error("aborted"));
        });
      });
      return new Response(null, { status: 204 });
    },
  });
  heartbeat.start();
  await new Promise((resolve) => setTimeout(resolve, 80));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(heartbeat.status().lastOk, false);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].event, "heartbeat-failed");
  assert.ok(time.next());
  heartbeat.close();
  assert.equal(aborted, true);
  assert.equal(time.next(), undefined);
});
