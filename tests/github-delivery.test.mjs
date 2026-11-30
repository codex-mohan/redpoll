import assert from "node:assert/strict";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createReplay } from "../apps/runtime/replay.ts";
import { createProvider } from "../fixtures/provider.ts";
import {
  createGitHubDelivery,
  githubConfig,
} from "../packages/github/delivery.ts";
import { createWriteSupervisor } from "../packages/github/supervisor.ts";

const settings = {
  repo: "team/sandbox",
  token: "fake-test-token",
  mode: "manual",
};
const issue = {
  id: "aabbccddeeff0011",
  title: "Verified break",
  draft: "Before pass, after fail.",
};
const url = "https://github.com/team/sandbox/issues/108";
const marker = "<!-- redpoll:aabbccddeeff0011 -->";
const remote = { number: 108, html_url: url, body: marker };

test("one create across concurrent calls and adapter restart", async () => {
  const db = new DatabaseSync(":memory:");
  let creates = 0;
  const transport = async (endpoint, options) => {
    assert.match(
      endpoint,
      /^https:\/\/api\.github\.com\/repos\/team\/sandbox\/issues/,
    );
    assert.equal(options.redirect, "error");
    if (options.method !== "POST") return Response.json([]);
    creates++;
    assert.match(JSON.parse(options.body).body, /redpoll:aabbccddeeff0011/);
    return Response.json(remote, { status: 201 });
  };
  const adapter = createGitHubDelivery(db, settings, transport);
  const results = await Promise.all([
    adapter.publish(issue),
    adapter.publish(issue),
  ]);
  assert.equal(results[0].url, url);
  assert.deepEqual(results[0], results[1]);
  const restart = createGitHubDelivery(db, settings, transport);
  assert.equal((await restart.publish(issue)).reused, true);
  assert.equal(creates, 1);
  db.close();
});

test("ambiguous create reconciles without another POST", async () => {
  const db = new DatabaseSync(":memory:");
  let creates = 0;
  let visible = false;
  const transport = async (_endpoint, options) => {
    if (options.method === "POST") {
      creates++;
      throw new Error("Lost connection after server accepted write");
    }
    return Response.json(visible ? [remote] : []);
  };
  assert.equal(
    (await createGitHubDelivery(db, settings, transport).publish(issue)).state,
    "pending",
  );
  assert.equal(
    (await createGitHubDelivery(db, settings, transport).publish(issue)).state,
    "pending",
  );
  visible = true;
  assert.deepEqual(
    await createGitHubDelivery(db, settings, transport).publish(issue),
    {
      state: "delivered",
      url,
      number: 108,
      reused: true,
    },
  );
  assert.equal(creates, 1);
  db.close();
});

test("a 503 issue create really posts again after an empty marker lookup", async () => {
  const db = new DatabaseSync(":memory:");
  const supervisor = createWriteSupervisor(db, {
    log: () => {},
    alert: () => {},
  });
  let posts = 0;
  const transport = async (_endpoint, options) => {
    if (options.method !== "POST") return Response.json([]);
    posts += 1;
    return posts === 1
      ? new Response(null, { status: 503 })
      : Response.json(remote, { status: 201 });
  };
  const adapter = createGitHubDelivery(db, settings, transport, supervisor);
  try {
    const first = await supervisor.enqueue({
      ...adapter.intent(issue),
      force: true,
    });
    assert.equal(first.state, "retry");
    assert.equal(posts, 1);
    const retried = await supervisor.retry(`issue:team/sandbox:${issue.id}`);
    assert.equal(retried.state, "done");
    assert.equal(posts, 2);
    assert.deepEqual(retried.value, { url, number: 108, reused: false });
    assert.equal((await adapter.publish(issue)).state, "delivered");
    assert.equal(posts, 2);
  } finally {
    supervisor.close();
    db.close();
  }
});

test("an accepted issue whose response was lost reconciles by marker", async () => {
  const db = new DatabaseSync(":memory:");
  const supervisor = createWriteSupervisor(db, {
    log: () => {},
    alert: () => {},
  });
  let posts = 0;
  let accepted = false;
  const transport = async (_endpoint, options) => {
    if (options.method !== "POST")
      return Response.json(accepted ? [remote] : []);
    posts += 1;
    accepted = true;
    throw new Error("connection lost after GitHub accepted the issue");
  };
  const adapter = createGitHubDelivery(db, settings, transport, supervisor);
  try {
    const first = await supervisor.enqueue({
      ...adapter.intent(issue),
      force: true,
    });
    assert.equal(first.state, "retry");
    const retried = await supervisor.retry(`issue:team/sandbox:${issue.id}`);
    assert.equal(retried.state, "done");
    assert.deepEqual(retried.value, { url, number: 108, reused: true });
    assert.equal(posts, 1);
  } finally {
    supervisor.close();
    db.close();
  }
});

test("explicit GitHub rejection can be retried", async () => {
  const db = new DatabaseSync(":memory:");
  let creates = 0;
  const adapter = createGitHubDelivery(
    db,
    settings,
    async (_endpoint, options) => {
      if (options.method !== "POST") return Response.json([]);
      creates++;
      return creates === 1
        ? new Response(null, { status: 403 })
        : Response.json(remote, { status: 201 });
    },
  );
  await assert.rejects(adapter.publish(issue), /HTTP 403/);
  assert.equal((await adapter.publish(issue)).state, "delivered");
  assert.equal(creates, 2);
  assert.equal(githubConfig({}), undefined);
  assert.throws(
    () => githubConfig({ REDPOLL_GITHUB_MODE: "auto" }),
    /REDPOLL_GITHUB_REPO/,
  );
  db.close();
});

test("automatic delivery runs only after a verified break and saves its receipt", async () => {
  const db = new DatabaseSync(":memory:");
  const provider = createProvider().listen(0, "127.0.0.1");
  await once(provider, "listening");
  let creates = 0;
  const adapter = createGitHubDelivery(
    db,
    settings,
    async (_endpoint, options) => {
      if (options.method !== "POST") return Response.json([]);
      creates++;
      return Response.json(remote, { status: 201 });
    },
  );
  const replay = createReplay(
    db,
    `http://127.0.0.1:${provider.address().port}`,
    {
      adapter,
      mode: "auto",
    },
  );
  async function finish(scenario) {
    const { id } = replay.start(scenario);
    for (let attempt = 0; attempt < 100; attempt++) {
      const run = replay.get(id);
      if (run.status !== "Running" && !run.publishing) return run;
      await delay(20);
    }
    assert.fail("Run did not finish.");
  }
  try {
    const passing = await finish("handled");
    assert.equal(passing.status, "No break");
    assert.equal(creates, 0);
    const verified = await finish("removed");
    assert.equal(verified.status, "Break verified");
    assert.equal(verified.delivery.url, url);
    assert.match(verified.events.at(-1).message, /GitHub issue receipt/);
    assert.equal((await finish("removed")).delivery.reused, true);
    assert.equal(creates, 1);
  } finally {
    const closed = once(provider, "close");
    provider.close();
    await closed;
    db.close();
  }
});

test("blank environment values are treated as unset", () => {
  assert.equal(
    githubConfig({
      REDPOLL_GITHUB_REPO: "",
      REDPOLL_GITHUB_TOKEN: "",
      REDPOLL_GITHUB_MODE: "",
    }),
    undefined,
  );
  assert.equal(githubConfig({ REDPOLL_GITHUB_MODE: "  " }), undefined);
});
