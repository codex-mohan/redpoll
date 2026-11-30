import type { DatabaseSync } from "node:sqlite";

/**
 * Supervised GitHub writes.
 *
 * Issues, pull-request comments and check runs share one durable outbox. Each
 * fingerprint is serialized, every attempt is persisted with its next attempt
 * time, retries survive a restart, and terminal failures emit one alert.
 * Handlers do the remote read-back themselves before repeating a write.
 */

export const DEFAULT_RETRY_DELAYS = [
  30_000, 60_000, 120_000, 240_000, 480_000, 900_000, 900_000,
] as const;

export type WriteKind = "issue" | "comment" | "check";
export type WriteState = "queued" | "running" | "retry" | "done" | "terminal";

export type WriteOutcome =
  | { outcome: "done"; detail?: string; value?: unknown }
  | { outcome: "retry"; detail: string }
  | { outcome: "terminal"; detail: string };

export type WriteHandler = (context: {
  payload: Record<string, unknown>;
  attempt: number;
  signal: AbortSignal;
}) => Promise<WriteOutcome>;

export type WriteRecord = {
  fingerprint: string;
  kind: WriteKind;
  repo: string;
  target: string;
  state: WriteState;
  attempts: number;
  nextAt: string | null;
  detail: string | null;
  result: unknown;
  createdAt: string;
  updatedAt: string;
};

export type WriteResult = {
  state: WriteState;
  attempts: number;
  nextAt?: string;
  detail?: string;
  value?: unknown;
};

export type WriteIntent = {
  kind: WriteKind;
  fingerprint: string;
  repo: string;
  target: string;
  payload: Record<string, unknown>;
  force?: boolean;
};

export type WriteSupervisor = {
  register: (kind: WriteKind, handler: WriteHandler) => void;
  enqueue: (input: WriteIntent) => Promise<WriteResult>;
  enqueueBatch: (inputs: readonly WriteIntent[]) => Promise<WriteResult[]>;
  retry: (fingerprint: string) => Promise<WriteResult>;
  resume: () => Promise<void>;
  pause: (abortActive?: boolean) => void;
  get: (fingerprint: string) => WriteRecord | undefined;
  list: () => WriteRecord[];
  recent: (limit: number) => WriteRecord[];
  close: () => void;
};

export function createWriteSupervisor(
  database: DatabaseSync,
  options: {
    delays?: readonly number[];
    handlers?: Partial<Record<WriteKind, WriteHandler>>;
    now?: () => number;
    schedule?: (task: () => void, ms: number) => unknown;
    cancel?: (handle: unknown) => void;
    log?: (event: Record<string, unknown>) => void;
    alert?: (event: Record<string, unknown>) => void;
  } = {},
): WriteSupervisor {
  const delays = options.delays ?? DEFAULT_RETRY_DELAYS;
  const now = options.now ?? Date.now;
  const schedule =
    options.schedule ??
    ((task: () => void, ms: number) => {
      const handle = setTimeout(task, ms);
      handle.unref?.();
      return handle;
    });
  const cancel =
    options.cancel ??
    ((handle: unknown) => clearTimeout(handle as NodeJS.Timeout));
  const log = options.log ?? ((event) => console.log(JSON.stringify(event)));
  const alert =
    options.alert ?? ((event) => console.warn(JSON.stringify(event)));
  const handlers = new Map<WriteKind, WriteHandler>(
    Object.entries(options.handlers ?? {}) as Array<[WriteKind, WriteHandler]>,
  );
  const timers = new Map<string, unknown>();
  const chains = new Map<string, Promise<WriteResult>>();
  const aborts = new Map<string, AbortController>();
  let closed = false;
  let paused = false;

  database.exec(`
    CREATE TABLE IF NOT EXISTS github_writes (
      fingerprint TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      repo TEXT NOT NULL,
      target TEXT NOT NULL,
      payload TEXT NOT NULL,
      state TEXT NOT NULL,
      attempts INTEGER NOT NULL,
      next_at INTEGER,
      detail TEXT,
      result TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS github_writes_due
      ON github_writes(state, next_at);
  `);

  type Row = {
    fingerprint: string;
    kind: string;
    repo: string;
    target: string;
    payload: string;
    state: string;
    attempts: number;
    next_at: number | null;
    detail: string | null;
    result: string | null;
    created_at: number;
    updated_at: number;
  };

  const read = (fingerprint: string) =>
    database
      .prepare("SELECT * FROM github_writes WHERE fingerprint = ?")
      .get(fingerprint) as Row | undefined;
  const readAll = () =>
    database
      .prepare("SELECT * FROM github_writes ORDER BY updated_at DESC")
      .all() as Row[];
  const readRecent = database.prepare(`
    SELECT * FROM github_writes
    ORDER BY CASE state WHEN 'running' THEN 0 WHEN 'queued' THEN 1 WHEN 'retry' THEN 2 ELSE 3 END,
      updated_at DESC, fingerprint
    LIMIT ?
  `);
  const insert = database.prepare(`
    INSERT INTO github_writes
      (fingerprint, kind, repo, target, payload, state, attempts, next_at, detail, result, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const update = database.prepare(`
    UPDATE github_writes
    SET state = ?, attempts = ?, next_at = ?, detail = ?, result = ?, updated_at = ?
    WHERE fingerprint = ?
  `);

  const view = (row: Row): WriteRecord => ({
    fingerprint: row.fingerprint,
    kind: row.kind as WriteKind,
    repo: row.repo,
    target: row.target,
    state: row.state as WriteState,
    attempts: row.attempts,
    nextAt: row.next_at === null ? null : new Date(row.next_at).toISOString(),
    detail: row.detail,
    result: row.result ? (JSON.parse(row.result) as unknown) : undefined,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  });

  function clearTimer(fingerprint: string) {
    const handle = timers.get(fingerprint);
    if (handle !== undefined) {
      cancel(handle);
      timers.delete(fingerprint);
    }
  }

  function scheduleAttempt(fingerprint: string, at: number) {
    clearTimer(fingerprint);
    if (closed || paused) return;
    const delay = Math.max(0, at - now());
    timers.set(
      fingerprint,
      schedule(() => {
        timers.delete(fingerprint);
        void attempt(fingerprint, false).catch(() => {});
      }, delay),
    );
  }

  async function attempt(
    fingerprint: string,
    force: boolean,
  ): Promise<WriteResult> {
    const pending = chains.get(fingerprint);
    if (pending) return pending;
    const row = read(fingerprint);
    if (!row)
      return { state: "terminal", attempts: 0, detail: "Unknown write." };
    if (row.state === "done")
      return {
        state: "done",
        attempts: row.attempts,
        value: row.result ? (JSON.parse(row.result) as unknown) : undefined,
      };
    if (paused || closed)
      return {
        state: row.state as WriteState,
        attempts: row.attempts,
        detail: "GitHub writes are paused.",
      };
    const handler = handlers.get(row.kind as WriteKind);
    if (!handler)
      return {
        state: "terminal",
        attempts: row.attempts,
        detail: `No handler is registered for ${row.kind}.`,
      };
    if (!force && row.next_at !== null && row.next_at > now()) {
      scheduleAttempt(fingerprint, row.next_at);
      return {
        state: "retry",
        attempts: row.attempts,
        nextAt: new Date(row.next_at).toISOString(),
        detail: row.detail ?? undefined,
      };
    }
    clearTimer(fingerprint);
    const controller = new AbortController();
    aborts.set(fingerprint, controller);
    const run = (async (): Promise<WriteResult> => {
      let attempts = row.attempts;
      while (!closed && attempts < 8) {
        attempts += 1;
        update.run(
          "running",
          attempts,
          null,
          row.detail,
          row.result,
          now(),
          fingerprint,
        );
        log({
          event: "github-write-attempt",
          kind: row.kind,
          fingerprint,
          attempt: attempts,
          repo: row.repo,
        });
        let outcome: WriteOutcome;
        try {
          outcome = await handler({
            payload: JSON.parse(row.payload) as Record<string, unknown>,
            attempt: attempts,
            signal: controller.signal,
          });
        } catch (error) {
          outcome = {
            outcome: "retry",
            detail: error instanceof Error ? error.message : "Write failed.",
          };
        }
        if (closed)
          return { state: "queued", attempts, detail: "Supervisor closed." };
        // A confirmed response can still be saved after Stop. An interrupted
        // request keeps its intent so a later resume can reconcile it.
        if (controller.signal.aborted && outcome.outcome !== "done") {
          const detail = "GitHub write interrupted. Resume to reconcile it.";
          update.run(
            "queued",
            row.attempts,
            null,
            detail,
            null,
            now(),
            fingerprint,
          );
          scheduleAttempt(fingerprint, now());
          return { state: "queued", attempts: row.attempts, detail };
        }
        if (outcome.outcome === "done") {
          const result = JSON.stringify(outcome.value ?? null);
          update.run(
            "done",
            attempts,
            null,
            outcome.detail ?? null,
            result,
            now(),
            fingerprint,
          );
          log({
            event: "github-write-done",
            kind: row.kind,
            fingerprint,
            attempt: attempts,
          });
          return {
            state: "done",
            attempts,
            detail: outcome.detail,
            value: outcome.value,
          };
        }
        if (outcome.outcome === "terminal" || attempts >= 8) {
          const detail =
            outcome.outcome === "terminal"
              ? outcome.detail
              : `Retries exhausted: ${outcome.detail}`;
          update.run(
            "terminal",
            attempts,
            null,
            detail,
            null,
            now(),
            fingerprint,
          );
          alert({
            event: "github-write-terminal",
            kind: row.kind,
            fingerprint,
            repo: row.repo,
            target: row.target,
            attempts,
            detail,
          });
          log({
            event: "github-write-terminal",
            kind: row.kind,
            fingerprint,
            attempt: attempts,
          });
          return {
            state: "terminal",
            attempts,
            detail,
          };
        }
        const nextAt = now() + delays[attempts - 1];
        update.run(
          "retry",
          attempts,
          nextAt,
          outcome.detail,
          null,
          now(),
          fingerprint,
        );
        log({
          event: "github-write-retry",
          kind: row.kind,
          fingerprint,
          attempt: attempts,
          nextAt: new Date(nextAt).toISOString(),
        });
        scheduleAttempt(fingerprint, nextAt);
        return {
          state: "retry",
          attempts,
          nextAt: new Date(nextAt).toISOString(),
          detail: outcome.detail,
        };
      }
      return {
        state: "terminal",
        attempts,
        detail: "Supervisor closed.",
      };
    })().finally(() => {
      aborts.delete(fingerprint);
      chains.delete(fingerprint);
    });
    chains.set(fingerprint, run);
    return run;
  }

  function stage(input: WriteIntent) {
    const existing = read(input.fingerprint);
    if (!existing) {
      const at = now();
      insert.run(
        input.fingerprint,
        input.kind,
        input.repo,
        input.target,
        JSON.stringify(input.payload),
        "queued",
        0,
        null,
        null,
        null,
        at,
        at,
      );
    }
  }

  function enqueue(input: WriteIntent) {
    stage(input);
    return attempt(input.fingerprint, Boolean(input.force));
  }

  async function enqueueBatch(inputs: readonly WriteIntent[]) {
    database.exec("BEGIN IMMEDIATE");
    try {
      for (const input of inputs) stage(input);
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
    return Promise.all(
      inputs.map((input) => attempt(input.fingerprint, Boolean(input.force))),
    );
  }

  async function resume(): Promise<void> {
    if (closed) return;
    paused = false;
    for (const row of readAll()) {
      if (row.state === "done" || row.state === "terminal") continue;
      if (!handlers.has(row.kind as WriteKind)) continue;
      const at = row.next_at ?? now();
      if (at <= now()) void attempt(row.fingerprint, true).catch(() => {});
      else scheduleAttempt(row.fingerprint, at);
    }
  }

  return {
    register(kind, handler) {
      handlers.set(kind, handler);
    },
    enqueue,
    enqueueBatch,
    retry(fingerprint) {
      return attempt(fingerprint, true);
    },
    resume,
    pause(abortActive = false) {
      paused = true;
      for (const fingerprint of timers.keys()) clearTimer(fingerprint);
      if (abortActive)
        for (const controller of aborts.values()) controller.abort();
    },
    get(fingerprint) {
      const row = read(fingerprint);
      return row ? view(row) : undefined;
    },
    list: () => readAll().map(view),
    recent: (limit) => (readRecent.all(limit) as Row[]).map(view),
    close() {
      closed = true;
      for (const fingerprint of timers.keys()) clearTimer(fingerprint);
      for (const controller of aborts.values()) controller.abort();
      aborts.clear();
    },
  };
}
