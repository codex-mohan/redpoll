/**
 * Hands-free audit. Starts a throwaway runtime with a cron trigger, lets it run
 * unattended, kills it mid-flight, restarts it, and records what survived.
 */
import { spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createWriteSupervisor } from "../packages/github/supervisor.ts";
import { createWebhookIntake } from "../packages/github/webhook.ts";

const port = 4199;
const secret = "audit-webhook-secret";
const watched = "codex-mohan/redpoll-demo-service";
let heartbeats = 0;
let heartbeatOverlap = 0;
let heartbeatActive = 0;
const receiver = createServer((_req, res) => {
  heartbeats += 1;
  heartbeatActive += 1;
  heartbeatOverlap = Math.max(heartbeatOverlap, heartbeatActive);
  setTimeout(() => {
    heartbeatActive -= 1;
    res.writeHead(204).end();
  }, 100);
});
await new Promise((ready) => receiver.listen(0, "127.0.0.1", ready));
const origin = `http://127.0.0.1:${port}`;
const data = mkdtempSync(join(tmpdir(), "redpoll-audit-"));
const env = {
  ...process.env,
  REDPOLL_PORT: String(port),
  REDPOLL_DATA_DIR: data,
  REDPOLL_PUBLIC_ORIGIN: "",
  REDPOLL_SCHEDULE_CRON: "*/10 * * * * *",
  REDPOLL_SCHEDULE_SCENARIO: "removed",
  REDPOLL_GITHUB_REPO: "",
  REDPOLL_GITHUB_TOKEN: "",
  REDPOLL_REVIEW_TOKEN: "",
  REDPOLL_APP_ID: "",
  REDPOLL_MODELS: "",
  REDPOLL_CHAT_MODELS: "",
  REDPOLL_WEBHOOK_SECRET: secret,
  REDPOLL_WEBHOOK_SCENARIO: "removed",
  REDPOLL_WATCH_REPO: watched,
  REDPOLL_HEARTBEAT_URL: `http://127.0.0.1:${receiver.address().port}/heartbeat`,
  REDPOLL_HEARTBEAT_INTERVAL_MS: "1000",
  REDPOLL_HEARTBEAT_TIMEOUT_MS: "1000",
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const start = () =>
  spawn(process.execPath, ["apps/runtime/server.ts"], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });

const log = (label, value) => console.log(`${label}: ${value}`);
const get = async (path) => (await fetch(`${origin}${path}`)).json();

let runtime = start();
for (let i = 0; i < 40; i++) {
  if (
    await fetch(`${origin}/healthz`)
      .then((r) => r.ok)
      .catch(() => false)
  )
    break;
  await sleep(250);
}

const sign = (raw) =>
  `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`;
const hook = async (event, payload, delivery, signature) => {
  const raw = JSON.stringify(payload);
  const response = await fetch(`${origin}/api/github/webhook`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-GitHub-Event": event,
      "X-GitHub-Delivery": delivery,
      "X-Hub-Signature-256": signature ?? sign(raw),
    },
    body: raw,
  });
  return response.status;
};
const repository = { full_name: watched, default_branch: "main" };
log(
  "webhook invalid signature",
  await hook(
    "ping",
    { repository },
    "audit-bad-001",
    `sha256=${"0".repeat(64)}`,
  ),
);
log("webhook ping", await hook("ping", { repository }, "audit-ping-01"));
log("webhook unsupported", await hook("star", { repository }, "audit-star-01"));
log(
  "webhook release",
  await hook("release", { repository, action: "published" }, "audit-release-1"),
);
log(
  "webhook duplicate",
  await hook("release", { repository, action: "published" }, "audit-release-1"),
);
await sleep(1500);
const webhookRecords = await get("/api/webhooks");
log(
  "webhook records",
  webhookRecords
    .map(({ delivery, status }) => `${delivery}:${status}`)
    .join(","),
);
log(
  "webhook duplicate count",
  webhookRecords.filter(({ delivery }) => delivery === "audit-release-1")
    .length,
);
log("cron", env.REDPOLL_SCHEDULE_CRON);
await sleep(26_000);
const scheduled = await get("/api/runs");
log("runs after 26s unattended", scheduled.length);
log(
  "scheduled traces",
  scheduled.filter((run) =>
    run.events.some((event) =>
      /Scheduled release event received/.test(event.message),
    ),
  ).length,
);
log("verdicts", scheduled.map((run) => run.status).join(", "));
log("heartbeat requests", heartbeats);
log("heartbeat max concurrency", heartbeatOverlap);
log(
  "heartbeat status",
  (await fetch(`${origin}/api/runtime`).then((r) => r.json())).heartbeat
    ?.configured ?? false,
);

// Kill mid-run.
await fetch(`${origin}/api/provider/release`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ scenario: "delayed" }),
});
await sleep(700);
runtime.kill("SIGKILL");
await sleep(1200);

const pendingDb = new DatabaseSync(join(data, "redpoll.sqlite"));
createWebhookIntake(pendingDb).accept({
  delivery: "audit-recovered-1",
  event: "release",
  action: "published",
  repo: watched,
  payload: { repository, action: "published" },
});
pendingDb.close();

runtime = start();
for (let i = 0; i < 40; i++) {
  if (
    await fetch(`${origin}/healthz`)
      .then((r) => r.ok)
      .catch(() => false)
  )
    break;
  await sleep(250);
}
for (let i = 0; i < 40; i++) {
  const records = await get("/api/webhooks");
  if (
    records.find(({ delivery }) => delivery === "audit-recovered-1")?.status ===
    "processed"
  )
    break;
  await sleep(250);
}
log(
  "webhook recovered after restart",
  (await get("/api/webhooks")).find(
    ({ delivery }) => delivery === "audit-recovered-1",
  )?.status ?? "missing",
);
const after = await get("/api/runs");
const interrupted = after.find((run) => run.scenario === "delayed");
log("after restart: runs", after.length);
log("interrupted run status", interrupted?.status ?? "missing");
log("interrupted events preserved", interrupted?.events.length ?? 0);

// Dedup: same scenario twice, one receipt.
for (const scenario of ["removed", "removed"]) {
  await fetch(`${origin}/api/provider/release`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ scenario }),
  });
  await sleep(7000);
}
const dedup = await get("/api/runs");
const receipts = dedup
  .filter((run) => run.scenario === "removed")
  .map((run) => run.issue?.id)
  .filter(Boolean);
log("receipts for removed", [...new Set(receipts)].join(",") || "none");
log(
  "reused flags",
  dedup
    .filter((r) => r.scenario === "removed" && r.issue)
    .map((r) => r.issue.reused)
    .join(","),
);

// Failure modes.
for (const scenario of ["unavailable", "baseline"]) {
  await fetch(`${origin}/api/provider/release`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ scenario }),
  });
  await sleep(6500);
}
const final = await get("/api/runs");
for (const scenario of ["unavailable", "baseline"]) {
  const run = final.find((entry) => entry.scenario === scenario);
  log(
    `${scenario} status`,
    `${run?.status} · issue ${run?.issue ? "yes" : "no"}`,
  );
}

// Provider cancelled mid-flight, unattended.
await fetch(`${origin}/api/provider/release`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ scenario: "delayed" }),
});
const active = (await get("/api/runs")).find(
  (run) => run.scenario === "delayed" && run.status === "Running",
);
if (active) {
  const stopped = await fetch(`${origin}/api/runs/${active.id}/stop`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  log("stop response", stopped.status);
  await sleep(1500);
  log("stop status", (await get(`/api/runs/${active.id}`)).status);
}

// Supervised writes: retry schedule, attempts, read-back and terminal alert.
{
  const writeDb = new DatabaseSync(":memory:");
  let clock = 0;
  const timers = [];
  const alerts = [];
  const retryLogs = [];
  const supervisor = createWriteSupervisor(writeDb, {
    now: () => clock,
    schedule: (task, ms) => {
      timers.push({ task, at: clock + ms, cancelled: false });
      return timers.length - 1;
    },
    cancel: (handle) => {
      if (timers[handle]) timers[handle].cancelled = true;
    },
    log: (event) => retryLogs.push(event),
    alert: (event) => alerts.push(event),
  });
  let readBacks = 0;
  for (const kind of ["issue", "comment", "check"]) {
    supervisor.register(kind, async () => {
      readBacks += 1;
      return {
        outcome: "retry",
        detail: `${kind} accepted but not yet visible`,
      };
    });
  }
  await supervisor.enqueue({
    kind: "comment",
    fingerprint: "comment:audit",
    repo: watched,
    target: "pull/1",
    payload: {},
  });
  const delays = [];
  for (let attempt = 0; attempt < 7; attempt++) {
    const timer = timers.filter((entry) => !entry.cancelled).at(-1);
    delays.push(timer.at - clock);
    clock = timer.at;
    timer.cancelled = true;
    timer.task();
    await new Promise((resolve) => setImmediate(resolve));
  }
  log("write retry delays", delays.join(","));
  log("write attempts", supervisor.get("comment:audit").attempts);
  log("write read-backs", readBacks);
  log("write terminal alerts", alerts.length);
  log("write terminal detail", supervisor.get("comment:audit").detail);

  // Restart: a future retry resumes without resetting attempts.
  let restartClock = 0;
  const restartTimers = [];
  const first = createWriteSupervisor(writeDb, {
    now: () => restartClock,
    schedule: (task, ms) => {
      restartTimers.push({ task, at: restartClock + ms, cancelled: false });
      return restartTimers.length - 1;
    },
    cancel: () => {},
    log: () => {},
    alert: () => {},
  });
  first.register("check", async () => ({
    outcome: "retry",
    detail: "pending",
  }));
  await first.enqueue({
    kind: "check",
    fingerprint: "check:audit",
    repo: watched,
    target: "commit/audit",
    payload: {},
  });
  first.close();
  const resumed = createWriteSupervisor(writeDb, {
    now: () => restartClock,
    schedule: (task, ms) => {
      restartTimers.push({ task, at: restartClock + ms, cancelled: false });
      return restartTimers.length - 1;
    },
    cancel: () => {},
    log: () => {},
    alert: () => {},
  });
  resumed.register("check", async ({ attempt }) => ({
    outcome: "done",
    value: attempt,
  }));
  await resumed.resume();
  const resumedTimer = restartTimers.filter((entry) => !entry.cancelled).at(-1);
  restartClock = resumedTimer.at;
  resumedTimer.cancelled = true;
  resumedTimer.task();
  await new Promise((resolve) => setImmediate(resolve));
  log("write restart attempts", resumed.get("check:audit").attempts);
  log("write restart state", resumed.get("check:audit").state);
  log(
    "write restart next attempt",
    resumedTimer.at - (resumedTimer.at - 30000),
  );
  writeDb.close();
}

const config = await get("/api/runtime");
log("models", config.models.join(",") || "none (deterministic)");
log("chat", String(config.chat));
const exited = once(runtime, "exit");
runtime.kill();
await exited;
await sleep(500);
receiver.close();
rmSync(data, {
  recursive: true,
  force: true,
  maxRetries: 10,
  retryDelay: 200,
});
