import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createGitHubDelivery } from "../packages/github/delivery.ts";
import {
  createPullReviewer,
  parsePullUrl,
  renderReview,
} from "../packages/github/review.ts";
import { createWriteSupervisor } from "../packages/github/supervisor.ts";

const ref = { owner: "acme", repo: "checkout", number: 7 };
const headSha = "a".repeat(40);

const graph = {
  nodes: [
    { id: "src_consumer_ts", source_file: "src/consumer.ts" },
    { id: "src_client_ts", source_file: "src/client.ts" },
    { id: "src_orders_ts", source_file: "src/orders.ts" },
    { id: "src_unrelated_ts", source_file: "src/unrelated.ts" },
  ],
  links: [
    {
      source: "src_consumer_ts",
      target: "src_client_ts",
      relation: "imports_from",
    },
    {
      source: "src_orders_ts",
      target: "src_client_ts",
      relation: "imports_from",
    },
  ],
};

const evidence = {
  profile: "shipment reader",
  operation: "/shipments/{id}",
  status: "Break verified",
  changes: { removed: ["state"], added: ["status"] },
  checks: [
    {
      name: "legacy consumer",
      previousField: "state",
      currentField: null,
      before: true,
      after: false,
      confirmed: true,
    },
  ],
};

const pull = {
  title: "Move the shipment client",
  html_url: "https://github.com/acme/checkout/pull/7",
  head: { sha: headSha },
  user: { login: "dev" },
};

function fakeGitHub(options = {}) {
  const calls = [];
  const state = {
    comments: [],
    patched: 0,
    posted: 0,
    files: options.files,
    checks: undefined,
  };
  const request = async (url, init = {}) => {
    const method = init.method ?? "GET";
    calls.push(`${method} ${url.replace("https://api.github.com", "")}`);
    if (url.endsWith("/pulls/7"))
      return new Response(JSON.stringify(pull), { status: 200 });
    if (url.includes("/pulls/7/files")) {
      const files = options.files ?? [
        {
          filename: "src/client.ts",
          status: "modified",
          additions: 3,
          deletions: 2,
        },
      ];
      return new Response(JSON.stringify(files), { status: 200 });
    }
    if (url.includes("/issues/7/comments") && method === "GET")
      return new Response(JSON.stringify(state.comments), { status: 200 });
    if (url.includes("/issues/7/comments") && method === "POST") {
      const body = JSON.parse(init.body);
      state.comments.push({
        id: 900 + state.posted,
        body: body.body,
        html_url: `https://github.com/acme/checkout/issues/7#issuecomment-${900 + state.posted}`,
      });
      state.posted += 1;
      return new Response(JSON.stringify(state.comments.at(-1)), {
        status: 201,
      });
    }
    if (url.includes("/check-runs") && method === "POST") {
      const body = JSON.parse(init.body);
      state.checks = [
        { id: 77, body, html_url: "https://github.com/acme/checkout/runs/77" },
      ];
      return new Response(
        JSON.stringify({
          html_url: "https://github.com/acme/checkout/runs/77",
        }),
        { status: 201 },
      );
    }
    if (url.includes("/commits/") && url.includes("/check-runs")) {
      return new Response(JSON.stringify({ check_runs: state.checks ?? [] }), {
        status: 200,
      });
    }
    if (url.includes("/issues/comments/") && method === "PATCH") {
      const id = Number(url.split("/").at(-1));
      const body = JSON.parse(init.body);
      const comment = state.comments.find((entry) => entry.id === id);
      comment.body = body.body;
      state.patched += 1;
      return new Response(JSON.stringify(comment), { status: 200 });
    }
    return new Response("{}", { status: 404 });
  };
  return { request, state, calls };
}

function reviewer(github, extra = {}) {
  return createPullReviewer({
    token: "test-token",
    database: new DatabaseSync(":memory:"),
    request: github.request,
    graph,
    consumers: ["src/consumer.ts"],
    scenario: "removed",
    replay: async () => evidence,
    ...extra,
  });
}

test("pull request URLs are validated", () => {
  assert.deepEqual(parsePullUrl("https://github.com/acme/checkout/pull/7/"), {
    owner: "acme",
    repo: "checkout",
    number: 7,
  });
  assert.deepEqual(parsePullUrl("acme/checkout#7"), {
    owner: "acme",
    repo: "checkout",
    number: 7,
  });
  for (const bad of [
    "http://github.com/acme/checkout/pull/7",
    "https://gitlab.com/acme/checkout/pull/7",
    "https://github.com/acme/checkout/pull/0",
    "https://github.com/acme/checkout/issues/7",
    "acme/checkout#",
  ])
    assert.throws(() => parsePullUrl(bad), Error, bad);
});

test("the review maps the change through the graph and files one comment", async () => {
  const github = fakeGitHub();
  const outcome = await reviewer(github).review(ref);
  assert.equal(outcome.state, "commented");
  assert.equal(outcome.verdict, "Break verified");
  assert.equal(github.state.posted, 1);
  const body = github.state.comments[0].body;
  assert.match(body, /<!-- redpoll:review:acme\/checkout#7 -->/);
  assert.match(body, /src\/consumer\.ts/);
  assert.match(body, /1 hop/);
  assert.match(body, /EXTRACTED/);
  assert.match(body, /removed `state`, added `status`/);
  assert.match(
    body,
    /\| legacy consumer \| `state` \| pass \| fail \| regression \|/,
  );
  assert.match(body, /shipment reader/);
});

test("the verdict is published as a check run on the head SHA", async () => {
  const github = fakeGitHub();
  const outcome = await reviewer(github).review(ref);
  assert.equal(outcome.state, "commented");
  assert.equal(outcome.checkUrl, "https://github.com/acme/checkout/runs/77");
  assert.equal(github.state.checks.length, 1);
  assert.equal(github.state.checks[0].body.name, "redpoll/replay");
  assert.equal(github.state.checks[0].body.conclusion, "failure");
  assert.equal(github.state.checks[0].body.head_sha, headSha);
  assert.match(github.state.checks[0].body.output.summary, /regression/);
});

test("a passing review concludes success", async () => {
  const github = fakeGitHub();
  const outcome = await reviewer(github, {
    replay: async () => ({
      ...evidence,
      status: "No break",
      checks: evidence.checks.map((check) => ({
        ...check,
        after: true,
        confirmed: false,
      })),
    }),
  }).review(ref);
  assert.equal(outcome.verdict, "No break");
  assert.equal(github.state.checks[0].body.conclusion, "success");
});

test("a verified regression files one issue through the delivery adapter", async () => {
  const github = fakeGitHub();
  const issues = [];
  const outcome = await reviewer(github, {
    publishIssue: async (issue) => {
      issues.push(issue);
      return {
        state: "delivered",
        url: "https://github.com/acme/checkout/issues/3",
        number: 3,
        reused: false,
      };
    },
  }).review(ref);
  assert.equal(outcome.verdict, "Break verified");
  assert.equal(outcome.issueUrl, "https://github.com/acme/checkout/issues/3");
  assert.equal(issues.length, 1);
  assert.match(issues[0].title, /Restore state read by shipment reader/);
  assert.match(issues[0].draft, /CONFIRMED regression/);
  assert.match(issues[0].draft, /acme\/checkout\/pull\/7/);
  assert.equal(issues[0].id.length, 16);
});

test("a passing review files nothing", async () => {
  const github = fakeGitHub();
  let filed = 0;
  await reviewer(github, {
    publishIssue: async () => {
      filed += 1;
      return { state: "delivered", url: "u", number: 1 };
    },
    replay: async () => ({
      ...evidence,
      status: "No break",
      checks: evidence.checks.map((check) => ({
        ...check,
        after: true,
        confirmed: false,
      })),
    }),
  }).review(ref);
  assert.equal(filed, 0);
});

test("a repeated review updates its own comment instead of posting another", async () => {
  const github = fakeGitHub();
  const review = reviewer(github);
  await review.review(ref);
  const second = await review.review(ref);
  assert.equal(second.state, "updated");
  assert.equal(github.state.posted, 1);
  assert.equal(
    github.calls.filter(
      (call) => call.startsWith("POST") && call.includes("/issues/7/comments"),
    ).length,
    1,
  );
});

test("a changed head replaces the evidence in the same comment", async () => {
  const github = fakeGitHub();
  const first = reviewer(github);
  await first.review(ref);
  const second = reviewer(github, {
    replay: async () => ({
      ...evidence,
      status: "No break",
      checks: evidence.checks.map((check) => ({
        ...check,
        after: true,
        confirmed: false,
      })),
    }),
  });
  const outcome = await second.review(ref);
  assert.equal(outcome.state, "updated");
  assert.equal(github.state.patched, 1);
  assert.equal(github.state.posted, 1);
  assert.match(github.state.comments[0].body, /holds/);
  assert.match(github.state.comments[0].body, /No break/);
});

test("a pull request that touches nothing registered is skipped without a replay", async () => {
  const github = fakeGitHub({
    files: [
      {
        filename: "src/unrelated.ts",
        status: "modified",
        additions: 1,
        deletions: 1,
      },
    ],
  });
  let replayed = 0;
  const outcome = await reviewer(github, {
    replay: async () => {
      replayed += 1;
      return evidence;
    },
  }).review(ref);
  assert.equal(outcome.state, "skipped");
  assert.equal(replayed, 0);
  assert.equal(github.state.posted, 0);
  assert.ok(!github.calls.some((call) => call.includes("/comments")));
});

test("without a graph a direct consumer change still matches", async () => {
  const github = fakeGitHub({
    files: [
      {
        filename: "src/consumer.ts",
        status: "modified",
        additions: 4,
        deletions: 0,
      },
    ],
  });
  const outcome = await reviewer(github, { graph: undefined }).review(ref);
  assert.equal(outcome.state, "commented");
  assert.match(github.state.comments[0].body, /changed file/);
});

test("the comment stays inside GitHub's size limit", () => {
  const many = Array.from({ length: 900 }, (_, index) => ({
    name: `consumer ${index} with a fairly long name`,
    previousField: "state",
    currentField: null,
    before: true,
    after: false,
    confirmed: true,
  }));
  const body = renderReview(
    { ref, title: "t", author: "dev", headSha, htmlUrl: "u", files: [] },
    [
      {
        file: "src/consumer.ts",
        hops: 0,
        via: "changed file",
        confidence: "EXTRACTED",
      },
    ],
    { ...evidence, checks: many },
  );
  assert.ok(body.length <= 60_000);
  assert.match(body, /\|\n…truncated$/);
});

test("spec and correction evidence reach the review comment", async () => {
  const github = fakeGitHub();
  await reviewer(github, {
    replay: async () => ({
      ...evidence,
      specs: {
        previous: {
          hash: "a".repeat(64),
          source: "fixture",
        },
        current: {
          hash: "b".repeat(64),
          source: "snapshot",
          snapshot: "shipment-shipment-removed-current",
        },
      },
      fix: {
        status: "Fix verified",
        reason:
          "The corrected consumer reads status and passes against the identical current payload.",
        consumer: {
          name: "Corrected shipment consumer",
          expression: "shipment.status",
          source: "fixtures/corrected-consumers.ts:42 · shipment.status",
          revision: "c".repeat(64),
        },
        expected: "in_transit",
      },
    }),
  }).review(ref);
  const body = github.state.comments[0].body;
  assert.match(
    body,
    /Specs: previous `a{12}` \(fixture\) → current `b{12}` \(snapshot `shipment-shipment-removed-current`\)\./,
  );
  assert.match(
    body,
    /Correction \(Corrected shipment consumer\): \*\*Fix verified\*\* — The corrected consumer reads status/,
  );
  assert.match(body, /fixtures\/corrected-consumers\.ts:42/);
});

test("a rejected comment surfaces the failure", async () => {
  const github = fakeGitHub();
  const request = async (url, init = {}) => {
    if (url.includes("/issues/7/comments") && init.method === "POST")
      return new Response("{}", { status: 403 });
    return github.request(url, init);
  };
  await assert.rejects(
    () => reviewer(github, { request }).review(ref),
    /HTTP 403/,
  );
});

function writeClock() {
  const now = 0;
  const timers = [];
  return {
    now: () => now,
    schedule(task, ms) {
      timers.push({ task, at: now + ms, cancelled: false });
      return timers.length - 1;
    },
    cancel(handle) {
      if (timers[handle]) timers[handle].cancelled = true;
    },
  };
}

test("a rejected review comment is supervised and reconciled on retry", async () => {
  const db = new DatabaseSync(":memory:");
  const time = writeClock();
  const supervisor = createWriteSupervisor(db, {
    now: time.now,
    schedule: time.schedule,
    cancel: time.cancel,
    log: () => {},
    alert: () => {},
  });
  const github = fakeGitHub();
  let failOnce = true;
  const request = async (url, init = {}) => {
    if (
      failOnce &&
      init.method === "POST" &&
      url.includes("/issues/7/comments")
    ) {
      failOnce = false;
      return new Response(null, { status: 500 });
    }
    return github.request(url, init);
  };
  const outcome = await reviewer(github, {
    database: db,
    supervisor,
    request,
  }).review(ref);
  assert.equal(outcome.state, "pending");
  const write = supervisor.list().find(({ kind }) => kind === "comment");
  assert.equal(write.kind, "comment");
  assert.equal(write.state, "retry");
  assert.equal(write.attempts, 1);
  const retried = await supervisor.retry(write.fingerprint);
  assert.equal(retried.state, "done");
  assert.equal(github.state.posted, 1);
  assert.equal(supervisor.get(write.fingerprint).attempts, 2);
  assert.equal(
    supervisor.list().find(({ kind }) => kind === "check").state,
    "done",
  );
});

test("a missing check-run receipt is supervised and retried", async () => {
  const db = new DatabaseSync(":memory:");
  const time = writeClock();
  const supervisor = createWriteSupervisor(db, {
    now: time.now,
    schedule: time.schedule,
    cancel: time.cancel,
    log: () => {},
    alert: () => {},
  });
  const github = fakeGitHub();
  let remainingFailures = 1;
  const request = async (url, init = {}) => {
    if (
      remainingFailures > 0 &&
      init.method === "POST" &&
      url.endsWith("/check-runs")
    ) {
      remainingFailures -= 1;
      return new Response(null, { status: 500 });
    }
    return github.request(url, init);
  };
  const outcome = await reviewer(github, {
    database: db,
    supervisor,
    request,
  }).review(ref);
  assert.equal(outcome.state, "commented");
  assert.equal(outcome.checkUrl, undefined);
  const write = supervisor.list().find(({ kind }) => kind === "check");
  assert.equal(write.state, "retry");
  assert.equal(write.attempts, 1);
  assert.equal((await supervisor.retry(write.fingerprint)).state, "done");
  assert.equal(github.state.checks.length, 1);
});

test("a permanent check-run rejection terminates without eight retries", async () => {
  const db = new DatabaseSync(":memory:");
  const time = writeClock();
  const supervisor = createWriteSupervisor(db, {
    now: time.now,
    schedule: time.schedule,
    cancel: time.cancel,
    log: () => {},
    alert: () => {},
  });
  const github = fakeGitHub();
  const request = async (url, init = {}) => {
    if (init.method === "POST" && url.endsWith("/check-runs"))
      return new Response(null, { status: 403 });
    return github.request(url, init);
  };
  try {
    const outcome = await reviewer(github, {
      database: db,
      supervisor,
      request,
    }).review(ref);
    assert.equal(outcome.state, "commented");
    assert.equal(outcome.checkUrl, undefined);
    const check = supervisor.list().find(({ kind }) => kind === "check");
    assert.equal(check.state, "terminal");
    assert.equal(check.attempts, 1);
    assert.match(check.detail, /HTTP 403/);
  } finally {
    supervisor.close();
    db.close();
  }
});

test("a missing check run on PATCH is terminal on the first attempt", async () => {
  const db = new DatabaseSync(":memory:");
  const time = writeClock();
  const supervisor = createWriteSupervisor(db, {
    now: time.now,
    schedule: time.schedule,
    cancel: time.cancel,
    log: () => {},
    alert: () => {},
  });
  const github = fakeGitHub();
  github.state.checks = [
    {
      id: 77,
      body: {},
      html_url: "https://github.com/acme/checkout/runs/77",
    },
  ];
  const request = async (url, init = {}) => {
    if (init.method === "PATCH" && url.includes("/check-runs/77"))
      return new Response(null, { status: 404 });
    return github.request(url, init);
  };
  try {
    await reviewer(github, { database: db, supervisor, request }).review(ref);
    const check = supervisor.list().find(({ kind }) => kind === "check");
    assert.equal(check.state, "terminal");
    assert.equal(check.attempts, 1);
    assert.match(check.detail, /HTTP 404/);
  } finally {
    supervisor.close();
    db.close();
  }
});

test("a deleted saved comment is replaced instead of retried forever", async () => {
  const db = new DatabaseSync(":memory:");
  const time = writeClock();
  const supervisor = createWriteSupervisor(db, {
    now: time.now,
    schedule: time.schedule,
    cancel: time.cancel,
    log: () => {},
    alert: () => {},
  });
  const github = fakeGitHub();
  reviewer(github, { database: db, supervisor });
  db.prepare(
    "INSERT INTO review_comments (repo, number, comment_id, url, fingerprint) VALUES (?, ?, ?, ?, ?)",
  ).run(
    "acme/checkout",
    7,
    555,
    "https://github.com/acme/checkout/issues/7#issuecomment-555",
    "stale-fingerprint",
  );
  const request = async (url, init = {}) => {
    if (init.method === "PATCH" && url.includes("/issues/comments/555"))
      return new Response(null, { status: 404 });
    return github.request(url, init);
  };
  try {
    const outcome = await reviewer(github, {
      database: db,
      supervisor,
      request,
    }).review(ref);
    assert.equal(outcome.state, "commented");
    assert.equal(github.state.posted, 1);
    assert.equal(github.state.patched, 0);
    const row = db
      .prepare(
        "SELECT comment_id FROM review_comments WHERE repo = ? AND number = ?",
      )
      .get("acme/checkout", 7);
    assert.equal(row.comment_id, 900);
    const write = supervisor.list().find(({ kind }) => kind === "comment");
    assert.equal(write.state, "done");
    assert.equal(write.attempts, 1);
  } finally {
    supervisor.close();
    db.close();
  }
});

test("an interrupted review recovers its comment, check and verified issue together", async () => {
  const database = new DatabaseSync(":memory:");
  const github = fakeGitHub();
  const settings = {
    repo: "acme/checkout",
    token: "test-token",
    mode: "manual",
  };
  const issueUrl = "https://github.com/acme/checkout/issues/12";
  let outage = true;
  let issueCount = 0;
  const request = async (url, init = {}) => {
    const issues = new URL(url).pathname.endsWith("/issues");
    if (outage && (issues || init.method === "POST"))
      return new Response(null, { status: 503 });
    if (issues) {
      if (init.method !== "POST") return Response.json([]);
      issueCount++;
      return Response.json({ number: 12, html_url: issueUrl }, { status: 201 });
    }
    return github.request(url, init);
  };
  function configure() {
    const time = writeClock();
    const supervisor = createWriteSupervisor(database, {
      now: time.now,
      schedule: time.schedule,
      cancel: time.cancel,
      log: () => {},
      alert: () => {},
    });
    const delivery = createGitHubDelivery(
      database,
      settings,
      request,
      supervisor,
    );
    const review = reviewer(github, {
      database,
      request,
      supervisor,
      issueIntent: delivery.intent,
    });
    return { supervisor, review };
  }
  const first = configure();
  assert.equal((await first.review.review(ref)).state, "pending");
  const writes = first.supervisor.list();
  assert.deepEqual(writes.map(({ kind }) => kind).sort(), [
    "check",
    "comment",
    "issue",
  ]);
  assert.ok(writes.every(({ state }) => state === "retry"));
  first.supervisor.close();

  outage = false;
  const restarted = configure();
  await restarted.supervisor.resume();
  const results = await Promise.all(
    writes.map(({ fingerprint }) => restarted.supervisor.retry(fingerprint)),
  );
  assert.deepEqual(
    results.map(({ state }) => state),
    ["done", "done", "done"],
  );
  assert.equal(github.state.posted, 1);
  assert.equal(github.state.checks.length, 1);
  assert.equal(issueCount, 1);
  restarted.supervisor.close();
  database.close();
});

test("Stop between read-back and write prevents all three GitHub mutations", async () => {
  const database = new DatabaseSync(":memory:");
  const github = fakeGitHub();
  const supervisor = createWriteSupervisor(database, { log: () => {} });
  const ready = Promise.withResolvers();
  const release = Promise.withResolvers();
  let lookups = 0;
  let mutations = 0;
  const request = async (url, init = {}) => {
    if (init.method === "POST" || init.method === "PATCH") mutations++;
    const path = new URL(url).pathname;
    if (
      path.endsWith("/issues") ||
      path.endsWith("/comments") ||
      path.endsWith("/check-runs")
    ) {
      if (++lookups === 3) ready.resolve();
      await release.promise;
      return Response.json(
        path.endsWith("/check-runs") ? { check_runs: [] } : [],
      );
    }
    return github.request(url, init);
  };
  const issue = createGitHubDelivery(
    database,
    { repo: "acme/checkout", token: "mock", mode: "manual" },
    request,
    supervisor,
  );
  try {
    const review = reviewer(github, {
      database,
      supervisor,
      request,
      issueIntent: issue.intent,
    });
    const result = review.review(ref);
    assert.equal(review.activity()[0].stage, "Reading pull request");
    await ready.promise;
    assert.equal(review.activity()[0].stage, "Delivering GitHub actions");
    supervisor.pause(true);
    release.resolve();
    assert.equal((await result).state, "pending");
    assert.deepEqual(review.activity(), []);
    assert.equal(mutations, 0);
    assert.deepEqual(
      supervisor.list().map(({ state }) => state),
      ["queued", "queued", "queued"],
    );
  } finally {
    supervisor.close();
    database.close();
  }
});
