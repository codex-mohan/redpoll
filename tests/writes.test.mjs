import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createGitHubDelivery } from "../packages/github/delivery.ts";
import {
  createWriteSupervisor,
  DEFAULT_RETRY_DELAYS,
} from "../packages/github/supervisor.ts";

function clock() {
  let now = 0;
  const timers = [];
  return {
    now: () => now,
    advance(ms) {
      now += ms;
    },
    schedule(task, ms) {
      timers.push({ task, at: now + ms, cancelled: false });
      return timers.length - 1;
    },
    cancel(handle) {
      if (timers[handle]) timers[handle].cancelled = true;
    },
    due() {
      return timers.filter((timer) => !timer.cancelled).at(-1);
    },
    fire(timer) {
      timer.cancelled = true;
      now = timer.at;
      timer.task();
    },
  };
}

test("Pause holds queued writes and Stop interrupts active writes until Resume", async () => {
  const db = new DatabaseSync(":memory:");
  const time = clock();
  const writes = createWriteSupervisor(db, { ...time, log: () => {} });
  let calls = 0;
  try {
    const intent = {
      kind: "comment",
      fingerprint: "comment:pending",
      repo: "team/sandbox",
      target: "pull/4",
      payload: {},
    };
    writes.register("comment", ({ signal }) => {
      calls++;
      return new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        }),
      );
    });
    writes.pause();
    assert.equal((await writes.enqueue(intent)).state, "queued");
    assert.equal((await writes.retry(intent.fingerprint)).attempts, 0);
    assert.equal(calls, 0);
    await writes.resume();
    assert.equal(calls, 1);
    const active = writes.retry(intent.fingerprint);
    writes.pause(true);
    assert.equal((await active).state, "queued");
    assert.equal(time.due(), undefined);
    writes.register("comment", async () => ({
      outcome: "done",
      value: "verified receipt",
    }));
    await writes.resume();
    assert.equal((await writes.retry(intent.fingerprint)).state, "done");
  } finally {
    writes.close();
    db.close();
  }
});

test("every GitHub write retries on the declared schedule and alerts once", async () => {
  const db = new DatabaseSync(":memory:");
  const time = clock();
  const alerts = [];
  const supervisor = createWriteSupervisor(db, {
    now: time.now,
    schedule: time.schedule,
    cancel: time.cancel,
    log: () => {},
    alert: (event) => alerts.push(event),
  });
  let attempts = 0;
  for (const kind of ["issue", "comment", "check"]) {
    supervisor.register(kind, async () => {
      attempts += 1;
      return { outcome: "retry", detail: `${kind} not accepted yet` };
    });
  }
  const result = await supervisor.enqueue({
    kind: "comment",
    fingerprint: "comment:team/sandbox#4",
    repo: "team/sandbox",
    target: "pull/4",
    payload: {},
  });
  assert.equal(result.state, "retry");
  assert.equal(result.attempts, 1);
  assert.deepEqual(
    DEFAULT_RETRY_DELAYS.map((delay) => delay),
    [30_000, 60_000, 120_000, 240_000, 480_000, 900_000, 900_000],
  );
  const observed = [];
  for (let attempt = 0; attempt < 7; attempt++) {
    const timer = time.due();
    observed.push(timer.at - time.now());
    time.fire(timer);
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.deepEqual(observed, [...DEFAULT_RETRY_DELAYS]);
  const record = supervisor.get("comment:team/sandbox#4");
  assert.equal(record.state, "terminal");
  assert.equal(record.attempts, 8);
  assert.equal(attempts, 8);
  assert.equal(alerts.length, 1);
  assert.deepEqual(
    {
      event: alerts[0].event,
      attempts: alerts[0].attempts,
      kind: alerts[0].kind,
    },
    { event: "github-write-terminal", attempts: 8, kind: "comment" },
  );
  assert.equal(supervisor.list().length, 1);
  db.close();
});

test("a restart resumes a future retry without resetting attempts", async () => {
  const db = new DatabaseSync(":memory:");
  const time = clock();
  const first = createWriteSupervisor(db, {
    now: time.now,
    schedule: time.schedule,
    cancel: time.cancel,
    log: () => {},
    alert: () => {},
  });
  first.register("check", async () => ({
    outcome: "retry",
    detail: "check run not visible yet",
  }));
  await first.enqueue({
    kind: "check",
    fingerprint: "check:team/sandbox@abc",
    repo: "team/sandbox",
    target: "commit/abc",
    payload: {},
  });
  assert.equal(first.get("check:team/sandbox@abc").attempts, 1);
  first.close();

  let calls = 0;
  const restarted = createWriteSupervisor(db, {
    now: time.now,
    schedule: time.schedule,
    cancel: time.cancel,
    log: () => {},
    alert: () => {},
  });
  restarted.register("check", async ({ attempt }) => {
    calls += 1;
    return { outcome: "done", detail: `attempt ${attempt}`, value: "ok" };
  });
  await restarted.resume();
  assert.equal(calls, 0);
  const timer = time.due();
  assert.equal(timer.at, 30_000);
  time.fire(timer);
  await new Promise((resolve) => setImmediate(resolve));
  const record = restarted.get("check:team/sandbox@abc");
  assert.equal(record.state, "done");
  assert.equal(record.attempts, 2);
  assert.equal(calls, 1);
  db.close();
});

test("an ambiguous issue write reads back the remote marker before repeating", async () => {
  const db = new DatabaseSync(":memory:");
  const time = clock();
  const settings = {
    repo: "team/sandbox",
    token: "fake",
    mode: "manual",
  };
  const issue = {
    id: "aabbccddeeff0011",
    title: "Verified break",
    draft: "Before pass, after fail.",
  };
  const remote = {
    number: 108,
    html_url: "https://github.com/team/sandbox/issues/108",
    body: "<!-- redpoll:aabbccddeeff0011 -->",
  };
  let creates = 0;
  let lookups = 0;
  let visible = false;
  const transport = async (_endpoint, options) => {
    if (options.method === "POST") {
      creates += 1;
      throw new Error("connection lost after GitHub accepted the issue");
    }
    lookups += 1;
    return Response.json(visible ? [remote] : []);
  };
  const first = createWriteSupervisor(db, {
    now: time.now,
    schedule: time.schedule,
    cancel: time.cancel,
    log: () => {},
    alert: () => {},
  });
  const delivery = createGitHubDelivery(db, settings, transport, first);
  const pending = await delivery.publish(issue);
  assert.equal(pending.state, "pending");
  assert.equal(creates, 1);
  assert.equal(first.get("issue:team/sandbox:aabbccddeeff0011").attempts, 1);
  first.close();

  visible = true;
  const restarted = createWriteSupervisor(db, {
    now: time.now,
    schedule: time.schedule,
    cancel: time.cancel,
    log: () => {},
    alert: () => {},
  });
  const resumed = createGitHubDelivery(db, settings, transport, restarted);
  await restarted.resume();
  time.fire(time.due());
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(
    restarted.get("issue:team/sandbox:aabbccddeeff0011").state,
    "done",
  );
  assert.equal(creates, 1);
  assert.ok(lookups >= 2);
  const delivered = await resumed.publish(issue);
  assert.deepEqual(delivered, {
    state: "delivered",
    url: remote.html_url,
    number: 108,
    reused: true,
  });
  db.close();
});
