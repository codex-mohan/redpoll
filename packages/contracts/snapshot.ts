import { createHash } from "node:crypto";

/**
 * Pinned OpenAPI snapshots.
 *
 * Operators name allowlisted URLs in `REDPOLL_SPEC_SOURCES`. A run can only
 * ask for a registered name, never a URL, so the public browser endpoint
 * cannot turn Redpoll into a proxy. Requests are bounded, conditional and
 * cached by content hash.
 */

export type SnapshotSource = { name: string; url: string };
export type SnapshotCache = {
  sources: () => SnapshotSource[];
  has: (name: string) => boolean;
  load: (name: string, signal: AbortSignal) => Promise<Snapshot>;
  parsed: (hash: string) => Snapshot | undefined;
};

export type Snapshot = {
  name: string;
  url: string;
  hash: string;
  spec: Record<string, unknown>;
  etag?: string;
  lastModified?: string;
  fetchedAt: string;
  notModified: boolean;
};

const namePattern = /^[a-z0-9][a-z0-9-]{0,63}$/;

function endpoint(value: string): URL {
  const url = new URL(value);
  const loopback = ["127.0.0.1", "::1", "[::1]", "localhost"].includes(
    url.hostname,
  );
  if (
    (url.protocol !== "https:" && !(loopback && url.protocol === "http:")) ||
    url.username ||
    url.password ||
    url.hash
  ) {
    throw new Error(
      "Snapshot sources must use HTTPS, or loopback HTTP, without credentials or fragments.",
    );
  }
  return url;
}

/** `name=https://host/openapi.json,name2=https://host/openapi.json` */
export function parseSnapshotSources(value?: string): SnapshotSource[] {
  if (!value?.trim()) return [];
  const sources = value
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const separator = entry.indexOf("=");
      if (separator < 1)
        throw new Error(
          "REDPOLL_SPEC_SOURCES entries must be name=https://… pairs.",
        );
      const name = entry.slice(0, separator).trim().toLowerCase();
      const url = endpoint(entry.slice(separator + 1).trim()).href;
      if (!namePattern.test(name))
        throw new Error(`Invalid snapshot name ${name}.`);
      return { name, url };
    });
  if (new Set(sources.map(({ name }) => name)).size !== sources.length)
    throw new Error("Snapshot names must be unique.");
  return sources;
}

export function createSnapshotCache(options: {
  sources?: readonly SnapshotSource[];
  request?: typeof fetch;
  timeoutMs?: number;
  maxBytes?: number;
  now?: () => number;
}): SnapshotCache {
  const sources = new Map(
    (options.sources ?? []).map((source) => [source.name, source]),
  );
  const byName = new Map<string, Snapshot>();
  const byHash = new Map<string, Snapshot>();
  const request = options.request ?? fetch;
  const timeoutMs = options.timeoutMs ?? 6000;
  const maxBytes = options.maxBytes ?? 1024 * 1024;
  const now = options.now ?? Date.now;

  async function read(response: Response): Promise<Record<string, unknown>> {
    const reader = response.body?.getReader();
    if (!reader) throw new Error("Snapshot returned an empty response.");
    const decoder = new TextDecoder();
    let bytes = 0;
    let text = "";
    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        bytes += chunk.value.byteLength;
        if (bytes > maxBytes)
          throw new Error("Snapshot response exceeds its byte limit.");
        text += decoder.decode(chunk.value, { stream: true });
      }
      text += decoder.decode();
    } finally {
      reader.releaseLock();
    }
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      throw new Error("Snapshot response was not a JSON object.");
    return parsed as Record<string, unknown>;
  }

  return {
    sources: () => [...sources.values()],
    has: (name: string) => sources.has(name),
    async load(name: string, signal: AbortSignal): Promise<Snapshot> {
      const source = sources.get(name);
      if (!source) throw new Error(`Snapshot ${name} is not allowlisted.`);
      const cached = byName.get(name);
      const headers: Record<string, string> = {
        Accept: "application/json",
      };
      if (cached?.etag) headers["If-None-Match"] = cached.etag;
      if (cached?.lastModified)
        headers["If-Modified-Since"] = cached.lastModified;
      const response = await request(source.url, {
        headers,
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
      });
      if (response.status === 304 && cached) {
        const refreshed = {
          ...cached,
          fetchedAt: new Date(now()).toISOString(),
          notModified: true,
        };
        byName.set(name, refreshed);
        return refreshed;
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`Snapshot ${name} returned HTTP ${response.status}.`);
      }
      const spec = await read(response);
      const hash = createHash("sha256")
        .update(JSON.stringify(spec))
        .digest("hex");
      const shared = byHash.get(hash);
      if (shared) {
        const refreshed = {
          ...shared,
          name,
          url: source.url,
          fetchedAt: new Date(now()).toISOString(),
          notModified: true,
        };
        byName.set(name, refreshed);
        return refreshed;
      }
      const snapshot: Snapshot = {
        name,
        url: source.url,
        hash,
        spec,
        fetchedAt: new Date(now()).toISOString(),
        notModified: false,
        ...(response.headers.get("etag")
          ? { etag: response.headers.get("etag") as string }
          : {}),
        ...(response.headers.get("last-modified")
          ? { lastModified: response.headers.get("last-modified") as string }
          : {}),
      };
      byName.set(name, snapshot);
      byHash.set(hash, snapshot);
      return snapshot;
    },
    parsed: (hash: string) => byHash.get(hash),
  };
}
