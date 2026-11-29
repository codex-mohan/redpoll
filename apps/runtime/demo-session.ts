import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { DatabaseSync } from "node:sqlite";

const cookieName = "redpoll_session";
const sessionId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const hour = 60 * 60 * 1000;

export function demoOrigin(value?: string) {
  if (!value) return;
  const url = new URL(value);
  if (
    (url.protocol !== "https:" &&
      !(url.protocol === "http:" && url.hostname === "127.0.0.1")) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new Error(
      "REDPOLL_PUBLIC_ORIGIN must be an HTTPS origin or an HTTP loopback origin.",
    );
  }
  return url;
}

export function demoSessions(db: DatabaseSync, secure: boolean) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS demo_runs (
      run_id TEXT PRIMARY KEY, session TEXT NOT NULL, started INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS demo_runs_session ON demo_runs(session, started);
    CREATE INDEX IF NOT EXISTS demo_runs_started ON demo_runs(started);
  `);
  const owns = db.prepare(
    "SELECT 1 FROM demo_runs WHERE run_id = ? AND session = ?",
  );
  const latest = db.prepare(`
    SELECT data FROM runs JOIN demo_runs ON runs.id = demo_runs.run_id
    WHERE session = ? ORDER BY runs.rowid DESC LIMIT 48
  `);
  const receipt = db.prepare(`
    SELECT 1 FROM demo_runs JOIN runs ON runs.id = demo_runs.run_id
    WHERE session = ? AND json_extract(data, '$.issue.id') = ? LIMIT 1
  `);
  const sessionBudget = db.prepare(
    "SELECT count(*) AS n FROM demo_runs WHERE session = ? AND started >= ?",
  );
  const globalBudget = db.prepare(
    "SELECT count(*) AS n FROM demo_runs WHERE started >= ?",
  );
  const add = db.prepare("INSERT INTO demo_runs VALUES (?, ?, ?)");
  let nextCleanup = 0;

  return {
    identify(req: IncomingMessage) {
      const token = req.headers.cookie
        ?.split(";")
        .map((part) => part.trim())
        .find((part) => part.startsWith(`${cookieName}=`))
        ?.slice(cookieName.length + 1);
      return token && sessionId.test(token) ? token : undefined;
    },
    cookie() {
      return `${cookieName}=${randomUUID()}; Path=/; HttpOnly; SameSite=Strict; Max-Age=86400${secure ? "; Secure" : ""}`;
    },
    owns: (session: string, run: string) => Boolean(owns.get(run, session)),
    list: (session: string) =>
      latest.all(session).map(({ data }) => JSON.parse(String(data))),
    hasReceipt: (session: string, issue: string) =>
      Boolean(receipt.get(session, issue)),
    add: (session: string, run: string) => add.run(run, session, Date.now()),
    exceeded(session: string) {
      const now = Date.now();
      if (now >= nextCleanup) {
        const cutoff = now - 24 * hour;
        db.exec("BEGIN IMMEDIATE");
        try {
          db.prepare(
            `DELETE FROM runs WHERE id IN (SELECT run_id FROM demo_runs WHERE started < ?)`,
          ).run(cutoff);
          db.prepare("DELETE FROM demo_runs WHERE started < ?").run(cutoff);
          db.prepare(`DELETE FROM issues WHERE fingerprint LIKE 'demo:%'
            AND NOT EXISTS (SELECT 1 FROM runs WHERE json_extract(data, '$.issue.id') = issues.id)`).run();
          db.exec("COMMIT");
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
        nextCleanup = now + hour;
      }
      return (
        Number(sessionBudget.get(session, now - hour)?.n) >= 12 ||
        Number(globalBudget.get(now - 60_000)?.n) >= 30
      );
    },
  };
}
