import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import {
  isOperationKey,
  isProviderId,
  operationFor,
  providers as providerCatalog,
} from "../../fixtures/catalog.ts";
import { createProvider } from "../../fixtures/provider.ts";
import { createProviderResolver } from "../../fixtures/resolver.ts";
import { isScenario, scenarios } from "../../fixtures/scenarios.ts";
import { parseDeclaredProfile } from "../../packages/contracts/profile.ts";
import { createRedactor, redact } from "../../packages/contracts/redact.ts";
import { parseSnapshotSources } from "../../packages/contracts/snapshot.ts";
import { createAppClient, readAppAuth } from "../../packages/github/app.ts";
import {
  createGitHubDelivery,
  githubConfig,
} from "../../packages/github/delivery.ts";
import {
  createPullReviewer,
  parsePullUrl,
} from "../../packages/github/review.ts";
import { createWriteSupervisor } from "../../packages/github/supervisor.ts";
import {
  createWebhookIntake,
  readRawBody,
  reviewDeliveryResult,
  verifyWebhookSignature,
} from "../../packages/github/webhook.ts";
import {
  createChatResponder,
  type ProjectContext,
} from "../../packages/planner/chat.ts";
import {
  createRankers,
  modelRoutes,
  resolveModels,
} from "../../packages/planner/mastra.ts";
import { createPlanner, plannerConfig } from "../../packages/planner/plan.ts";
import { createRepoReader } from "../../packages/planner/repo.ts";
import { loadGraph } from "../../packages/review/graph.ts";
import { issueReceipt } from "../web/receipt.ts";
import { credentialConflict, reviewConfig } from "./config.ts";
import { demoOrigin, demoSessions } from "./demo-session.ts";
import { createHeartbeat, heartbeatConfig } from "./heartbeat.ts";
import { createReplay, type Run } from "./replay.ts";
import { replayReview } from "./review-run.ts";
import { createWatch } from "./watch.ts";
import { cronSchedule, startTriggers } from "./workflow.ts";
import { createWorkflowControl } from "./workflow-control.ts";

const loopback = "127.0.0.1";
const publicOrigin = demoOrigin(process.env.REDPOLL_PUBLIC_ORIGIN);
const host = publicOrigin ? "0.0.0.0" : loopback;
const port = Number(process.env.REDPOLL_PORT ?? 4173);
if (!Number.isInteger(port) || port < 0 || port > 65535)
  throw new Error("REDPOLL_PORT must be between 0 and 65535.");
if (credentialConflict(process.env, Boolean(publicOrigin))) {
  throw new Error(
    "The public fixture demo cannot use GitHub or model credentials.",
  );
}
const webhookSecret = publicOrigin
  ? undefined
  : process.env.REDPOLL_WEBHOOK_SECRET?.trim() || undefined;
const webhookScenarioRaw =
  process.env.REDPOLL_WEBHOOK_SCENARIO?.trim() || "removed";
if (!isScenario(webhookScenarioRaw))
  throw new Error(
    "REDPOLL_WEBHOOK_SCENARIO must name a bundled provider scenario.",
  );
const webhookScenario = webhookScenarioRaw;
const heartbeatSettings = publicOrigin
  ? undefined
  : heartbeatConfig(process.env);
const devReload =
  !publicOrigin && process.env.REDPOLL_DEV_RELOAD?.trim() === "1";
const devGeneration =
  process.env.REDPOLL_DEV_GENERATION?.trim() || String(Date.now());
const data = resolve(process.env.REDPOLL_DATA_DIR ?? ".redpoll");
mkdirSync(data, { recursive: true });
const db = new DatabaseSync(join(data, "redpoll.sqlite"));
db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;");
const writes = createWriteSupervisor(db);
const workflowControl = publicOrigin ? undefined : createWorkflowControl(db);
const workflowPaused = () => workflowControl?.paused() ?? false;
const webhooks = createWebhookIntake(db);
const appAuth = readAppAuth(process.env);
const appClient = appAuth ? createAppClient(appAuth) : undefined;
const appRepo = process.env.REDPOLL_GITHUB_REPO?.trim().toLowerCase();
const appTokenFor = (repo: string) => () => {
  const [owner, name] = repo.split("/");
  if (!owner || !name || !appClient)
    throw new Error("No GitHub App installed.");
  return appClient.tokenForRepo(owner, name).then(({ token }) => token);
};
const settings = githubConfig(
  process.env,
  appClient && appRepo ? appTokenFor(appRepo) : undefined,
);
const github = settings && {
  adapter: createGitHubDelivery(db, settings, fetch, writes),
  mode: settings.mode,
};
const routes = modelRoutes(process.env);
const compatible = plannerConfig(process.env);
if (routes.length && compatible) {
  throw new Error(
    "Choose REDPOLL_MODELS or the legacy compatible endpoint configuration.",
  );
}
const rankers = routes.length ? createRankers(process.env) : [];
const planner = createPlanner(compatible, fetch, rankers);
const probePlanner = createPlanner(undefined, fetch, rankers);
let probing = false;
const chatEnabled = process.env.REDPOLL_CHAT?.trim().toLowerCase() !== "off";
// The analyst tolerates latency, so it may run a different (cheaper) route than
// the planner, which has a hard deadline.
const chatRoute = process.env.REDPOLL_CHAT_MODELS?.trim();
const chatModels = chatEnabled
  ? chatRoute
    ? resolveModels({ ...process.env, REDPOLL_MODELS: chatRoute })
    : resolveModels(process.env)
  : [];
const repoReader = createRepoReader(() =>
  watch
    .state()
    .repos.flatMap(({ repo, checkout, checkoutPresent }) =>
      checkoutPresent && checkout ? [{ repo, root: checkout }] : [],
    ),
);
const projectSnapshot = (): ProjectContext => ({
  mode: runtimeConfig.mode,
  models: runtimeConfig.models,
  schedule: runtimeConfig.schedule,
  runs: replay
    .list()
    .slice(0, 20)
    .map((run) => ({
      id: run.id,
      scenario: run.scenario,
      status: run.status,
      at: run.events[0]?.at ?? "",
      issueId: run.issue?.id,
    })),
  repos: watch
    .state()
    .repos.map(
      ({
        repo,
        checkout,
        checkoutPresent,
        consumers,
        profile,
        profilePresent,
        nodes,
        edges,
      }) => ({
        repo,
        checkout,
        checkoutPresent,
        consumers,
        profile,
        profilePresent,
        nodes,
        edges,
        checks: (() => {
          if (!checkoutPresent || !checkout) return null;
          try {
            const file = join(checkout, profile);
            if (!existsSync(file)) return null;
            return parseDeclaredProfile(JSON.parse(readFileSync(file, "utf8")))
              .checks;
          } catch {
            return null;
          }
        })(),
      }),
    ),
});
const respond = createChatResponder(chatModels, {
  tools: process.env.REDPOLL_TOOLS?.trim().toLowerCase() !== "off",
  context: () => ({ project: projectSnapshot(), reader: repoReader }),
});
const chatBudget = new Map<string, number>();
const CHAT_PER_RUN = 10;
const CHAT_PER_SESSION = 30;
function spendChat(key: string, limit: number): boolean {
  const used = chatBudget.get(key) ?? 0;
  if (used >= limit) return false;
  chatBudget.set(key, used + 1);
  if (chatBudget.size > 2000) chatBudget.clear();
  return true;
}
const sandboxes = {
  shipment: createProvider("shipment"),
  ledger: createProvider("ledger"),
};
await Promise.all(
  Object.values(sandboxes).map(
    (sandbox) =>
      new Promise<void>((ready, fail) => {
        sandbox.once("error", fail).listen(0, loopback, ready);
      }),
  ),
);
const bases = {
  shipment: `http://${loopback}:${(sandboxes.shipment.address() as AddressInfo).port}`,
  ledger: `http://${loopback}:${(sandboxes.ledger.address() as AddressInfo).port}`,
};
const resolver = createProviderResolver({
  bases,
  snapshots: parseSnapshotSources(process.env.REDPOLL_SPEC_SOURCES),
});
const replay = createReplay(db, { resolver }, github, planner);

function questionFrom(input: unknown): string | undefined {
  if (!input || typeof input !== "object" || !("question" in input)) return;
  const raw = input.question;
  const question = typeof raw === "string" ? raw.trim() : "";
  return question.length >= 3 && question.length <= 300 ? question : undefined;
}

function chargeChat(runId: string, sessionKey: string): boolean {
  return (
    spendChat(`run:${sessionKey}:${runId}`, CHAT_PER_RUN) &&
    spendChat(`session:${sessionKey}`, CHAT_PER_SESSION)
  );
}

async function streamAnswer(
  res: ServerResponse,
  run: Run,
  conversationId: string,
  question: string,
) {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-store, no-transform",
    "X-Accel-Buffering": "no",
  });
  const controller = new AbortController();
  res.once("close", () => controller.abort());
  const send = (event: unknown) =>
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  const redactor = createRedactor();
  try {
    replay.appendMessage(conversationId, "user", { text: redact(question) });
    for await (const event of respond.stream(
      run,
      question,
      controller.signal,
    )) {
      if (event.type === "text") {
        const text = redactor.push(event.text);
        if (text) send({ type: "text", text });
        continue;
      }
      if (event.type === "done") {
        const tail = redactor.flush();
        if (tail) send({ type: "text", text: tail });
        const { answer, ...rest } = event.answer;
        const safe = { ...rest, answer: redact(answer) };
        send({ type: "done", answer: safe });
        replay.appendMessage(conversationId, "analyst", {
          answer: safe,
          toolCalls: (rest.toolCalls ?? []).map(({ name }) => name),
        });
        continue;
      }
      send(event);
    }
  } catch (error) {
    send({
      type: "error",
      message: error instanceof Error ? error.message : "The analyst failed.",
    });
  }
  res.end();
}
const schedule = publicOrigin ? undefined : cronSchedule(process.env);
const reviewSettings = reviewConfig(
  process.env,
  Boolean(publicOrigin),
  Boolean(appClient),
);
const watch = createWatch({
  database: db,
  dataDir: data,
  defaultGraphPath: fileURLToPath(
    new URL("../../graphify-out/graph.json", import.meta.url),
  ),
  seedRepos: process.env.REDPOLL_WATCH_REPO?.trim() || undefined,
  seedCheckout: process.env.REDPOLL_WATCH_PATH?.trim() || undefined,
});
const reviewScenario = reviewSettings?.scenario ?? "removed";
const reviewer = createPullReviewer({
  token: reviewSettings?.token,
  appToken: appClient
    ? (ref) =>
        appClient.tokenForRepo(ref.owner, ref.repo).then(({ token }) => token)
    : undefined,
  database: db,
  graph: (ref) => loadGraph(watch.graphPathFor(`${ref.owner}/${ref.repo}`)),
  consumers: (ref) => watch.consumersFor(`${ref.owner}/${ref.repo}`),
  scope: (ref) => watch.has(`${ref.owner}/${ref.repo}`),
  scenario: reviewScenario,
  supervisor: writes,
  issueIntent: github?.adapter.intent,
  replay: async (ref, signal) => {
    const name = `${ref.owner}/${ref.repo}`;
    const watched = watch.get(name);
    if (!watched) throw new Error(`${name} is not under watch.`);
    if (!watched.checkout || !watched.checkoutPresent)
      throw new Error(`No checkout for ${name} at ${watched.checkout}.`);
    const profilePath = join(watched.checkout, watched.profile);
    if (!existsSync(profilePath))
      throw new Error(
        `${name} does not declare ${watched.profile}, so there is nothing to replay.`,
      );
    let declared: ReturnType<typeof parseDeclaredProfile>;
    try {
      declared = parseDeclaredProfile(
        JSON.parse(readFileSync(profilePath, "utf8")),
      );
    } catch (error) {
      throw new Error(
        `${watched.profile}: ${error instanceof Error ? error.message : "invalid"}`,
      );
    }
    const outcome = await replayReview({
      id: randomUUID(),
      repo: name,
      declared,
      scenario: reviewScenario,
      resolver,
      signal,
    });
    // The review's verdict now comes from the same pinned, operation-scoped
    // resolver snapshots and correction verification as any other replay, so
    // the ledger and the pull request agree on the evidence.
    replay.attach(outcome.run);
    return {
      runId: outcome.run.id,
      profile: declared.name,
      operation: outcome.report.operation,
      status: outcome.report.status,
      changes: outcome.report.changes,
      checks: outcome.report.checks.map(
        ({
          name: check,
          previousField,
          currentField,
          before,
          after,
          confirmed,
        }) => ({
          name: check,
          previousField,
          currentField,
          before,
          after,
          confirmed,
        }),
      ),
      specs: outcome.run.specs,
      fix: outcome.run.fix,
    };
  },
});
if (workflowPaused()) writes.pause();
else void writes.resume();
const watchedRepos = () => new Set(watch.state().repos.map(({ repo }) => repo));
let shuttingDown = false;
const reviewingDeliveries = new Set<string>();

function dispatchReplayWebhook(
  record: { delivery: string; repo: string },
  event: "release" | "push",
) {
  const run = replay.start(webhookScenario, undefined, "webhook", {
    trigger: { delivery: record.delivery, repo: record.repo, event },
  });
  if (run)
    webhooks.mark(
      record.delivery,
      "processed",
      `Fixture replay: ${webhookScenario}.`,
      run.id,
    );
}

async function dispatchWebhook(record: {
  delivery: string;
  event: string;
  action: string | null;
  repo: string;
  payload: string;
}): Promise<void> {
  if (workflowPaused()) return;
  const signal = workflowControl?.signal();
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(record.payload) as Record<string, unknown>;
  } catch {
    webhooks.mark(record.delivery, "failed", "Invalid stored payload.");
    return;
  }
  if (!watchedRepos().has(record.repo)) {
    webhooks.mark(record.delivery, "ignored", "Repository is not under watch.");
    return;
  }
  try {
    if (record.event === "release" && record.action === "published") {
      dispatchReplayWebhook(record, "release");
      return;
    }
    if (record.event === "push") {
      const repository = payload.repository as
        | { default_branch?: unknown }
        | undefined;
      const branch =
        typeof repository?.default_branch === "string"
          ? repository.default_branch
          : "";
      if (branch && payload.ref === `refs/heads/${branch}`) {
        dispatchReplayWebhook(record, "push");
      } else {
        webhooks.mark(
          record.delivery,
          "ignored",
          "Push is not default branch.",
        );
      }
      return;
    }
    if (record.event === "pull_request") {
      const [owner, name] = record.repo.split("/");
      const pull = payload.pull_request as
        | { number?: unknown; draft?: unknown }
        | undefined;
      const actions = new Set([
        "opened",
        "synchronize",
        "reopened",
        "ready_for_review",
      ]);
      if (
        !owner ||
        !name ||
        !actions.has(record.action ?? "") ||
        pull?.draft === true ||
        typeof pull?.number !== "number"
      ) {
        webhooks.mark(
          record.delivery,
          "ignored",
          "Pull request action is not reviewed.",
        );
        return;
      }
      if (reviewingDeliveries.has(record.delivery)) return;
      reviewingDeliveries.add(record.delivery);
      try {
        const result = reviewDeliveryResult(
          await reviewer.review(
            { owner, repo: name, number: pull.number },
            signal,
          ),
        );
        if (!shuttingDown)
          webhooks.mark(
            record.delivery,
            result.status,
            result.detail,
            result.runId,
          );
      } finally {
        reviewingDeliveries.delete(record.delivery);
        if (signal?.aborted && !shuttingDown && !workflowPaused())
          queueMicrotask(recoverWebhooks);
      }
      return;
    }
    webhooks.mark(record.delivery, "ignored", "Event is not handled.");
  } catch (error) {
    if (!shuttingDown && !signal?.aborted)
      webhooks.mark(
        record.delivery,
        "failed",
        error instanceof Error ? error.message : "Dispatch failed.",
      );
  }
}

function recoverWebhooks(): void {
  if (shuttingDown || !webhookSecret || workflowPaused()) return;
  replay.resumeWebhookRuns();
  for (const record of webhooks.pending()) void dispatchWebhook(record);
}

const stopWebhookDrain = replay.onCapacity(() =>
  queueMicrotask(recoverWebhooks),
);

const runtimeConfig = {
  mode: routes.length ? "mastra" : compatible ? "compatible" : "offline",
  models: compatible ? [compatible.model] : routes.map(({ id }) => id),
  providers: compatible
    ? [{ id: compatible.model, provider: "compatible", kind: "endpoint" }]
    : routes.map(({ id, provider, kind }) => ({ id, provider, kind })),
  schedule: schedule ?? null,
  tools: process.env.REDPOLL_TOOLS?.trim().toLowerCase() !== "off",
  github: settings
    ? {
        repo: settings.repo,
        mode: settings.mode,
        configured: true,
        auth: appClient ? "app" : "token",
      }
    : { configured: false },
  review: {
    configured: Boolean(reviewSettings?.token || appClient),
    mapping: true,
    scenario: reviewScenario,
  },
  retention: 48,
  webhook: {
    configured: Boolean(webhookSecret),
    scenario: webhookScenario,
  },
  heartbeat: heartbeatSettings
    ? {
        configured: true,
        intervalMs: heartbeatSettings.intervalMs,
        timeoutMs: heartbeatSettings.timeoutMs,
      }
    : { configured: false },
  chat: chatEnabled && chatModels.length > 0,
  chatModel: chatModels[0]?.id ?? null,
  dataDir: publicOrigin ? null : data,
  hosted: Boolean(publicOrigin),
  devReload,
};
const pendingWrites = () =>
  writes.list().filter(({ state }) => state !== "done").length;
const heartbeat = heartbeatSettings
  ? createHeartbeat({ config: heartbeatSettings })
  : undefined;
const triggers = schedule
  ? await startTriggers(replay, schedule, workflowPaused)
  : undefined;
if (schedule)
  console.log(
    `Redpoll schedule ${schedule.cron} → ${schedule.scenario} (Mastra workflow)`,
  );
const sessions =
  publicOrigin && demoSessions(db, publicOrigin.protocol === "https:");
const assets = new Map<string, readonly [string, Buffer]>([
  [
    "/",
    [
      "text/html; charset=utf-8",
      readFileSync(new URL("../web/index.html", import.meta.url)),
    ],
  ],
  [
    "/runtime.js",
    [
      "text/javascript; charset=utf-8",
      readFileSync(new URL("../web/dist/runtime.js", import.meta.url)),
    ],
  ],
  [
    "/source/shipment-probes.ts",
    [
      "text/plain; charset=utf-8",
      readFileSync(
        new URL("../../fixtures/shipment-probes.ts", import.meta.url),
      ),
    ],
  ],
  [
    "/source/ledger-probes.ts",
    [
      "text/plain; charset=utf-8",
      readFileSync(new URL("../../fixtures/ledger-probes.ts", import.meta.url)),
    ],
  ],
  [
    "/source/corrected-consumers.ts",
    [
      "text/plain; charset=utf-8",
      readFileSync(
        new URL("../../fixtures/corrected-consumers.ts", import.meta.url),
      ),
    ],
  ],
  [
    "/favicon.svg",
    [
      "image/svg+xml",
      readFileSync(new URL("../web/favicon.svg", import.meta.url)),
    ],
  ],
  [
    "/console.css",
    [
      "text/css; charset=utf-8",
      readFileSync(new URL("../web/console.css", import.meta.url)),
    ],
  ],
  [
    "/runtime.css",
    [
      "text/css; charset=utf-8",
      readFileSync(new URL("../web/dist/runtime.css", import.meta.url)),
    ],
  ],
  ...["bdo-regular", "bdo-bold", "commit"].map(
    (name) =>
      [
        `/fonts/${name}.woff2`,
        [
          "font/woff2",
          readFileSync(new URL(`../web/fonts/${name}.woff2`, import.meta.url)),
        ],
      ] as const,
  ),
] as const);

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(body));
}

async function body(req: IncomingMessage): Promise<unknown> {
  if (
    !/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] ?? "")
  ) {
    throw new Error("Expected application/json.");
  }
  let input = "";
  req.setEncoding("utf8");
  for await (const chunk of req) {
    input += chunk;
    if (input.length > 1024) throw new Error("Request too large.");
  }
  return JSON.parse(input);
}

async function handle(req: IncomingMessage, res: ServerResponse) {
  const authority =
    publicOrigin?.host ??
    `${loopback}:${(server.address() as AddressInfo).port}`;
  const origin = publicOrigin?.origin ?? `http://${authority}`;
  const session = sessions?.identify(req);
  const path = req.url ?? "/";
  // The hosted fixture is a read-only demo: no watch changes, no reviews.
  if (
    sessions &&
    (path.startsWith("/api/watch") ||
      path.startsWith("/api/review") ||
      path === "/api/workflow")
  ) {
    json(res, 404, { error: "Route not found." });
    return;
  }
  if (req.method === "GET" && path === "/healthz") {
    json(res, 200, { status: "ok" });
    return;
  }
  const canRead = (id: string) =>
    !sessions || Boolean(session && sessions.owns(session, id));
  if (
    req.headers.host !== authority ||
    (req.headers.origin && req.headers.origin !== origin)
  ) {
    json(res, 403, { error: "Use the displayed Redpoll URL." });
    return;
  }
  if (req.method === "GET") {
    const asset = assets.get(path);
    if (asset) {
      if (path === "/") {
        res.setHeader("Cache-Control", "no-store");
        if (sessions && !session) {
          res.setHeader("Set-Cookie", sessions.cookie());
        }
      }
      res.writeHead(200, {
        "Content-Type": asset[0],
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      res.end(asset[1]);
      return;
    }
    if (path === "/api/runs" || path.startsWith("/api/runs?")) {
      const repo = new URLSearchParams(path.split("?", 2)[1]).get("repo");
      if (repo !== null && !/^[a-z\d][a-z\d-]*\/[a-z\d_.-]+$/i.test(repo)) {
        json(res, 400, { error: "Expected owner/repository." });
        return;
      }
      const scope = repo?.toLowerCase();
      if (sessions) {
        const runs = session ? sessions.list(session) : [];
        json(
          res,
          200,
          scope
            ? runs.filter((run) => (run.repo ?? run.trigger?.repo) === scope)
            : runs,
        );
        return;
      }
      json(res, 200, replay.list(scope));
      return;
    }
    if (path === "/api/agents") {
      const runs = sessions
        ? session
          ? sessions.list(session)
          : []
        : replay.list();
      const active = (run: Run) => run.status === "Running" || run.publishing;
      json(res, 200, {
        runs: [
          ...runs.filter(active),
          ...runs.filter((run) => !active(run)).slice(0, 8),
        ].map((run) => ({
          id: run.id,
          repo: run.repo ?? run.trigger?.repo,
          scenario: run.scenario,
          origin: run.origin,
          status: run.status,
          publishing: run.publishing,
          provider: run.provider,
          latest: run.events.at(-1),
          planner: run.plan && {
            source: run.plan.source,
            model: run.plan.model,
          },
        })),
        reviews: sessions ? [] : reviewer.activity(),
        queuedWebhooks: sessions
          ? 0
          : Math.max(0, webhooks.pendingCount() - reviewingDeliveries.size),
        writes: sessions
          ? []
          : writes
              .recent(12)
              .map(
                ({
                  fingerprint,
                  kind,
                  repo,
                  target,
                  state,
                  attempts,
                  nextAt,
                }) => ({
                  fingerprint,
                  kind,
                  repo,
                  target,
                  state,
                  attempts,
                  nextAt,
                }),
              ),
      });
      return;
    }
    if (path === "/api/runtime") {
      json(res, 200, {
        ...runtimeConfig,
        watch: watch.state(),
        workflow: workflowControl && { paused: workflowPaused() },
        writes: pendingWrites(),
      });
      return;
    }
    if (path === "/api/watch") {
      json(res, 200, watch.state());
      return;
    }
    if (path === "/api/scenarios") {
      json(res, 200, scenarios);
      return;
    }
    if (path === "/api/dev/reload") {
      if (!devReload) {
        json(res, 404, { error: "Development reload is not enabled." });
        return;
      }
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-store, no-transform",
        "X-Accel-Buffering": "no",
      });
      res.write(`data: ${JSON.stringify({ generation: devGeneration })}\n\n`);
      const keepAlive = setInterval(() => res.write(": keepalive\n\n"), 15000);
      res.once("close", () => clearInterval(keepAlive));
      return;
    }
    if (path === "/api/webhooks") {
      if (sessions) {
        json(res, 404, { error: "Route not found." });
        return;
      }
      json(
        res,
        200,
        webhooks.list().map(({ payload: _payload, ...entry }) => ({
          ...entry,
          runId: entry.runId ?? replay.fromDelivery(entry.delivery)?.id,
        })),
      );
      return;
    }
    if (path === "/api/writes") {
      if (sessions) {
        json(res, 404, { error: "Route not found." });
        return;
      }
      json(
        res,
        200,
        writes
          .list()
          .map(
            ({
              fingerprint,
              kind,
              repo,
              target,
              state,
              attempts,
              nextAt,
              detail,
            }) => ({
              fingerprint,
              kind,
              repo,
              target,
              state,
              attempts,
              nextAt,
              detail,
            }),
          ),
      );
      return;
    }
    if (path === "/api/providers") {
      json(res, 200, {
        providers: providerCatalog.map(({ id, label, operations }) => ({
          id,
          label,
          operations: operations.map((key) => {
            const operation = operationFor(id, key);
            return {
              key,
              operation: operation.operation,
              label: operation.label,
            };
          }),
        })),
        snapshots: resolver.snapshotSources.map(({ name }) => name),
      });
      return;
    }
    const chatPath = /^\/api\/runs\/([a-f\d-]+)\/chat$/.exec(path);
    if (chatPath) {
      if (!canRead(chatPath[1])) {
        json(res, 404, { error: "Run not found." });
        return;
      }
      json(res, 200, replay.get(chatPath[1]) ? replay.chat(chatPath[1]) : []);
      return;
    }
    const conversationsPath = /^\/api\/runs\/([a-f\d-]+)\/conversations$/.exec(
      path,
    );
    if (conversationsPath) {
      if (!canRead(conversationsPath[1]) || !replay.get(conversationsPath[1])) {
        json(res, 404, { error: "Run not found." });
        return;
      }
      json(res, 200, replay.conversations(conversationsPath[1]));
      return;
    }
    const messagesPath = /^\/api\/conversations\/([a-f\d-]+)\/messages$/.exec(
      path,
    );
    if (messagesPath) {
      const conversation = replay.conversation(messagesPath[1]);
      if (!conversation || !canRead(conversation.runId)) {
        json(res, 404, { error: "Conversation not found." });
        return;
      }
      json(res, 200, replay.messages(conversation.id));
      return;
    }
    const draftPath = /^\/api\/runs\/([a-f\d-]+)\/github-draft$/.exec(path);
    if (draftPath) {
      if (!canRead(draftPath[1])) {
        json(res, 404, { error: "Run not found." });
        return;
      }
      const draft = replay.draft(draftPath[1]);
      json(
        res,
        draft ? 200 : 409,
        draft ?? {
          error: "A verified break and GitHub configuration are required.",
        },
      );
      return;
    }
    const runPath = /^\/api\/runs\/([a-f\d-]+)(\/events|\/export)?$/.exec(path);
    if (runPath) {
      const run = canRead(runPath[1]) ? replay.get(runPath[1]) : undefined;
      if (!run) {
        json(res, 404, { error: "Run not found." });
        return;
      }
      if (!runPath[2]) {
        json(res, 200, run);
        return;
      }
      if (runPath[2] === "/export") {
        res.writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Disposition": `attachment; filename=redpoll-${run.id}.json`,
          "Cache-Control": "no-store",
        });
        res.end(JSON.stringify(run, null, 2));
        return;
      }
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-store, no-transform",
        "X-Accel-Buffering": "no",
      });
      const send = (update: Run) => {
        res.write(`data: ${JSON.stringify(update)}\n\n`);
        if (update.status !== "Running" && !update.publishing) res.end();
      };
      const unsubscribe = replay.subscribe(run.id, send);
      res.once("close", unsubscribe);
      send(run);
      return;
    }
    const issuePath = /^\/(api\/)?issues\/([a-f\d]{16})$/.exec(path);
    if (issuePath) {
      const receipt =
        !sessions || (session && sessions.hasReceipt(session, issuePath[2]))
          ? replay.issue(issuePath[2])
          : undefined;
      if (receipt && !issuePath[1]) {
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        });
        res.end(
          issueReceipt(
            issuePath[2],
            String(receipt.title),
            String(receipt.draft),
          ),
        );
      } else {
        json(
          res,
          receipt ? 200 : 404,
          receipt ?? { error: "Issue not found." },
        );
      }
      return;
    }
  }
  if (req.method === "POST" && path === "/api/github/webhook") {
    if (!webhookSecret || publicOrigin) {
      json(res, 404, { error: "Webhook intake is not configured." });
      return;
    }
    const delivery = req.headers["x-github-delivery"];
    const event = req.headers["x-github-event"];
    const signature = req.headers["x-hub-signature-256"];
    if (
      typeof delivery !== "string" ||
      !/^[A-Za-z0-9-]{8,80}$/.test(delivery)
    ) {
      json(res, 400, { error: "X-GitHub-Delivery is required." });
      return;
    }
    if (typeof event !== "string" || !/^[a-z_]{1,40}$/.test(event)) {
      json(res, 400, { error: "X-GitHub-Event is required." });
      return;
    }
    let raw: Buffer;
    try {
      raw = await readRawBody(req);
    } catch (error) {
      json(
        res,
        error instanceof Error && /byte limit/.test(error.message) ? 413 : 400,
        {
          error:
            error instanceof Error ? error.message : "Invalid webhook body.",
        },
      );
      return;
    }
    if (
      !verifyWebhookSignature(
        webhookSecret,
        raw,
        typeof signature === "string" ? signature : undefined,
      )
    ) {
      json(res, 401, { error: "Invalid webhook signature." });
      return;
    }
    let payload: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(raw.toString("utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
        throw new Error("Payload must be a JSON object.");
      payload = parsed as Record<string, unknown>;
    } catch {
      json(res, 400, { error: "Webhook payload must be a JSON object." });
      return;
    }
    const repository = payload.repository as
      | { full_name?: unknown }
      | undefined;
    const repo =
      typeof repository?.full_name === "string"
        ? repository.full_name.toLowerCase()
        : "";
    if (!/^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9_.-]+$/.test(repo)) {
      json(res, 400, { error: "Webhook payload has no valid repository." });
      return;
    }
    const action = typeof payload.action === "string" ? payload.action : null;
    const accepted = webhooks.accept({
      delivery,
      event,
      action: action ?? undefined,
      repo,
      payload,
    });
    if (accepted.duplicate && !accepted.requeued) {
      json(res, 202, {
        accepted: true,
        duplicate: true,
        delivery,
      });
      return;
    }
    if (event === "ping") {
      webhooks.mark(delivery, "ignored", "Ping acknowledged.");
      json(res, 200, { ok: true, delivery });
      return;
    }
    void dispatchWebhook(accepted.record);
    json(res, 202, {
      accepted: true,
      delivery,
      ...(accepted.requeued && { duplicate: true, requeued: true }),
    });
    return;
  }

  if (req.method === "POST") {
    if (path === "/api/workflow" && workflowControl) {
      const input = await body(req).catch(() => null);
      const action = (input as { action?: unknown } | null)?.action;
      if (action !== "pause" && action !== "resume" && action !== "stop") {
        json(res, 400, { error: "Choose pause, resume, or stop." });
        return;
      }
      const state = workflowControl.set(action);
      let stopped = 0;
      if (action === "resume") {
        void writes.resume();
        recoverWebhooks();
      } else {
        writes.pause(action === "stop");
        if (action === "stop") stopped = replay.stopAll();
      }
      json(res, 200, { ...state, stopped });
      return;
    }
    const stopPath = /^\/api\/runs\/([a-f\d-]+)\/stop$/.exec(path);
    const publishPath = /^\/api\/runs\/([a-f\d-]+)\/publish$/.exec(path);
    const askPath = /^\/api\/runs\/([a-f\d-]+)\/ask$/.exec(path);
    const askStreamPath = /^\/api\/runs\/([a-f\d-]+)\/ask\/stream$/.exec(path);
    const conversationCreatePath =
      /^\/api\/runs\/([a-f\d-]+)\/conversations$/.exec(path);
    const conversationAskStreamPath =
      /^\/api\/conversations\/([a-f\d-]+)\/ask\/stream$/.exec(path);
    const probePath = path === "/api/planner/probe";
    const reviewPath = path === "/api/review";
    const watchPath = path === "/api/watch";
    const indexPath = path === "/api/watch/index";
    const watchRemovePath = path === "/api/watch/remove";
    if (
      probePath ||
      reviewPath ||
      watchPath ||
      indexPath ||
      watchRemovePath ||
      askPath ||
      askStreamPath ||
      conversationCreatePath ||
      conversationAskStreamPath ||
      path === "/api/provider/release" ||
      stopPath ||
      publishPath
    ) {
      let input: unknown;
      try {
        input = await body(req);
      } catch (error) {
        json(res, 400, {
          error: error instanceof Error ? error.message : "Invalid request.",
        });
        return;
      }
      if (askStreamPath) {
        if (!canRead(askStreamPath[1])) {
          json(res, 404, { error: "Run not found." });
          return;
        }
        const run = replay.get(askStreamPath[1]);
        if (!run) {
          json(res, 404, { error: "Run not found." });
          return;
        }
        if (run.status === "Running" || run.publishing) {
          json(res, 409, {
            error: "Wait for the verdict before asking about this run.",
          });
          return;
        }
        if (!chatEnabled) {
          json(res, 503, { error: "Chat is disabled on this runtime." });
          return;
        }
        const question = questionFrom(input);
        if (!question) {
          json(res, 400, {
            error: "Ask a question between 3 and 300 characters.",
          });
          return;
        }
        if (!chargeChat(run.id, session ?? "local")) {
          json(res, 429, {
            error: "Question limit reached for this run. Start a new replay.",
          });
          return;
        }
        const conversation =
          replay.conversationLatest(run.id) ??
          replay.createConversation(run.id);
        await streamAnswer(res, run, conversation.id, question);
        return;
      }
      if (conversationAskStreamPath) {
        const conversation = replay.conversation(conversationAskStreamPath[1]);
        if (!conversation || !canRead(conversation.runId)) {
          json(res, 404, { error: "Conversation not found." });
          return;
        }
        const run = replay.get(conversation.runId);
        if (!run) {
          json(res, 404, { error: "Run not found." });
          return;
        }
        if (run.status === "Running" || run.publishing) {
          json(res, 409, {
            error: "Wait for the verdict before asking about this run.",
          });
          return;
        }
        if (!chatEnabled) {
          json(res, 503, { error: "Chat is disabled on this runtime." });
          return;
        }
        const question = questionFrom(input);
        if (!question) {
          json(res, 400, {
            error: "Ask a question between 3 and 300 characters.",
          });
          return;
        }
        if (!chargeChat(run.id, session ?? "local")) {
          json(res, 429, {
            error: "Question limit reached for this run. Start a new replay.",
          });
          return;
        }
        await streamAnswer(res, run, conversation.id, question);
        return;
      }
      if (conversationCreatePath) {
        const runId = conversationCreatePath[1];
        if (!canRead(runId) || !replay.get(runId)) {
          json(res, 404, { error: "Run not found." });
          return;
        }
        const title =
          input && typeof input === "object" && "title" in input
            ? input.title
            : undefined;
        json(
          res,
          201,
          replay.createConversation(
            runId,
            typeof title === "string" ? title : "",
          ),
        );
        return;
      }
      if (askPath) {
        if (!canRead(askPath[1])) {
          json(res, 404, { error: "Run not found." });
          return;
        }
        const run = replay.get(askPath[1]);
        if (!run) {
          json(res, 404, { error: "Run not found." });
          return;
        }
        if (run.status === "Running" || run.publishing) {
          json(res, 409, {
            error: "Wait for the verdict before asking about this run.",
          });
          return;
        }
        if (!chatEnabled) {
          json(res, 503, { error: "Chat is disabled on this runtime." });
          return;
        }
        const question = questionFrom(input);
        if (!question) {
          json(res, 400, {
            error: "Ask a question between 3 and 300 characters.",
          });
          return;
        }
        if (!chargeChat(run.id, session ?? "local")) {
          json(res, 429, {
            error: "Question limit reached for this run. Start a new replay.",
          });
          return;
        }
        try {
          const answer = await respond(
            run,
            question,
            AbortSignal.timeout(25_000),
          );
          const safe = { ...answer, answer: redact(answer.answer) };
          const conversation =
            replay.conversationLatest(run.id) ??
            replay.createConversation(run.id);
          replay.appendMessage(conversation.id, "user", {
            text: redact(question),
          });
          replay.appendMessage(conversation.id, "analyst", {
            answer: safe,
            toolCalls: (safe.toolCalls ?? []).map(({ name }) => name),
          });
          json(res, 200, safe);
        } catch (error) {
          json(res, 502, {
            error:
              error instanceof Error ? error.message : "The analyst failed.",
          });
        }
        return;
      }
      if (watchPath) {
        const payload = input as {
          repo?: unknown;
          checkout?: unknown;
          consumers?: unknown;
        } | null;
        const repo =
          typeof payload?.repo === "string" && payload.repo.trim()
            ? payload.repo
            : null;
        const consumers = Array.isArray(payload?.consumers)
          ? payload.consumers.filter(
              (entry): entry is string => typeof entry === "string",
            )
          : undefined;
        try {
          json(
            res,
            200,
            repo
              ? watch.add(repo, {
                  checkout:
                    typeof payload?.checkout === "string" &&
                    payload.checkout.trim()
                      ? payload.checkout
                      : undefined,
                  consumers,
                })
              : watch.state(),
          );
        } catch (error) {
          json(res, 400, {
            error: error instanceof Error ? error.message : "Invalid watch.",
          });
        }
        return;
      }
      if (watchRemovePath) {
        const name = (input as { repo?: unknown } | null)?.repo;
        if (typeof name !== "string") {
          json(res, 400, { error: "Provide the repository to remove." });
          return;
        }
        try {
          json(res, 200, watch.remove(name));
        } catch (error) {
          json(res, 400, {
            error:
              error instanceof Error ? error.message : "Invalid repository.",
          });
        }
        return;
      }
      if (indexPath) {
        const only = (input as { repo?: unknown } | null)?.repo;
        try {
          json(
            res,
            200,
            watch.index(typeof only === "string" ? only : undefined),
          );
        } catch (error) {
          json(res, 409, {
            error: error instanceof Error ? error.message : "Indexing failed.",
          });
        }
        return;
      }
      if (reviewPath) {
        const raw = (input as { url?: unknown } | null)?.url;
        const dry = Boolean((input as { dry?: unknown } | null)?.dry);
        const value = typeof raw === "string" ? raw.trim() : "";
        if (value.length < 10 || value.length > 300) {
          json(res, 400, {
            error: "Provide a github.com pull request URL.",
          });
          return;
        }
        let ref: ReturnType<typeof parsePullUrl>;
        try {
          ref = parsePullUrl(value);
        } catch (error) {
          json(res, 400, {
            error: error instanceof Error ? error.message : "Invalid URL.",
          });
          return;
        }
        try {
          if (dry) {
            json(res, 200, await reviewer.map(ref));
            return;
          }
          if (!reviewSettings) {
            json(res, 503, {
              error: "Set REDPOLL_REVIEW_TOKEN to comment on pull requests.",
            });
            return;
          }
          if (workflowPaused()) {
            json(res, 409, { error: "Resume the workflow to start a review." });
            return;
          }
          const signal = workflowControl?.signal();
          try {
            json(res, 200, await reviewer.review(ref, signal));
          } catch (error) {
            if (!signal?.aborted) throw error;
            json(res, 409, { error: "The workflow was stopped." });
          }
        } catch (error) {
          json(res, 502, {
            error:
              error instanceof Error ? error.message : "The review failed.",
          });
        }
        return;
      }
      if (probePath) {
        if (probing) {
          json(res, 409, { error: "A model route probe is already running." });
          return;
        }
        probing = true;
        try {
          const result = await probePlanner(
            { removed: ["state"], added: ["status"] },
            [
              { id: "legacy", reads: ["state"] },
              { id: "compatible", reads: ["state", "status"] },
            ],
            AbortSignal.timeout(12_000),
          );
          const { order, ...plan } = result;
          json(res, 200, {
            configured: rankers.length > 0,
            mode: runtimeConfig.mode,
            accepted: order.join(" → "),
            ...plan,
          });
        } catch (error) {
          json(res, 504, {
            error:
              error instanceof Error
                ? error.message
                : "The model route probe failed.",
          });
        } finally {
          probing = false;
        }
        return;
      }
      if (stopPath) {
        if (!canRead(stopPath[1])) {
          json(res, 404, { error: "Run not found." });
          return;
        }
        const stopped = replay.stop(stopPath[1]);
        json(
          res,
          stopped ? 202 : 409,
          stopped ? { stopped } : { error: "Run is no longer active." },
        );
        return;
      }
      if (publishPath) {
        if (workflowPaused()) {
          json(res, 409, { error: "Resume the workflow to publish an issue." });
          return;
        }
        const run = canRead(publishPath[1])
          ? replay.get(publishPath[1])
          : undefined;
        if (!run) {
          json(res, 404, { error: "Run not found." });
          return;
        }
        if (!github || run.status !== "Break verified") {
          json(res, 409, {
            error: "A verified break and GitHub configuration are required.",
          });
          return;
        }
        try {
          const receipt = await replay.publish(run);
          json(res, receipt.state === "delivered" ? 200 : 202, receipt);
        } catch (error) {
          json(res, 502, {
            error:
              error instanceof Error
                ? error.message
                : "GitHub delivery failed.",
          });
        }
        return;
      }
      const scenario = (input as { scenario?: unknown } | null)?.scenario;
      if (!isScenario(scenario)) {
        json(res, 400, { error: "Unknown provider scenario." });
        return;
      }
      const requestedProvider = (input as { provider?: unknown } | null)
        ?.provider;
      const requestedOperation = (input as { operation?: unknown } | null)
        ?.operation;
      const provider = requestedProvider ?? "shipment";
      if (!isProviderId(provider)) {
        json(res, 400, { error: "Unknown provider sandbox." });
        return;
      }
      const operation = requestedOperation ?? operationFor(provider).key;
      if (!isOperationKey(operation)) {
        json(res, 400, { error: "Unknown provider operation." });
        return;
      }
      if (sessions) {
        if (!session) {
          json(res, 403, {
            error: "Open the dashboard to start a demo session.",
          });
          return;
        }
        if (sessions.exceeded(session)) {
          json(res, 429, {
            error: "Demo replay limit reached. Try again later.",
          });
          return;
        }
      }
      if (workflowPaused()) {
        json(res, 409, { error: "Resume the workflow to start a replay." });
        return;
      }
      const run = replay.start(scenario, session, "event", {
        provider,
        operation,
      });
      if (run && sessions && session) sessions.add(session, run.id);
      json(res, run ? 202 : 429, run ?? { error: "Replay capacity exceeded." });
      return;
    }
  }
  json(res, 404, { error: "Route not found." });
}

for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.once(signal, () => {
    if (shuttingDown) return;
    shuttingDown = true;
    stopWebhookDrain();
    writes.close();
    heartbeat?.close();
    void triggers?.close();
    for (const sandbox of Object.values(sandboxes)) sandbox.close();
    server.closeAllConnections?.();
    server.close(() => {
      db.close();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 3000).unref();
  });

const server = createServer(
  { requestTimeout: 10_000, headersTimeout: 5_000 },
  (req, res) => {
    void handle(req, res).catch(() => {
      if (res.headersSent) res.destroy();
      else
        json(res, 500, {
          error: "The runtime could not complete the request.",
        });
    });
  },
);

server.listen(port, host, () => {
  console.log(
    `Redpoll runtime ${publicOrigin?.origin ?? `http://${loopback}:${(server.address() as AddressInfo).port}`}`,
  );
  if (webhookSecret)
    console.log(`Redpoll webhook intake enabled for ${webhookScenario}.`);
  recoverWebhooks();
  heartbeat?.start();
});
server.once("error", (error: NodeJS.ErrnoException) => {
  console.error(
    error.code === "EADDRINUSE"
      ? `Redpoll could not bind ${host}:${port}. Set REDPOLL_PORT to a free port and restart.`
      : `Redpoll could not start: ${error.message}`,
  );
  for (const sandbox of Object.values(sandboxes)) sandbox.close();
  heartbeat?.close();
  db.close();
  void triggers?.close();
  process.exitCode = 1;
});
