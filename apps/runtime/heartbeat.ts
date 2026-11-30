/**
 * Operator heartbeat.
 *
 * A fixed URL is pinged once after the runtime is listening and then on a
 * fixed interval. Requests never overlap, each has its own timeout, the timer
 * is unreferenced, and close() aborts both timer and request. The external
 * monitor owns missed-heartbeat detection.
 */

export type HeartbeatConfig = {
  url: string;
  intervalMs: number;
  timeoutMs: number;
};

export function heartbeatConfig(
  env: NodeJS.ProcessEnv,
): HeartbeatConfig | undefined {
  const value = env.REDPOLL_HEARTBEAT_URL?.trim();
  if (!value) return;
  const url = new URL(value);
  const loopback = ["127.0.0.1", "::1", "[::1]", "localhost"].includes(
    url.hostname,
  );
  if (
    (url.protocol !== "https:" && !(loopback && url.protocol === "http:")) ||
    url.username ||
    url.password ||
    url.hash
  )
    throw new Error(
      "REDPOLL_HEARTBEAT_URL must use HTTPS, or loopback HTTP, without credentials or a fragment.",
    );
  const interval = Number(env.REDPOLL_HEARTBEAT_INTERVAL_MS ?? 60_000);
  const timeout = Number(env.REDPOLL_HEARTBEAT_TIMEOUT_MS ?? 5000);
  if (!Number.isFinite(interval) || interval < 1000 || interval > 3_600_000)
    throw new Error(
      "REDPOLL_HEARTBEAT_INTERVAL_MS must be between 1000 and 3600000.",
    );
  if (!Number.isFinite(timeout) || timeout < 500 || timeout > 60_000)
    throw new Error(
      "REDPOLL_HEARTBEAT_TIMEOUT_MS must be between 500 and 60000.",
    );
  return { url: url.href, intervalMs: interval, timeoutMs: timeout };
}

export type Heartbeat = {
  start: () => void;
  close: () => void;
  status: () => HeartbeatStatus;
};

export type HeartbeatStatus = {
  attempts: number;
  failures: number;
  lastAt: string | null;
  lastOk: boolean | null;
  lastStatus: number | null;
  running: boolean;
};

export function createHeartbeat(options: {
  config: HeartbeatConfig;
  request?: typeof fetch;
  schedule?: (task: () => void, ms: number) => unknown;
  cancel?: (handle: unknown) => void;
  now?: () => number;
  log?: (event: Record<string, unknown>) => void;
  alert?: (event: Record<string, unknown>) => void;
}): Heartbeat {
  const request = options.request ?? fetch;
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
  const { url, intervalMs, timeoutMs } = options.config;
  const controller = new AbortController();
  let timer: unknown;
  let inFlight = false;
  let closed = false;
  let attempts = 0;
  let failures = 0;
  let lastAt: string | null = null;
  let lastOk: boolean | null = null;
  let lastStatus: number | null = null;

  async function ping(): Promise<void> {
    if (closed || inFlight) return;
    inFlight = true;
    attempts += 1;
    const started = now();
    try {
      const response = await request(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ at: new Date(started).toISOString() }),
        redirect: "error",
        signal: AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(timeoutMs),
        ]),
      });
      await response.body?.cancel().catch(() => {});
      lastStatus = response.status;
      lastOk = response.ok;
      lastAt = new Date(now()).toISOString();
      if (response.ok) {
        log({
          event: "heartbeat",
          ok: true,
          status: response.status,
          durationMs: Math.round(now() - started),
        });
      } else {
        failures += 1;
        const detail = `Heartbeat returned HTTP ${response.status}.`;
        log({
          event: "heartbeat",
          ok: false,
          status: response.status,
          durationMs: Math.round(now() - started),
          detail,
        });
        alert({
          event: "heartbeat-failed",
          detail,
          status: response.status,
          attempts,
        });
      }
    } catch (error) {
      failures += 1;
      lastOk = false;
      lastAt = new Date(now()).toISOString();
      const detail =
        error instanceof Error ? error.message : "heartbeat failed";
      log({
        event: "heartbeat",
        ok: false,
        durationMs: Math.round(now() - started),
        detail,
      });
      alert({ event: "heartbeat-failed", detail, attempts });
    } finally {
      inFlight = false;
    }
  }

  function cycle(): void {
    if (closed) return;
    void ping().finally(() => {
      if (!closed) timer = schedule(cycle, intervalMs);
    });
  }

  return {
    start() {
      if (closed) return;
      log({
        event: "heartbeat-start",
        intervalMs,
        timeoutMs,
        host: new URL(url).host,
      });
      cycle();
    },
    close() {
      closed = true;
      if (timer !== undefined) cancel(timer);
      timer = undefined;
      controller.abort();
    },
    status: (): HeartbeatStatus => ({
      attempts,
      failures,
      lastAt,
      lastOk,
      lastStatus,
      running: inFlight,
    }),
  };
}
