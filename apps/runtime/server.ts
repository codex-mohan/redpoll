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
import { createProvider } from "../../fixtures/provider.ts";
import { isScenario, scenarios } from "../../fixtures/scenarios.ts";
import {
  checkProfile,
  parseDeclaredProfile,
  profileTargets,
} from "../../packages/contracts/profile.ts";
import { createRedactor, redact } from "../../packages/contracts/redact.ts";
import { createAppClient, readAppAuth } from "../../packages/github/app.ts";
import {
  createGitHubDelivery,
  githubConfig,
} from "../../packages/github/delivery.ts";
import {
  createPullReviewer,
  parsePullUrl,
} from "../../packages/github/review.ts";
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
import { createReplay, type Run } from "./replay.ts";
import { createWatch } from "./watch.ts";
import { cronSchedule, startTriggers } from "./workflow.ts";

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
const data = resolve(process.env.REDPOLL_DATA_DIR ?? ".redpoll");
mkdirSync(data, { recursive: true });
const db = new DatabaseSync(join(data, "redpoll.sqlite"));
db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;");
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
  adapter: createGitHubDelivery(db, settings),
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
const provider = createProvider();
await new Promise<void>((ready, fail) => {
  provider.once("error", fail).listen(0, loopback, ready);
});
const replay = createReplay(
  db,
  `http://${loopback}:${(provider.address() as AddressInfo).port}`,
  github,
  planner,
);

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
const providerBase = `http://${loopback}:${(provider.address() as AddressInfo).port}`;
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
  publishIssue: settings
    ? (issue) => github!.adapter.publish(issue)
    : undefined,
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
    const report = await checkProfile(
      {
        ...declared,
        ...profileTargets(providerBase, reviewScenario),
      },
      signal,
    );
    return {
      profile: declared.name,
      operation: report.operation,
      status: report.status,
      changes: report.changes,
      checks: report.checks.map(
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
    };
  },
});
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
  watch: watch.state(),
  retention: 48,
  chat: chatEnabled && chatModels.length > 0,
  chatModel: chatModels[0]?.id ?? null,
  dataDir: publicOrigin ? null : data,
  hosted: Boolean(publicOrigin),
};
const triggers = schedule ? await startTriggers(replay, schedule) : undefined;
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
    (path.startsWith("/api/watch") || path.startsWith("/api/review"))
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
    if (path === "/api/runs") {
      json(
        res,
        200,
        sessions ? (session ? sessions.list(session) : []) : replay.list(),
      );
      return;
    }
    if (path === "/api/runtime") {
      json(res, 200, runtimeConfig);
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
  if (req.method === "POST") {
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
          json(res, 200, await reviewer.review(ref));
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
      const run = replay.start(scenario, session);
      if (run && sessions && session) sessions.add(session, run.id);
      json(res, run ? 202 : 429, run ?? { error: "Replay capacity exceeded." });
      return;
    }
  }
  json(res, 404, { error: "Route not found." });
}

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
});
server.once("error", (error: NodeJS.ErrnoException) => {
  console.error(
    error.code === "EADDRINUSE"
      ? `Redpoll could not bind ${host}:${port}. Set REDPOLL_PORT to a free port and restart.`
      : `Redpoll could not start: ${error.message}`,
  );
  provider.close();
  db.close();
  void triggers?.close();
  process.exitCode = 1;
});
