import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import {
  type CorrectedConsumer,
  type OperationDefinition,
  type OperationKey,
  operationFor,
  type ProviderId,
} from "../../fixtures/catalog.ts";
import {
  createProviderResolver,
  type ProviderResolver,
} from "../../fixtures/resolver.ts";
import type { Scenario } from "../../fixtures/scenarios.ts";
import { verifyCorrection } from "../../packages/contracts/correction.ts";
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
  payload?: Record<string, unknown>;
  actual: unknown;
  passed: boolean;
  ms?: number;
  payloadRef?: string;
  at?: string;
};
type ProbeResult = {
  id: string;
  name: string;
  source: string;
  /** The value the check requires, so the console never hard-codes it. */
  expected?: unknown;
  before?: Result;
  after?: Result;
};
type Receipt = { id: string; title: string; draft: string; reused: boolean };
type ReplayStage = "compare" | "plan" | "before" | "after" | "verdict";

export type CorrectionEvidence = {
  field: string;
  expected: unknown;
  actual: unknown;
  passed: boolean;
  payloadRef?: string;
  at?: string;
};

export type FixEvidence = {
  status: "Fix verified" | "Fix inconclusive";
  reason: string;
  consumer: {
    id: string;
    name: string;
    expression: string;
    source: string;
    revision: string;
    link: string;
  };
  expected: unknown;
  previous?: CorrectionEvidence;
  brokenCurrent?: CorrectionEvidence;
  fixedCurrent?: CorrectionEvidence;
  payloads?: {
    previous?: { ref: string; version: string; link: string };
    current?: { ref: string; version: string; link: string };
  };
  verifiedAt?: string;
};

export type Run = {
  id: string;
  /** Whether the replay came from the fixture console or from a watched repository. */
  origin: "sandbox" | "review";
  /** `owner/name` for a replay of a watched repository's declared checks. */
  repo?: string;
  trigger?: { delivery: string; repo: string; event: "release" | "push" };
  scenario: Scenario;
  provider: ProviderId;
  operationKey: OperationKey;
  operation: string;
  revision: string;
  fixRevision: string;
  status: Status;
  events: { at: string; message: string; stage?: ReplayStage }[];
  probes: ProbeResult[];
  changes?: { removed: string[]; added: string[] };
  /** The declared profile that produced a repository replay's checks. */
  profile?: string;
  specs?: {
    previous: {
      hash: string;
      source: string;
      snapshot?: string;
      fetchedAt: string;
    };
    current: {
      hash: string;
      source: string;
      snapshot?: string;
      fetchedAt: string;
    };
  };
  fix?: FixEvidence;
  plan?: Plan;
  issue?: Receipt;
  delivery?: DeliveryResult;
  publishing?: boolean;
};

const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");

type OperationContext = {
  definition: OperationDefinition;
  source: string;
  revision: string;
  correctedSource: string;
  fixRevision: string;
  consumerCatalog: Array<{ id: string; reads: readonly string[] }>;
};

const contexts = new Map<OperationKey, OperationContext>();
for (const key of ["shipment", "ledger"] as const) {
  const definition = operationFor(key);
  const source = readFileSync(definition.source, "utf8");
  const correctedSource = readFileSync(definition.correctedSource, "utf8");
  contexts.set(key, {
    definition,
    source,
    revision: digest(source),
    correctedSource,
    fixRevision: digest(correctedSource),
    consumerCatalog: definition.probes.map(({ id }) => ({
      id,
      reads: definition.probeFields[id] ?? [],
    })),
  });
}

function contextFor(key: OperationKey): OperationContext {
  const context = contexts.get(key);
  if (!context) throw new Error(`No consumer context for ${key}.`);
  return context;
}

function lineOf(source: string, expression: string): number {
  return (
    source
      .split(/\r?\n/)
      .findIndex((line) => line.includes(`=> ${expression},`)) + 1
  );
}

function payloadRef(payload: Record<string, unknown>): string {
  return digest(JSON.stringify(payload)).slice(0, 16);
}

export function createReplay(
  db: DatabaseSync,
  provider: string | { resolver: ProviderResolver },
  github?: {
    adapter: ReturnType<typeof createGitHubDelivery>;
    mode: "manual" | "auto";
  },
  plan = createPlanner(),
  corrections: Partial<Record<OperationKey, CorrectedConsumer>> = {},
) {
  const correctedFor = (key: OperationKey): CorrectedConsumer =>
    corrections[key] ?? contextFor(key).definition.corrected;
  const resolver =
    typeof provider === "string"
      ? createProviderResolver({
          bases: { shipment: provider, ledger: provider },
        })
      : provider.resolver;
  db.exec(`
    CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE UNIQUE INDEX IF NOT EXISTS run_webhook_delivery
      ON runs (json_extract(data, '$.trigger.delivery'))
      WHERE json_extract(data, '$.trigger.delivery') IS NOT NULL;
    CREATE INDEX IF NOT EXISTS run_repository ON runs (
      coalesce(json_extract(data, '$.repo'), json_extract(data, '$.trigger.repo'))
    );
    CREATE TABLE IF NOT EXISTS issues (
      id TEXT PRIMARY KEY, fingerprint TEXT UNIQUE NOT NULL, title TEXT NOT NULL, draft TEXT NOT NULL
    );
  `);

  // One conversation per run before this schema change: keep the transcript,
  // give it a stable title, then retire the flat table.
  const legacy = db.prepare("PRAGMA table_info(chat_messages)").all() as Array<{
    name: string;
  }>;
  if (legacy.length && !legacy.some(({ name }) => name === "conversation_id")) {
    const rows = db
      .prepare(
        "SELECT run_id, seq, role, body, at FROM chat_messages ORDER BY run_id, seq",
      )
      .all() as Array<{
      run_id: string;
      seq: number;
      role: string;
      body: string;
      at: string;
    }>;
    db.exec(`
      ALTER TABLE chat_messages RENAME TO chat_messages_legacy;
      CREATE TABLE conversations (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        title TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE chat_messages (
        conversation_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        role TEXT NOT NULL,
        body TEXT NOT NULL,
        at TEXT NOT NULL,
        PRIMARY KEY (conversation_id, seq)
      );
    `);
    const insertConversation = db.prepare(
      "INSERT INTO conversations (id, run_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
    );
    const insertMessage = db.prepare(
      "INSERT INTO chat_messages (conversation_id, seq, role, body, at) VALUES (?, ?, ?, ?, ?)",
    );
    const groups = new Map<string, typeof rows>();
    for (const row of rows) {
      const group = groups.get(row.run_id) ?? [];
      group.push(row);
      groups.set(row.run_id, group);
    }
    for (const [runId, messages] of groups) {
      const id = randomUUID();
      insertConversation.run(
        id,
        runId,
        `Run ${runId.slice(0, 8)}`,
        messages[0].at,
        messages.at(-1)?.at ?? messages[0].at,
      );
      for (const message of messages)
        insertMessage.run(
          id,
          message.seq,
          message.role,
          message.body,
          message.at,
        );
    }
    db.exec("DROP TABLE chat_messages_legacy;");
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      title TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS chat_messages (
      conversation_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      role TEXT NOT NULL,
      body TEXT NOT NULL,
      at TEXT NOT NULL,
      PRIMARY KEY (conversation_id, seq)
    );
    CREATE INDEX IF NOT EXISTS conversations_by_run
      ON conversations(run_id, updated_at);
  `);

  type StoredMessage = { seq: number; role: string; body: string; at: string };
  type StoredConversation = {
    id: string;
    runId: string;
    title: string;
    createdAt: string;
    updatedAt: string;
  };
  const conversationList = db.prepare(
    `SELECT c.id, c.title, c.created_at AS createdAt, c.updated_at AS updatedAt,
       (SELECT COUNT(*) FROM chat_messages m WHERE m.conversation_id = c.id) AS messages
     FROM conversations c WHERE c.run_id = ?
     ORDER BY c.updated_at DESC, c.rowid DESC`,
  );
  const conversationGet = db.prepare(
    "SELECT id, run_id AS runId, title, created_at AS createdAt, updated_at AS updatedAt FROM conversations WHERE id = ?",
  );
  const conversationLatest = db.prepare(
    "SELECT id FROM conversations WHERE run_id = ? ORDER BY updated_at DESC, rowid DESC LIMIT 1",
  );
  const conversationInsert = db.prepare(
    "INSERT INTO conversations (id, run_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
  );
  const conversationTouch = db.prepare(
    "UPDATE conversations SET updated_at = ? WHERE id = ?",
  );
  const conversationRetitle = db.prepare(
    "UPDATE conversations SET title = ? WHERE id = ?",
  );
  const messageList = db.prepare(
    "SELECT seq, role, body, at FROM chat_messages WHERE conversation_id = ? ORDER BY seq",
  );
  const messageNext = db.prepare(
    "SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM chat_messages WHERE conversation_id = ?",
  );
  const messageInsert = db.prepare(
    "INSERT INTO chat_messages (conversation_id, seq, role, body, at) VALUES (?, ?, ?, ?, ?)",
  );
  const messagePrune = db.prepare(
    "DELETE FROM chat_messages WHERE conversation_id = ? AND seq <= ?",
  );
  const readMessages = (conversationId: string) =>
    (messageList.all(conversationId) as StoredMessage[]).map(
      ({ seq, role, body, at }) => ({
        seq,
        role,
        at,
        ...(JSON.parse(body) as Record<string, unknown>),
      }),
    );
  const createConversation = (runId: string, title = "") => {
    const id = randomUUID();
    const at = new Date().toISOString();
    const trimmed = title.trim().slice(0, 80);
    conversationInsert.run(id, runId, trimmed, at, at);
    return { id, title: trimmed, createdAt: at, updatedAt: at, messages: 0 };
  };
  const appendMessage = (
    conversationId: string,
    role: "user" | "analyst",
    body: unknown,
  ) => {
    const next = (messageNext.get(conversationId) as { next: number }).next;
    const at = new Date().toISOString();
    messageInsert.run(conversationId, next, role, JSON.stringify(body), at);
    if (next > 40) messagePrune.run(conversationId, next - 40);
    conversationTouch.run(at, conversationId);
    if (role === "user") {
      const conversation = conversationGet.get(conversationId) as
        | StoredConversation
        | undefined;
      const text = (body as { text?: unknown } | null)?.text;
      if (conversation && !conversation.title && typeof text === "string")
        conversationRetitle.run(text.trim().slice(0, 60), conversationId);
    }
  };
  const active = new Map<string, AbortController>();
  const capacityListeners = new Set<() => void>();
  const subscribers = new Map<string, Set<(run: Run) => void>>();
  const persist = db.prepare(
    "INSERT INTO runs (id, data) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET data = excluded.data",
  );
  const get = (id: string) => {
    const row = db.prepare("SELECT data FROM runs WHERE id = ?").get(id);
    return row ? (JSON.parse(String(row.data)) as Run) : undefined;
  };
  const byDelivery = db.prepare(
    "SELECT data FROM runs WHERE json_extract(data, '$.trigger.delivery') = ?",
  );
  const recoverable = db.prepare(`
    SELECT data FROM runs
    WHERE json_extract(data, '$.status') = 'Running'
      AND json_extract(data, '$.trigger.delivery') IS NOT NULL
    ORDER BY rowid
  `);
  function fromDelivery(delivery: string) {
    const row = byDelivery.get(delivery);
    return row ? (JSON.parse(String(row.data)) as Run) : undefined;
  }
  const latest = db.prepare(
    "SELECT data FROM runs ORDER BY rowid DESC LIMIT 48",
  );
  const latestForRepo = db.prepare(`
    SELECT data FROM runs
    WHERE coalesce(json_extract(data, '$.repo'), json_extract(data, '$.trigger.repo')) = ?
    ORDER BY rowid DESC LIMIT 48
  `);
  const list = (repo?: string) =>
    (repo ? latestForRepo.all(repo) : latest.all()).map(
      (row) => JSON.parse(String(row.data)) as Run,
    );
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
    if (run.status === "Running" && run.trigger) continue;
    if (run.status === "Running") run.status = "Inconclusive";
    run.publishing = false;
    record(
      run,
      "Runtime restarted before the run completed. A verified issue can be reconciled with publish.",
    );
  }

  function pendingFix(run: Run, reason: string): FixEvidence {
    const context = contextFor(run.operationKey);
    const corrected = correctedFor(run.operationKey);
    const line = lineOf(context.correctedSource, corrected.expression);
    return {
      status: "Fix inconclusive",
      reason,
      consumer: {
        id: corrected.id,
        name: corrected.name,
        expression: corrected.expression,
        source: `fixtures/corrected-consumers.ts:${line} · ${corrected.expression}`,
        revision: context.fixRevision,
        link: "/source/corrected-consumers.ts",
      },
      expected: corrected.expected,
    };
  }

  async function replay(run: Run, signal: AbortSignal, demoSession?: string) {
    const context = contextFor(run.operationKey);
    const definition = context.definition;
    try {
      const resolved = resolver.resolve(
        run.provider,
        run.scenario,
        run.operationKey,
      );
      const [oldSpec, newSpec] = await Promise.all([
        resolver.readSpec(
          run.provider,
          "previous",
          run.scenario,
          signal,
          run.operationKey,
        ),
        resolver.readSpec(
          run.provider,
          "current",
          run.scenario,
          signal,
          run.operationKey,
        ),
      ]);
      run.specs = {
        previous: {
          hash: oldSpec.hash,
          source: oldSpec.source,
          snapshot: oldSpec.snapshot,
          fetchedAt: oldSpec.fetchedAt,
        },
        current: {
          hash: newSpec.hash,
          source: newSpec.source,
          snapshot: newSpec.snapshot,
          fetchedAt: newSpec.fetchedAt,
        },
      };
      run.changes = fieldDelta(
        responseFields(oldSpec.spec, definition.operation),
        responseFields(newSpec.spec, definition.operation),
      );
      signal.throwIfAborted();
      record(
        run,
        `Compared provider OpenAPI snapshots. Removed: ${run.changes.removed.join(", ") || "none"}. Added: ${run.changes.added.join(", ") || "none"}.`,
        "compare",
      );
      record(run, `Planning checks for GET ${definition.operation}.`);
      run.plan = await plan(run.changes, context.consumerCatalog, signal);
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

      for (const [side, target] of [
        ["before", resolved.previous],
        ["after", resolved.current],
      ] as const) {
        const started = performance.now();
        const payload = await readJsonObject(target.payload, signal);
        const ms = Math.round(performance.now() - started);
        const at = new Date().toISOString();
        const ref = payloadRef(payload);
        signal.throwIfAborted();
        for (const id of run.plan.order) {
          const index = definition.probes.findIndex((entry) => entry.id === id);
          if (index < 0) continue;
          const probe = definition.probes[index];
          const actual = probe.read(payload);
          run.probes[index][side] = {
            payload,
            actual: actual ?? null,
            passed: actual === definition.expected,
            ms,
            payloadRef: ref,
            at,
          };
        }
        record(
          run,
          `Replayed both consumer checks against the ${side === "before" ? "previous" : "current"} API over HTTP.`,
          side,
        );
      }

      const legacy = run.probes[0];
      const corrected = correctedFor(run.operationKey);
      const previousPayload = legacy.before?.payload;
      const currentPayload = legacy.after?.payload;
      const side = (
        payload: Record<string, unknown>,
        result: Result | undefined,
      ): CorrectionEvidence => ({
        field: corrected.field,
        expected: corrected.expected,
        actual: corrected.read(payload) ?? null,
        passed: corrected.read(payload) === corrected.expected,
        payloadRef: result?.payloadRef,
        at: result?.at,
      });
      if (previousPayload && currentPayload) {
        const previous: CorrectionEvidence = {
          field: definition.removedField,
          expected: definition.expected,
          actual: legacy.before?.actual ?? null,
          passed: Boolean(legacy.before?.passed),
          payloadRef: legacy.before?.payloadRef,
          at: legacy.before?.at,
        };
        const brokenCurrent: CorrectionEvidence = {
          field: definition.removedField,
          expected: definition.expected,
          actual: legacy.after?.actual ?? null,
          passed: Boolean(legacy.after?.passed),
          payloadRef: legacy.after?.payloadRef,
          at: legacy.after?.at,
        };
        const fixedCurrent = side(currentPayload, legacy.after);
        const verdict = verifyCorrection({
          legacy: {
            field: definition.removedField,
            expected: definition.expected,
            before: {
              payload: previousPayload,
              actual: legacy.before?.actual,
              passed: Boolean(legacy.before?.passed),
            },
            after: {
              payload: currentPayload,
              actual: legacy.after?.actual,
              passed: Boolean(legacy.after?.passed),
            },
          },
          corrected: {
            field: corrected.field,
            expected: corrected.expected,
            before: {
              payload: previousPayload,
              actual: corrected.read(previousPayload) ?? null,
              passed: corrected.read(previousPayload) === corrected.expected,
            },
            after: {
              payload: currentPayload,
              actual: corrected.read(currentPayload) ?? null,
              passed: corrected.read(currentPayload) === corrected.expected,
            },
          },
          changes: run.changes ?? { removed: [], added: [] },
        });
        const resolvedPrevious = resolver.resolve(
          run.provider,
          run.scenario,
          run.operationKey,
        );
        run.fix = {
          ...pendingFix(run, verdict.reason),
          status: verdict.status,
          reason: verdict.reason,
          previous,
          brokenCurrent,
          fixedCurrent,
          payloads: {
            previous: {
              ref: payloadRef(previousPayload),
              version: run.scenario === "baseline" ? "unstable" : "previous",
              link: resolvedPrevious.previous.payload,
            },
            current: {
              ref: payloadRef(currentPayload),
              version: run.scenario,
              link: resolvedPrevious.current.payload,
            },
          },
          ...(verdict.status === "Fix verified"
            ? { verifiedAt: verdict.verifiedAt }
            : {}),
        };
        record(run, `${run.fix.status}: ${run.fix.reason}`);
      } else {
        run.fix = pendingFix(
          run,
          "The current or previous payload was unavailable, so the correction is inconclusive.",
        );
      }

      const afterPayload = legacy.after?.payload;
      const confirmed =
        legacy.before?.passed &&
        legacy.after?.passed === false &&
        legacy.after.actual === null &&
        run.changes.removed.includes(definition.removedField) &&
        afterPayload !== undefined &&
        !Object.hasOwn(afterPayload, definition.removedField);
      signal.throwIfAborted();
      if (confirmed) {
        const identity = [
          run.provider,
          definition.operation,
          run.changes,
          legacy.id,
          context.revision,
        ];
        if (demoSession) identity.push(demoSession);
        const hash = digest(JSON.stringify(identity));
        const fingerprint = demoSession ? `demo:${hash}` : hash;
        const id = hash.slice(0, 16);
        const fixLines =
          run.fix?.status === "Fix verified"
            ? [
                `Fix verified: corrected consumer reads ${corrected.field} and passes against the identical current payload.`,
                `Corrected source: fixtures/corrected-consumers.ts (revision ${context.fixRevision.slice(0, 12)}), payload ${run.fix.payloads?.current?.ref ?? "unknown"}.`,
              ]
            : [];
        const draft = redact(
          [
            definition.issueTitle,
            `GET ${definition.operation}`,
            legacy.source,
            `Consumer revision: ${context.revision}`,
            `Previous API: PASS, ${sanitizeEvidence(legacy.before?.payload)}`,
            `Current API: FAIL, expected ${definition.expected}, ${sanitizeEvidence(legacy.after?.payload)}`,
            ...fixLines,
            `Suggested migration: ${definition.migration}.`,
          ].join("\n"),
        );
        db.exec("BEGIN IMMEDIATE");
        try {
          const result = db
            .prepare("INSERT OR IGNORE INTO issues VALUES (?, ?, ?, ?)")
            .run(id, fingerprint, definition.issueTitle, draft);
          run.issue = {
            id,
            title: definition.issueTitle,
            draft,
            reused: result.changes === 0,
          };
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
      const message = signal.aborted
        ? "Run cancelled before issue creation."
        : error instanceof Error
          ? error.message
          : "Replay failed.";
      run.fix ??= pendingFix(run, message);
      record(run, message);
    } finally {
      active.delete(run.id);
      for (const notify of capacityListeners) notify();
    }
  }

  function launch(run: Run, message: string, demoSession?: string) {
    const controller = new AbortController();
    record(run, message);
    active.set(run.id, controller);
    void replay(run, controller.signal, demoSession);
    return run;
  }

  function stop(run: Run | undefined): boolean {
    if (run?.status !== "Running") return false;
    const controller = active.get(run.id);
    if (controller) controller.abort();
    else if (run.trigger) {
      run.status = "Stopped";
      record(run, "Interrupted webhook replay cancelled before recovery.");
    } else return false;
    return true;
  }

  return {
    get,
    list,
    fromDelivery,
    onCapacity(notify: () => void) {
      capacityListeners.add(notify);
      return () => capacityListeners.delete(notify);
    },
    issue,
    conversations(runId: string) {
      return conversationList.all(runId) as Array<
        Omit<StoredConversation, "runId"> & { messages: number }
      >;
    },
    conversation(id: string) {
      return conversationGet.get(id) as StoredConversation | undefined;
    },
    conversationLatest(runId: string) {
      const row = conversationLatest.get(runId) as { id: string } | undefined;
      return row
        ? (conversationGet.get(row.id) as StoredConversation)
        : undefined;
    },
    createConversation,
    messages: readMessages,
    appendMessage,
    chat(runId: string) {
      const row = conversationLatest.get(runId) as { id: string } | undefined;
      return row ? readMessages(row.id) : [];
    },
    appendChat(runId: string, role: "user" | "analyst", body: unknown) {
      const row = conversationLatest.get(runId) as { id: string } | undefined;
      appendMessage(row?.id ?? createConversation(runId).id, role, body);
    },
    draft(id: string) {
      const run = get(id);
      if (!github || run?.status !== "Break verified" || !run.issue) return;
      return github.adapter.draft(run.issue);
    },
    publish,
    /**
     * Record a replay another engine already finished — a watched repository's
     * declared checks — so the ledger, the charts and the event stream read one
     * run shape regardless of which engine produced the verdict.
     */
    attach(run: Run) {
      persist.run(run.id, JSON.stringify(run));
      for (const notify of subscribers.get(run.id) ?? []) notify(run);
      return run;
    },
    start(
      scenario: Scenario,
      demoSession?: string,
      origin = "event",
      selection: {
        provider?: ProviderId;
        operation?: OperationKey;
        trigger?: Run["trigger"];
      } = {},
    ) {
      if (selection.trigger) {
        const existing = fromDelivery(selection.trigger.delivery);
        if (existing) return existing;
      }
      if (active.size >= 4) return;
      const provider = selection.provider ?? "shipment";
      const operationKey = selection.operation ?? operationFor(provider).key;
      resolver.resolve(provider, scenario, operationKey);
      const context = contextFor(operationKey);
      const definition = context.definition;
      const run: Run = {
        id: randomUUID(),
        origin: "sandbox",
        trigger: selection.trigger,
        scenario,
        provider,
        operationKey,
        operation: definition.operation,
        revision: context.revision,
        fixRevision: context.fixRevision,
        status: "Running",
        events: [],
        probes: definition.probes.map(({ id, name, expression }) => ({
          id,
          name,
          source: `fixtures/${definition.sourceName}:${lineOf(context.source, expression)} · ${expression}`,
          expected: definition.expected,
        })),
      };
      return launch(
        run,
        selection.trigger
          ? `GitHub ${selection.trigger.event} received for ${selection.trigger.repo}.`
          : `${origin === "schedule" ? "Scheduled" : "Provider"} release event received for ${scenario} on ${definition.label}.`,
        demoSession,
      );
    },
    resumeWebhookRuns() {
      for (const row of recoverable.all()) {
        const run = JSON.parse(String(row.data)) as Run;
        if (active.has(run.id)) continue;
        if (active.size >= 4) break;
        const context = contextFor(run.operationKey);
        if (
          run.revision !== context.revision ||
          run.fixRevision !== context.fixRevision
        ) {
          run.status = "Inconclusive";
          record(run, "Runtime restarted with a different consumer revision.");
          continue;
        }
        run.events = run.events.slice(0, 1);
        run.probes = run.probes.map(({ id, name, source, expected }) => ({
          id,
          name,
          source,
          expected,
        }));
        delete run.specs;
        delete run.changes;
        delete run.plan;
        delete run.fix;
        launch(run, "Runtime restarted. Replaying the original webhook run.");
      }
    },
    stop(id: string) {
      return stop(get(id));
    },
    stopAll() {
      let count = active.size;
      for (const controller of active.values()) controller.abort();
      for (const row of recoverable.all()) {
        const run = JSON.parse(String(row.data)) as Run;
        if (!active.has(run.id) && stop(run)) count++;
      }
      return count;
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
