import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { createReplay } from "../apps/runtime/replay.ts";
import { createProviderResolver } from "../fixtures/resolver.ts";
import {
  createWebhookIntake,
  reviewDeliveryResult,
} from "../packages/github/webhook.ts";

const secret = "webhook-test-secret";
const repo = "codex-mohan/redpoll-demo-service";

function sign(raw) {
  return `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`;
}

test("signed webhooks deduplicate, authorize watched repositories and survive a restart", {
  timeout: 30_000,
}, async (t) => {
  const parent = resolve(".redpoll");
  mkdirSync(parent, { recursive: true });
  const directory = mkdtempSync(join(parent, "webhook-"));
  let child;
  t.after(async () => {
    if (child?.exitCode === null && child?.signalCode === null) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
    rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
  });

  async function launch() {
    child = spawn(process.execPath, ["apps/runtime/server.ts"], {
      env: {
        ...process.env,
        REDPOLL_PORT: "0",
        REDPOLL_DATA_DIR: directory,
        REDPOLL_WEBHOOK_SECRET: secret,
        REDPOLL_WATCH_REPO: repo,
        REDPOLL_GITHUB_REPO: "",
        REDPOLL_GITHUB_TOKEN: "",
        REDPOLL_REVIEW_TOKEN: "",
        REDPOLL_APP_ID: "",
        REDPOLL_APP_PRIVATE_KEY: "",
        REDPOLL_APP_PRIVATE_KEY_PATH: "",
        REDPOLL_MODELS: "",
        REDPOLL_CHAT_MODELS: "",
        REDPOLL_PUBLIC_ORIGIN: "",
        REDPOLL_SCHEDULE_CRON: "",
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

  const post = (
    origin,
    event,
    payload,
    delivery,
    signature = sign(JSON.stringify(payload)),
  ) =>
    fetch(`${origin}/api/github/webhook`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-GitHub-Event": event,
        "X-GitHub-Delivery": delivery,
        "X-Hub-Signature-256": signature,
      },
      body: JSON.stringify(payload),
    });
  const read = async (origin, path) => {
    const response = await fetch(`${origin}${path}`);
    assert.equal(response.status, 200, path);
    return response.json();
  };
  const waitFor = async (check, label) => {
    for (let attempt = 0; attempt < 120; attempt++) {
      if (await check()) return;
      await sleep(100);
    }
    assert.fail(`Timed out waiting for ${label}.`);
  };

  let origin = await launch();
  const payload = {
    repository: { full_name: repo, default_branch: "main" },
    action: "published",
    release: { tag_name: "v2" },
  };

  assert.equal(
    (
      await post(
        origin,
        "release",
        payload,
        "bad-signature",
        `sha256=${"0".repeat(64)}`,
      )
    ).status,
    401,
  );
  assert.equal(
    (
      await fetch(`${origin}/api/github/webhook`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await post(
        origin,
        "ping",
        { repository: payload.repository },
        "ping-0001",
      )
    ).status,
    200,
  );
  const unsupported = await post(
    origin,
    "star",
    { repository: payload.repository },
    "unsupported-01",
  );
  assert.equal(unsupported.status, 202);
  assert.equal((await read(origin, "/api/webhooks")).at(-1).status, "ignored");

  const release = await post(origin, "release", payload, "release-0001");
  assert.equal(release.status, 202);
  assert.equal((await release.json()).accepted, true);
  await waitFor(
    async () => (await read(origin, "/api/runs")).length === 1,
    "webhook replay",
  );

  const duplicate = await post(origin, "release", payload, "release-0001");
  assert.equal(duplicate.status, 202);
  assert.equal((await duplicate.json()).duplicate, true);
  await sleep(500);
  assert.equal((await read(origin, "/api/runs")).length, 1);

  const foreign = await post(
    origin,
    "release",
    {
      repository: { full_name: "someone/else", default_branch: "main" },
      action: "published",
    },
    "foreign-0001",
  );
  assert.equal(foreign.status, 202);
  await waitFor(
    async () =>
      (await read(origin, "/api/webhooks")).find(
        ({ delivery }) => delivery === "foreign-0001",
      )?.status === "ignored",
    "unwatched repository ignored",
  );
  assert.equal((await read(origin, "/api/runs")).length, 1);

  const branch = await post(
    origin,
    "push",
    { repository: payload.repository, ref: "refs/heads/feature" },
    "push-feature-1",
  );
  assert.equal(branch.status, 202);
  await waitFor(
    async () =>
      (await read(origin, "/api/webhooks")).find(
        ({ delivery }) => delivery === "push-feature-1",
      )?.status === "ignored",
    "non-default push ignored",
  );
  assert.equal((await read(origin, "/api/runs")).length, 1);

  const defaultPush = await post(
    origin,
    "push",
    { repository: payload.repository, ref: "refs/heads/main" },
    "push-main-0001",
  );
  assert.equal(defaultPush.status, 202);
  await waitFor(
    async () => (await read(origin, "/api/runs")).length === 2,
    "default-branch push replay",
  );

  const exited = once(child, "exit");
  child.kill();
  await exited;

  const database = new DatabaseSync(join(directory, "redpoll.sqlite"));
  createWebhookIntake(database).accept({
    delivery: "recovered-001",
    event: "release",
    action: "published",
    repo,
    payload: { repository: payload.repository, action: "published" },
  });
  database.close();

  origin = await launch();
  await waitFor(
    async () => (await read(origin, "/api/runs")).length === 3,
    "pending webhook recovery",
  );
  const recovered = (await read(origin, "/api/webhooks")).find(
    ({ delivery }) => delivery === "recovered-001",
  );
  assert.equal(recovered.status, "processed");
  assert.ok(recovered.processedAt);
  const linkedRun = (await read(origin, "/api/runs")).find(
    ({ id }) => id === recovered.runId,
  );
  assert.equal(linkedRun?.trigger?.delivery, "recovered-001");
  await waitFor(
    async () =>
      (await read(origin, "/api/runs")).every(
        ({ status }) => status !== "Running",
      ),
    "initial runs settling",
  );
  const slowRuns = await Promise.all(
    Array.from({ length: 4 }, async () => {
      const response = await fetch(`${origin}/api/provider/release`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scenario: "delayed" }),
      });
      assert.equal(response.status, 202);
      return response.json();
    }),
  );
  assert.equal(
    (await post(origin, "release", payload, "at-capacity-01")).status,
    202,
  );
  const queued = async () =>
    (await read(origin, "/api/webhooks")).find(
      ({ delivery }) => delivery === "at-capacity-01",
    );
  const pending = await queued();
  assert.equal(pending.status, "pending");
  assert.equal(pending.runId, undefined);
  const stop = await fetch(`${origin}/api/runs/${slowRuns[0].id}/stop`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(stop.status, 202);
  await waitFor(
    async () => (await queued())?.status === "processed",
    "replay admission after a slot opens",
  );
  assert.ok((await queued()).runId);

  async function control(action) {
    const response = await fetch(`${origin}/api/workflow`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action }),
    });
    assert.equal(response.status, 200);
    return response.json();
  }
  assert.equal((await control("stop")).paused, true);
  assert.equal(
    (await post(origin, "release", payload, "paused-release-01")).status,
    202,
  );
  const pausedDelivery = async () =>
    (await read(origin, "/api/webhooks")).find(
      ({ delivery }) => delivery === "paused-release-01",
    );
  assert.equal((await pausedDelivery()).status, "pending");
  const stopped = once(child, "exit");
  child.kill();
  await stopped;
  origin = await launch();
  assert.equal((await read(origin, "/api/runtime")).workflow.paused, true);
  assert.equal((await pausedDelivery()).status, "pending");
  assert.equal((await control("resume")).paused, false);
  await waitFor(
    async () => Boolean((await pausedDelivery()).runId),
    "paused delivery admission after resume",
  );

  await waitFor(
    async () =>
      (await read(origin, "/api/runs")).every(
        ({ status, publishing }) => status !== "Running" && !publishing,
      ),
    "resumed run settling",
  );

  // GET /api/runtime counts pending GitHub writes when it serves the request,
  // so a state change after startup is visible without a restart.
  const writesDb = new DatabaseSync(join(directory, "redpoll.sqlite"));
  writesDb.exec("PRAGMA busy_timeout = 2000");
  try {
    const at = Date.now();
    writesDb
      .prepare(
        `INSERT INTO github_writes
          (fingerprint, kind, repo, target, payload, state, attempts, next_at, detail, result, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "comment:state-change-01",
        "comment",
        repo,
        "pull/7",
        "{}",
        "retry",
        1,
        null,
        null,
        null,
        at,
        at,
      );
    assert.equal((await read(origin, "/api/runtime")).writes, 1);
    writesDb
      .prepare("UPDATE github_writes SET state = 'done' WHERE fingerprint = ?")
      .run("comment:state-change-01");
    assert.equal((await read(origin, "/api/runtime")).writes, 0);
  } finally {
    writesDb.close();
  }

  const pull = {
    action: "opened",
    repository: payload.repository,
    pull_request: { number: 7, draft: false },
  };
  const pullDelivery = "pr-redelivery-01";
  const failedReview = async () =>
    (await read(origin, "/api/webhooks")).find(
      ({ delivery }) => delivery === pullDelivery,
    );
  assert.equal(
    (await post(origin, "pull_request", pull, pullDelivery)).status,
    202,
  );
  await waitFor(
    async () => (await failedReview())?.status === "failed",
    "PR failure without review credentials",
  );
  const redelivery = await post(origin, "pull_request", pull, pullDelivery);
  assert.equal(redelivery.status, 202);
  assert.equal((await redelivery.json()).requeued, true);
});

test("redelivery requeues only a matching failed PR event", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const intake = createWebhookIntake(db);
    const input = {
      delivery: "test-redelivery",
      event: "pull_request",
      action: "opened",
      repo,
      payload: { pull_request: { number: 7 } },
    };
    assert.equal(intake.accept(input).duplicate, false);
    assert.equal(intake.accept(input).requeued, false);
    intake.mark(input.delivery, "failed", "Temporary review error");
    assert.equal(
      intake.accept({ ...input, payload: { pull_request: { number: 8 } } })
        .requeued,
      false,
    );
    assert.equal(intake.get(input.delivery).status, "failed");
    const retry = createWebhookIntake(db).accept(input);
    assert.equal(retry.requeued, true);
    assert.equal(retry.record.status, "pending");
    assert.equal(retry.record.processedAt, null);
    assert.equal(intake.accept(input).requeued, false);
    intake.mark(input.delivery, "processed", "Review recorded", "run-id");
    assert.equal(intake.accept(input).requeued, false);
    assert.equal(intake.get(input.delivery).runId, "run-id");
  } finally {
    db.close();
  }
});

test("webhook review outcomes distinguish skips and unfinished GitHub writes", () => {
  const skipped = reviewDeliveryResult({
    state: "skipped",
    reason: "No affected consumers.",
  });
  assert.equal(skipped.status, "ignored");
  assert.equal(skipped.detail, "No affected consumers.");
  const recorded = reviewDeliveryResult({
    state: "commented",
    verdict: "Break verified",
    runId: "run-id",
    writes: { comment: "done", check: "retry", issue: undefined },
  });
  assert.equal(recorded.runId, "run-id");
  assert.match(recorded.detail, /Break verified.*check: retry/);
  assert.doesNotMatch(recorded.detail, /undefined/);
  const pending = reviewDeliveryResult({
    state: "pending",
    reason: "Waiting for GitHub.",
    runId: "queued-run",
    writes: { comment: "retry", check: "done" },
  });
  assert.equal(pending.runId, "queued-run");
  assert.match(pending.detail, /Waiting for GitHub.*comment: retry/);
});

test("repository history includes reviews and webhook runs outside the recent ledger", () => {
  const db = new DatabaseSync(":memory:");
  const runs = createReplay(db, "http://127.0.0.1:1");
  try {
    runs.attach({ id: "review", repo, origin: "review", status: "No break" });
    runs.attach({
      id: "webhook",
      trigger: { repo, delivery: "scope-test", event: "push" },
      origin: "sandbox",
      status: "No break",
    });
    for (let index = 0; index < 48; index++)
      runs.attach({
        id: `fixture-${index}`,
        origin: "sandbox",
        status: "No break",
      });
    assert.ok(runs.list().every(({ id }) => id.startsWith("fixture-")));
    assert.deepEqual(
      runs.list(repo).map(({ id }) => id),
      ["webhook", "review"],
    );
    assert.deepEqual(runs.list("acme/empty"), []);
  } finally {
    db.close();
  }
});

test("webhook replay admission preserves identity at capacity and across restart", async () => {
  const database = new DatabaseSync(":memory:");
  const reopened = new DatabaseSync(":memory:");
  const resolver = createProviderResolver({
    bases: { shipment: "http://127.0.0.1:1", ledger: "http://127.0.0.1:1" },
  });
  resolver.readSpec = async (_provider, _side, _scenario, signal) => {
    await sleep(60_000, undefined, { signal, ref: false });
    throw new Error("The test should stop the replay first.");
  };
  const replay = createReplay(database, { resolver });
  const trigger = { delivery: "queued-release", repo, event: "release" };
  const start = () =>
    replay.start("removed", undefined, "webhook", { trigger });
  const active = Array.from({ length: 4 }, () => replay.start("removed"));
  assert.ok(active.every(Boolean));
  assert.equal(start(), undefined);
  assert.equal(replay.fromDelivery(trigger.delivery), undefined);

  const accepted = await new Promise((resolve) => {
    const unsubscribe = replay.onCapacity(() => {
      unsubscribe();
      resolve(start());
    });
    assert.equal(replay.stop(active[0].id), true);
  });
  assert.equal(replay.fromDelivery(trigger.delivery)?.id, accepted.id);
  assert.equal(start()?.id, accepted.id);

  // Copy the committed row before the old process reaches its next stage.
  createReplay(reopened, { resolver });
  const row = database
    .prepare("SELECT id, data FROM runs WHERE id = ?")
    .get(accepted.id);
  reopened
    .prepare("INSERT INTO runs (id, data) VALUES (?, ?)")
    .run(row.id, row.data);
  const recovered = createReplay(reopened, { resolver });
  recovered.resumeWebhookRuns();
  assert.equal(recovered.fromDelivery(trigger.delivery)?.id, accepted.id);
  assert.match(
    recovered.get(accepted.id).events.at(-1).message,
    /original webhook run/,
  );
  assert.equal(
    recovered.start("removed", undefined, "webhook", { trigger })?.id,
    accepted.id,
  );

  await Promise.all(
    [
      ...active.slice(1).map(({ id }) => [replay, id]),
      [replay, accepted.id],
      [recovered, accepted.id],
    ].map(
      ([engine, id]) =>
        new Promise((resolve) => {
          const unsubscribe = engine.subscribe(id, (run) => {
            assert.equal(run.status, "Stopped");
            unsubscribe();
            resolve();
          });
          assert.equal(engine.stop(id), true);
        }),
    ),
  );
  database.close();
  reopened.close();
});
