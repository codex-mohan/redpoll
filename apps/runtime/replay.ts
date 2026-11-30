import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { operation } from "../../fixtures/provider.ts";
import type { Scenario } from "../../fixtures/scenarios.ts";
import { probes, type Shipment } from "../../fixtures/shipment-probes.ts";
import {
  fieldDelta,
  readJsonObject,
  responseFields,
} from "../../packages/contracts/http.ts";
import { redact, sanitizeEvidence } from "../../packages/contracts/redact.ts";
import type {
  createGitHubDelivery,
  DeliveryResult,
} from "../../packages/github/delivery.ts";
import { createPlanner, type Plan } from "../../packages/planner/plan.ts";

type Status =
  | "Running"
  | "Break verified"
  | "No break"
  | "Stopped"
  | "Inconclusive";
type Result = {
  payload: Shipment;
  actual: unknown;
  passed: boolean;
  ms?: number;
};
type ProbeResult = {
  id: string;
  name: string;
  source: string;
  before?: Result;
  after?: Result;
};
type Receipt = { id: string; title: string; draft: string; reused: boolean };
type ReplayStage = "compare" | "plan" | "before" | "after" | "verdict";
export type Run = {
  id: string;
  scenario: Scenario;
  revision: string;
  status: Status;
  events: { at: string; message: string; stage?: ReplayStage }[];
  probes: ProbeResult[];
  changes?: { removed: string[]; added: string[] };
  plan?: Plan;
  issue?: Receipt;
  delivery?: DeliveryResult;
  publishing?: boolean;
};

const source = readFileSync(
  new URL("../../fixtures/shipment-probes.ts", import.meta.url),
  "utf8",
);
const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const revision = digest(source);
const expected = "in_transit";
const probeFields = {
  legacy: ["state"],
  compatible: ["status", "state"],
} as const;
const catalog = probes.map(({ id }) => ({ id, reads: probeFields[id] }));

export function createReplay(
  db: DatabaseSync,
  provider: string,
  github?: {
    adapter: ReturnType<typeof createGitHubDelivery>;
    mode: "manual" | "auto";
  },
  plan = createPlanner(),
) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS chat_messages (
      run_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      role TEXT NOT NULL,
      body TEXT NOT NULL,
      at TEXT NOT NULL,
      PRIMARY KEY (run_id, seq)
    );
    CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS issues (
      id TEXT PRIMARY KEY, fingerprint TEXT UNIQUE NOT NULL, title TEXT NOT NULL, draft TEXT NOT NULL
    );
  `);
  const chatList = db.prepare(
    "SELECT seq, role, body, at FROM chat_messages WHERE run_id = ? ORDER BY seq",
  );
  const chatNext = db.prepare(
    "SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM chat_messages WHERE run_id = ?",
  );
  const chatInsert = db.prepare(
    "INSERT INTO chat_messages (run_id, seq, role, body, at) VALUES (?, ?, ?, ?, ?)",
  );
  const chatPrune = db.prepare(
    "DELETE FROM chat_messages WHERE run_id = ? AND seq <= ?",
  );
  const active = new Map<string, AbortController>();
  const subscribers = new Map<string, Set<(run: Run) => void>>();
  const persist = db.prepare(
    "INSERT INTO runs (id, data) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET data = excluded.data",
  );
  const get = (id: string) => {
    const row = db.prepare("SELECT data FROM runs WHERE id = ?").get(id);
    return row ? (JSON.parse(String(row.data)) as Run) : undefined;
  };
  const list = () =>
    db
      .prepare("SELECT data FROM runs ORDER BY rowid DESC LIMIT 48")
      .all()
      .map((row) => JSON.parse(String(row.data)) as Run);
  const issue = (id: string) =>
    db.prepare("SELECT id, title, draft FROM issues WHERE id = ?").get(id);

  function record(run: Run, message: string, stage?: ReplayStage) {
    run.events.push({ at: new Date().toISOString(), message, stage });
    persist.run(run.id, JSON.stringify(run));
    for (const notify of subscribers.get(run.id) ?? []) notify(run);
  }

  async function publish(run: Run) {
    if (!github) throw new Error("GitHub delivery is not configured.");
    if (run.status !== "Break verified" || !run.issue)
      throw new Error("A verified break is required.");
    const delivery = await github.adapter.publish(run.issue);
    const latest = get(run.id) ?? run;
    const changed =
      latest.delivery?.state !== "delivered" &&
      JSON.stringify(latest.delivery) !== JSON.stringify(delivery);
    if (latest.publishing || changed) {
      latest.publishing = false;
      latest.delivery = delivery;
      record(
        latest,
        delivery.state === "delivered"
          ? `GitHub issue receipt: ${delivery.url}`
          : delivery.detail,
      );
    }
    return delivery;
  }

  const abandoned = db
    .prepare(
      "SELECT data FROM runs WHERE json_extract(data, '$.status') = 'Running' OR json_extract(data, '$.publishing') = 1",
    )
    .all();
  for (const row of abandoned) {
    const run = JSON.parse(String(row.data)) as Run;
    if (run.status === "Running") run.status = "Inconclusive";
    run.publishing = false;
    record(
      run,
      "Runtime restarted before the run completed. A verified issue can be reconciled with publish.",
    );
  }

  async function replay(run: Run, signal: AbortSignal, demoSession?: string) {
    try {
      const previous = `${provider}/${run.scenario === "baseline" ? "unstable" : "previous"}`;
      const current = `${provider}/${run.scenario}`;
      const [oldSpec, newSpec] = await Promise.all([
        readJsonObject(`${previous}/openapi.json`, signal),
        readJsonObject(`${current}/openapi.json`, signal),
      ]);
      run.changes = fieldDelta(
        responseFields(oldSpec, operation),
        responseFields(newSpec, operation),
      );
      signal.throwIfAborted();
      record(
        run,
        `Compared provider OpenAPI snapshots. Removed: ${run.changes.removed.join(", ") || "none"}. Added: ${run.changes.added.join(", ") || "none"}.`,
        "compare",
      );
      record(run, "Planning checks for GET /shipments/{id}.");
      run.plan = await plan(run.changes, catalog, signal);
      signal.throwIfAborted();
      record(
        run,
        `Probe order: ${run.plan.order.join(", ")}. Planner: ${run.plan.source}${run.plan.cached ? " (cached)" : ""}, ${run.plan.durationMs} ms.${run.plan.reason ? ` ${run.plan.reason}` : ""}`,
        "plan",
      );
      if (run.plan.toolCalls?.length) {
        record(
          run,
          `Planner tools: ${run.plan.toolCalls.map(({ name }) => name).join(", ")}.`,
        );
      }
      if (run.plan.usage) {
        record(
          run,
          `Model usage: ${run.plan.usage.input} input tokens and ${run.plan.usage.output} output tokens.`,
        );
      }

      for (const [side, url] of [
        ["before", previous],
        ["after", current],
      ] as const) {
        const started = performance.now();
        const payload = await readJsonObject(`${url}/shipments/demo`, signal);
        const ms = Math.round(performance.now() - started);
        signal.throwIfAborted();
        for (const id of run.plan.order) {
          const index = probes.findIndex((entry) => entry.id === id);
          const probe = probes[index];
          const actual = probe.read(payload);
          run.probes[index][side] = {
            payload,
            actual: actual ?? null,
            passed: actual === expected,
            ms,
          };
        }
        record(
          run,
          `Replayed both consumer checks against the ${side === "before" ? "previous" : "current"} API over HTTP.`,
          side,
        );
      }

      const legacy = run.probes[0];
      const confirmed =
        legacy.before?.passed &&
        legacy.after?.passed === false &&
        legacy.after.actual === null &&
        run.changes.removed.includes("state") &&
        !Object.hasOwn(legacy.after.payload, "state");
      signal.throwIfAborted();
      if (confirmed) {
        const identity = [operation, run.changes, legacy.id, revision];
        if (demoSession) identity.push(demoSession);
        const hash = digest(JSON.stringify(identity));
        const fingerprint = demoSession ? `demo:${hash}` : hash;
        const id = hash.slice(0, 16);
        const title = "Restore shipment state after provider change";
        const draft = redact(
          [
            title,
            "GET /shipments/{id}",
            legacy.source,
            `Consumer revision: ${revision}`,
            `Previous API: PASS, ${sanitizeEvidence(legacy.before?.payload)}`,
            `Current API: FAIL, expected ${expected}, ${sanitizeEvidence(legacy.after?.payload)}`,
            "Suggested migration: use status with state as a compatibility fallback.",
          ].join("\n"),
        );
        db.exec("BEGIN IMMEDIATE");
        try {
          const result = db
            .prepare("INSERT OR IGNORE INTO issues VALUES (?, ?, ?, ?)")
            .run(id, fingerprint, title, draft);
          run.issue = { id, title, draft, reused: result.changes === 0 };
          run.status = "Break verified";
          run.publishing = github?.mode === "auto";
          persist.run(run.id, JSON.stringify(run));
          db.exec("COMMIT");
        } catch (error) {
          db.exec("ROLLBACK");
          run.issue = undefined;
          run.publishing = false;
          throw error;
        }
        record(
          run,
          run.issue.reused
            ? "Reused the existing local issue receipt."
            : "Persisted the local issue receipt.",
          "verdict",
        );
        if (github?.mode === "auto") {
          try {
            await publish(run);
          } catch (error) {
            const latest = get(run.id) ?? run;
            latest.publishing = false;
            record(
              latest,
              error instanceof Error
                ? error.message
                : "GitHub delivery failed.",
            );
          }
        }
      } else {
        run.status = run.probes.every(
          (probe) => probe.before?.passed && probe.after?.passed,
        )
          ? "No break"
          : "Inconclusive";
        record(
          run,
          run.status === "No break"
            ? "Both checks passed. No issue created."
            : "Replay could not verify a change-linked break. No issue created.",
          "verdict",
        );
      }
    } catch (error) {
      run.status = signal.aborted ? "Stopped" : "Inconclusive";
      record(
        run,
        signal.aborted
          ? "Run cancelled before issue creation."
          : error instanceof Error
            ? error.message
            : "Replay failed.",
      );
    } finally {
      active.delete(run.id);
    }
  }

  return {
    get,
    list,
    issue,
    chat(runId: string) {
      return (
        chatList.all(runId) as Array<{
          seq: number;
          role: string;
          body: string;
          at: string;
        }>
      ).map(({ seq, role, body, at }) => ({
        seq,
        role,
        at,
        ...(JSON.parse(body) as Record<string, unknown>),
      }));
    },
    appendChat(runId: string, role: "user" | "analyst", body: unknown) {
      const next = (chatNext.get(runId) as { next: number }).next;
      chatInsert.run(
        runId,
        next,
        role,
        JSON.stringify(body),
        new Date().toISOString(),
      );
      if (next > 40) chatPrune.run(runId, next - 40);
    },
    draft(id: string) {
      const run = get(id);
      if (!github || run?.status !== "Break verified" || !run.issue) return;
      return github.adapter.draft(run.issue);
    },
    publish,
    start(scenario: Scenario, demoSession?: string, origin = "event") {
      if (active.size >= 4) return;
      const run: Run = {
        id: randomUUID(),
        scenario,
        revision,
        status: "Running",
        events: [],
        probes: probes.map(({ id, name, expression }) => ({
          id,
          name,
          source: `fixtures/shipment-probes.ts:${source.split(/\r?\n/).findIndex((line) => line.includes(`=> ${expression},`)) + 1} · ${expression}`,
        })),
      };
      const controller = new AbortController();
      active.set(run.id, controller);
      record(
        run,
        `${origin === "schedule" ? "Scheduled" : "Provider"} release event received for ${scenario}.`,
      );
      void replay(run, controller.signal, demoSession);
      return run;
    },
    stop(id: string) {
      if (get(id)?.status !== "Running") return false;
      const controller = active.get(id);
      controller?.abort();
      return Boolean(controller);
    },
    subscribe(id: string, notify: (run: Run) => void) {
      const listeners = subscribers.get(id) ?? new Set<(run: Run) => void>();
      listeners.add(notify);
      subscribers.set(id, listeners);
      return () => {
        listeners.delete(notify);
        if (!listeners.size) subscribers.delete(id);
      };
    },
  };
}
