import assert from "node:assert/strict";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createReplay } from "../apps/runtime/replay.ts";
import { cronSchedule, replayWorkflow } from "../apps/runtime/workflow.ts";
import { createWorkflowControl } from "../apps/runtime/workflow-control.ts";
import { createProvider } from "../fixtures/provider.ts";

test("schedule configuration is validated at startup", () => {
  assert.equal(cronSchedule({}), undefined);
  assert.deepEqual(cronSchedule({ REDPOLL_SCHEDULE_CRON: "*/5 * * * *" }), {
    cron: "*/5 * * * *",
    scenario: "removed",
  });
  assert.deepEqual(
    cronSchedule({
      REDPOLL_SCHEDULE_CRON: "0 9 * * 1-5",
      REDPOLL_SCHEDULE_SCENARIO: "handled",
    }),
    { cron: "0 9 * * 1-5", scenario: "handled" },
  );
  assert.throws(
    () => cronSchedule({ REDPOLL_SCHEDULE_CRON: "every morning" }),
    /5-, 6- or 7-part/,
  );
  assert.throws(
    () =>
      cronSchedule({
        REDPOLL_SCHEDULE_CRON: "0 9 * * *",
        REDPOLL_SCHEDULE_SCENARIO: "../etc/passwd",
      }),
    /must be one of/,
  );
});

test("the Mastra workflow runs a replay through the same engine", async () => {
  const db = new DatabaseSync(":memory:");
  const provider = createProvider().listen(0, "127.0.0.1");
  await once(provider, "listening");
  const replay = createReplay(
    db,
    `http://127.0.0.1:${provider.address().port}`,
  );
  const workflow = replayWorkflow(replay);
  try {
    const first = await (await workflow.createRun()).start({
      inputData: { scenario: "removed", origin: "schedule" },
    });
    assert.equal(first.status, "success", JSON.stringify(first));
    assert.equal(first.result.status, "Break verified");
    const run = replay.get(first.result.runId);
    assert.match(run.events[0].message, /^Scheduled release event/);
    assert.ok(first.result.issueId);

    const second = await (await workflow.createRun()).start({
      inputData: { scenario: "removed", origin: "schedule" },
    });
    assert.equal(second.result.issueId, first.result.issueId);
    assert.equal(replay.get(second.result.runId).issue.reused, true);

    const additive = await (await workflow.createRun()).start({
      inputData: { scenario: "handled", origin: "schedule" },
    });
    assert.equal(additive.result.status, "No break");
    assert.equal(additive.result.issueId, undefined);
  } finally {
    const closed = once(provider, "close");
    provider.close();
    await closed;
    db.close();
  }
});

test("workflow pause persists and blocks a scheduled replay, while Stop aborts active work", async () => {
  const db = new DatabaseSync(":memory:");
  const control = createWorkflowControl(db);
  const active = control.signal();
  assert.deepEqual(control.set("pause"), { paused: true });
  assert.equal(active.aborted, false);
  assert.equal(createWorkflowControl(db).paused(), true);
  const replay = {
    start: () => assert.fail("A paused workflow started a replay"),
  };
  const workflow = replayWorkflow(replay, undefined, control.paused);
  const run = await (await workflow.createRun()).start({
    inputData: { scenario: "removed", origin: "schedule" },
  });
  assert.equal(run.status, "success");
  assert.deepEqual(run.result, { status: "Paused" });
  assert.deepEqual(control.set("stop"), { paused: true });
  assert.equal(active.aborted, true);
  assert.deepEqual(control.set("resume"), { paused: false });
  assert.equal(control.signal().aborted, false);
  db.close();
});
