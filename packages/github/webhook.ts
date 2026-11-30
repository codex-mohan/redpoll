import { createHmac, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import type { ReviewOutcome } from "./review.ts";

/**
 * GitHub webhook intake.
 *
 * The signature is computed over the exact raw body. Deliveries are recorded
 * in SQLite before dispatch and survive a restart; a repeated delivery id is
 * acknowledged without starting a second run or review. An explicit
 * redelivery can requeue a failed pull request review.
 */

export const WEBHOOK_BODY_LIMIT = 1024 * 1024;

export function verifyWebhookSignature(
  secret: string,
  raw: Buffer,
  header: string | undefined,
): boolean {
  if (!header) return false;
  const match = /^sha256=([a-f\d]{64})$/i.exec(header.trim());
  if (!match) return false;
  const provided = Buffer.from(match[1], "hex");
  const expected = createHmac("sha256", secret).update(raw).digest();
  return (
    provided.length === expected.length && timingSafeEqual(provided, expected)
  );
}

export async function readRawBody(
  req: IncomingMessage,
  limit = WEBHOOK_BODY_LIMIT,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.byteLength;
    if (size > limit)
      throw new Error("Webhook payload exceeds its byte limit.");
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

export type WebhookRecord = {
  delivery: string;
  event: string;
  action: string | null;
  repo: string;
  payload: string;
  status: "pending" | "processed" | "ignored" | "failed";
  detail: string | null;
  receivedAt: string;
  processedAt: string | null;
  runId: string | null;
};

export type WebhookIntake = {
  accept: (input: {
    delivery: string;
    event: string;
    action?: string;
    repo: string;
    payload: unknown;
  }) => { duplicate: boolean; requeued: boolean; record: WebhookRecord };
  mark: (
    delivery: string,
    status: WebhookRecord["status"],
    detail?: string,
    runId?: string,
  ) => void;
  get: (delivery: string) => WebhookRecord | undefined;
  pending: () => WebhookRecord[];
  pendingCount: () => number;
  list: () => WebhookRecord[];
};

export function createWebhookIntake(
  database: DatabaseSync,
  now = () => new Date().toISOString(),
): WebhookIntake {
  database.exec(`
    CREATE TABLE IF NOT EXISTS webhook_deliveries (
      delivery TEXT PRIMARY KEY,
      event TEXT NOT NULL,
      action TEXT,
      repo TEXT NOT NULL,
      payload TEXT NOT NULL,
      status TEXT NOT NULL,
      detail TEXT,
      received_at TEXT NOT NULL,
      processed_at TEXT,
      run_id TEXT
    );
    CREATE INDEX IF NOT EXISTS webhook_pending
      ON webhook_deliveries(status, received_at);
  `);
  if (
    !database
      .prepare("PRAGMA table_info(webhook_deliveries)")
      .all()
      .some(({ name }) => name === "run_id")
  )
    database.exec("ALTER TABLE webhook_deliveries ADD COLUMN run_id TEXT");
  type Row = {
    delivery: string;
    event: string;
    action: string | null;
    repo: string;
    payload: string;
    status: WebhookRecord["status"];
    detail: string | null;
    received_at: string;
    processed_at: string | null;
    run_id: string | null;
  };
  const view = (row: Row): WebhookRecord => ({
    delivery: row.delivery,
    event: row.event,
    action: row.action,
    repo: row.repo,
    payload: row.payload,
    status: row.status,
    detail: row.detail,
    receivedAt: row.received_at,
    processedAt: row.processed_at,
    runId: row.run_id,
  });
  const read = (delivery: string) =>
    database
      .prepare("SELECT * FROM webhook_deliveries WHERE delivery = ?")
      .get(delivery) as Row | undefined;
  const insert = database.prepare(`
    INSERT OR IGNORE INTO webhook_deliveries
      (delivery, event, action, repo, payload, status, detail, received_at, processed_at)
    VALUES (?, ?, ?, ?, ?, 'pending', NULL, ?, NULL)
  `);
  const update = database.prepare(
    "UPDATE webhook_deliveries SET status = ?, detail = ?, processed_at = ?, run_id = ? WHERE delivery = ?",
  );
  const requeue = database.prepare(`
    UPDATE webhook_deliveries SET status = 'pending', detail = NULL, processed_at = NULL, run_id = NULL
    WHERE delivery = ? AND status = 'failed' AND event = 'pull_request'
      AND repo = ? AND action IS ? AND payload = ?
  `);
  const countPending = database.prepare(
    "SELECT count(*) AS count FROM webhook_deliveries WHERE status = 'pending'",
  );
  const list = (status?: WebhookRecord["status"]) =>
    (
      (status
        ? database
            .prepare(
              "SELECT * FROM webhook_deliveries WHERE status = ? ORDER BY received_at",
            )
            .all(status)
        : database
            .prepare("SELECT * FROM webhook_deliveries ORDER BY received_at")
            .all()) as Row[]
    ).map(view);

  return {
    accept({ delivery, event, action, repo, payload }) {
      const at = now();
      const serialized = JSON.stringify(payload);
      const result = insert.run(
        delivery,
        event,
        action ?? null,
        repo,
        serialized,
        at,
      );
      const requeued =
        result.changes === 0 &&
        event === "pull_request" &&
        requeue.run(delivery, repo, action ?? null, serialized).changes === 1;
      const record = read(delivery);
      if (!record) throw new Error("Webhook delivery was not recorded.");
      return {
        duplicate: result.changes === 0,
        requeued,
        record: view(record),
      };
    },
    mark(delivery, status, detail, runId) {
      update.run(status, detail ?? null, now(), runId ?? null, delivery);
    },
    get(delivery) {
      const row = read(delivery);
      return row ? view(row) : undefined;
    },
    pending: () => list("pending"),
    pendingCount: () => Number(countPending.get()?.count ?? 0),
    list: () => list(),
  };
}

export function reviewDeliveryResult(outcome: ReviewOutcome) {
  if (outcome.state === "skipped")
    return {
      status: "ignored" as const,
      detail: outcome.reason,
      runId: undefined,
    };
  const writes = Object.entries(outcome.writes ?? {})
    .filter(([, state]) => state !== undefined)
    .map(([name, state]) => `${name}: ${state}`)
    .join(", ");
  const detail =
    outcome.state === "pending"
      ? `Review recorded. ${outcome.reason}`
      : `Review recorded: ${outcome.verdict}. Comment ${outcome.state === "commented" ? "posted" : "updated"}.`;
  return {
    status: "processed" as const,
    detail: writes ? `${detail} GitHub writes: ${writes}.` : detail,
    runId: outcome.runId,
  };
}
