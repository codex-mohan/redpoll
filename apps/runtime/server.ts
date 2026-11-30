import { mkdirSync, readFileSync } from "node:fs";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createProvider } from "../../fixtures/provider.ts";
import { isScenario, scenarios } from "../../fixtures/scenarios.ts";
import {
  createGitHubDelivery,
  githubConfig,
} from "../../packages/github/delivery.ts";
import { createChatResponder } from "../../packages/planner/chat.ts";
import {
  createRankers,
  modelRoutes,
  resolveModels,
} from "../../packages/planner/mastra.ts";
import { createPlanner, plannerConfig } from "../../packages/planner/plan.ts";
import { issueReceipt } from "../web/receipt.ts";
import { demoOrigin, demoSessions } from "./demo-session.ts";
import { createReplay, type Run } from "./replay.ts";
import { cronSchedule, startTriggers } from "./workflow.ts";

const loopback = "127.0.0.1";
const publicOrigin = demoOrigin(process.env.REDPOLL_PUBLIC_ORIGIN);
const host = publicOrigin ? "0.0.0.0" : loopback;
const port = Number(process.env.REDPOLL_PORT ?? 4173);
if (!Number.isInteger(port) || port < 0 || port > 65535)
  throw new Error("REDPOLL_PORT must be between 0 and 65535.");
if (
  publicOrigin &&
  [
    "REDPOLL_GITHUB_TOKEN",
    "REDPOLL_GITHUB_REPO",
    "REDPOLL_MODELS",
    "REDPOLL_MODEL_URL",
    "REDPOLL_MODEL",
    "REDPOLL_MODEL_TOKEN",
  ].some((key) => process.env[key])
) {
  throw new Error(
    "The public fixture demo cannot use GitHub or model credentials.",
  );
}
const data = resolve(process.env.REDPOLL_DATA_DIR ?? ".redpoll");
mkdirSync(data, { recursive: true });
const db = new DatabaseSync(join(data, "redpoll.sqlite"));
db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;");
const settings = githubConfig(process.env);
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
const respond = createChatResponder(chatModels, {
  tools: process.env.REDPOLL_TOOLS?.trim().toLowerCase() !== "off",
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
const schedule = publicOrigin ? undefined : cronSchedule(process.env);
const runtimeConfig = {
  mode: routes.length ? "mastra" : compatible ? "compatible" : "offline",
  models: compatible ? [compatible.model] : routes.map(({ id }) => id),
  providers: compatible
    ? [{ id: compatible.model, provider: "compatible", kind: "endpoint" }]
    : routes.map(({ id, provider, kind }) => ({ id, provider, kind })),
  schedule: schedule ?? null,
  tools: process.env.REDPOLL_TOOLS?.trim().toLowerCase() !== "off",
  github: settings
    ? { repo: settings.repo, mode: settings.mode, configured: true }
    : { configured: false },
  retention: 48,
  chat: chatEnabled,
  dataDir: publicOrigin ? null : data,
  hosted: Boolean(publicOrigin),
};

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
    "/console.css",
    [
      "text/css; charset=utf-8",
      readFileSync(new URL("../web/console.css", import.meta.url)),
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
    if (path === "/api/scenarios") {
      json(res, 200, scenarios);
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
    const probePath = path === "/api/planner/probe";
    if (
      probePath ||
      askPath ||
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
        const raw = (input as { question?: unknown } | null)?.question;
        const question = typeof raw === "string" ? raw.trim() : "";
        if (question.length < 3 || question.length > 300) {
          json(res, 400, {
            error: "Ask a question between 3 and 300 characters.",
          });
          return;
        }
        const sessionKey = session ?? "local";
        if (
          !spendChat(`run:${sessionKey}:${run.id}`, CHAT_PER_RUN) ||
          !spendChat(`session:${sessionKey}`, CHAT_PER_SESSION)
        ) {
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
          json(res, 200, answer);
        } catch (error) {
          json(res, 502, {
            error:
              error instanceof Error ? error.message : "The analyst failed.",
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
