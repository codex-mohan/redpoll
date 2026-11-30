import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";

/**
 * The repositories under watch.
 *
 * A provider change is felt by every consumer that reads it, so the watch is a
 * set, not one repository: each entry carries its own consumer files, its own
 * checkout and therefore its own code graph. Stored in SQLite and edited from
 * the console; `REDPOLL_WATCH_REPO` (comma separated) and `REDPOLL_WATCH_PATH`
 * only seed the first boot.
 *
 * `state()` runs on every `/api/runtime` read, so the Graphify probe and the
 * graph statistics are cached; nothing here shells out per call.
 */

export type WatchedRepo = {
  repo: string;
  consumers: string[];
  profile: string;
  profilePresent: boolean;
  checkout: string | null;
  checkoutPresent: boolean;
  graphPath: string;
  graphPresent: boolean;
  nodes: number;
  edges: number;
  indexedAt: string | null;
};

export type WatchState = {
  repos: WatchedRepo[];
  graphify: boolean;
  defaultGraphPath: string;
};

export type WatchSet = {
  state(): WatchState;
  add(
    repo: string,
    settings?: { checkout?: string; consumers?: string[] },
  ): WatchState;
  remove(repo: string): WatchState;
  get(repo: string): WatchedRepo | undefined;
  has(repo: string): boolean;
  consumersFor(repo: string): string[];
  graphPathFor(repo: string): string;
  index(repo?: string): { indexed: Array<WatchedRepo & { detail: string }> };
};

const repositoryPattern = /^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9_.-]+$/;
const defaultConsumers = ["fixtures/shipment-probes.ts"];

export function parseRepository(value: string): string {
  const repo = value
    .trim()
    .toLowerCase()
    .replace(/\.git$/, "");
  if (!repositoryPattern.test(repo) || /\/\.{1,2}$/.test(repo))
    throw new Error("Expected owner/repository.");
  return repo;
}

export function normaliseConsumers(entries: readonly string[]): string[] {
  const seen = new Set<string>();
  for (const entry of entries) {
    const file = entry
      .trim()
      .replaceAll("\\", "/")
      .replace(/\/{2,}/g, "/")
      .replace(/^\.\//, "");
    if (file) seen.add(file);
  }
  return [...seen];
}

export function createWatch(options: {
  database: DatabaseSync;
  dataDir: string;
  defaultGraphPath: string;
  seedRepos?: string;
  seedCheckout?: string;
  detectGraphify?: () => boolean;
}): WatchSet {
  const { database, dataDir } = options;
  database.exec(`
    CREATE TABLE IF NOT EXISTS watch_repos (
      repo TEXT PRIMARY KEY,
      checkout TEXT NOT NULL,
      consumers TEXT NOT NULL,
      indexed_at TEXT,
      profile TEXT
    );
  `);
  // Carry a single-repository watch from the previous layout without losing it.
  const legacy = database
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'watch'",
    )
    .get();
  if (legacy) {
    const row = database
      .prepare("SELECT repo, checkout, consumers FROM watch WHERE id = 1")
      .get() as
      | {
          repo: string | null;
          checkout: string | null;
          consumers: string | null;
        }
      | undefined;
    if (row?.repo && row.checkout) {
      database
        .prepare(
          "INSERT OR IGNORE INTO watch_repos (repo, checkout, consumers) VALUES (?, ?, ?)",
        )
        .run(
          row.repo,
          row.checkout,
          row.consumers ?? JSON.stringify(defaultConsumers),
        );
    }
    database.exec("DROP TABLE watch;");
  }

  const columns = database
    .prepare("PRAGMA table_info(watch_repos)")
    .all() as Array<{ name: string }>;
  if (!columns.some(({ name }) => name === "profile"))
    database.exec("ALTER TABLE watch_repos ADD COLUMN profile TEXT");

  const rows = database.prepare(
    "SELECT repo, checkout, consumers, indexed_at, profile FROM watch_repos ORDER BY repo",
  );
  const read = database.prepare(
    "SELECT repo, checkout, consumers, indexed_at, profile FROM watch_repos WHERE repo = ?",
  );
  const write = database.prepare(
    "INSERT INTO watch_repos (repo, checkout, consumers, indexed_at, profile) VALUES (?, ?, ?, ?, ?) ON CONFLICT (repo) DO UPDATE SET checkout = excluded.checkout, consumers = excluded.consumers, indexed_at = excluded.indexed_at, profile = excluded.profile",
  );
  const drop = database.prepare("DELETE FROM watch_repos WHERE repo = ?");

  let graphify: boolean | undefined;
  const hasGraphify = () =>
    (graphify ??= options.detectGraphify
      ? options.detectGraphify()
      : spawnSync(
          process.platform === "win32" ? "python" : "python3",
          ["-m", "graphify", "--help"],
          { timeout: 8000, encoding: "utf8" },
        ).status === 0);

  const stats = new Map<
    string,
    { key: string; nodes: number; edges: number; at: string }
  >();
  function graphStats(path: string) {
    let key = `${path}:missing`;
    let modified: string | null = null;
    try {
      const meta = statSync(path);
      key = `${path}:${meta.mtimeMs}:${meta.size}`;
      modified = new Date(meta.mtimeMs).toISOString();
    } catch {
      return { nodes: 0, edges: 0, at: null as string | null };
    }
    const cached = stats.get(path);
    if (cached?.key === key)
      return { nodes: cached.nodes, edges: cached.edges, at: cached.at };
    try {
      const parsed = JSON.parse(readFileSync(path, "utf8")) as {
        nodes?: unknown[];
        links?: unknown[];
      };
      const value = {
        key,
        nodes: Array.isArray(parsed.nodes) ? parsed.nodes.length : 0,
        edges: Array.isArray(parsed.links) ? parsed.links.length : 0,
        at: modified ?? new Date().toISOString(),
      };
      stats.set(path, value);
      return { nodes: value.nodes, edges: value.edges, at: value.at };
    } catch {
      return { nodes: 0, edges: 0, at: modified };
    }
  }

  type Row = {
    repo: string;
    checkout: string;
    consumers: string;
    indexed_at: string | null;
    profile: string | null;
  };

  function consumersOf(row: Row): string[] {
    try {
      const parsed: unknown = JSON.parse(row.consumers);
      if (
        Array.isArray(parsed) &&
        parsed.every((entry) => typeof entry === "string")
      )
        return normaliseConsumers(parsed);
    } catch {}
    return defaultConsumers;
  }

  function shape(row: Row): WatchedRepo {
    const local = join(row.checkout, "graphify-out", "graph.json");
    const graphPath = existsSync(local) ? local : options.defaultGraphPath;
    const values = graphStats(graphPath);
    const profile = row.profile ?? "redpoll.profile.json";
    return {
      repo: row.repo,
      consumers: consumersOf(row),
      profile,
      profilePresent: existsSync(join(row.checkout, profile)),
      checkout: row.checkout,
      checkoutPresent: existsSync(row.checkout),
      graphPath,
      graphPresent: existsSync(graphPath),
      nodes: values.nodes,
      edges: values.edges,
      indexedAt: values.at ?? row.indexed_at,
    };
  }

  if (options.seedRepos) {
    const seeds = options.seedRepos
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean);
    seeds.forEach((value, index) => {
      try {
        const repo = parseRepository(value);
        if (read.get(repo)) return;
        const checkout =
          index === 0 && options.seedCheckout
            ? resolve(options.seedCheckout)
            : join(dataDir, "checkouts", repo);
        write.run(
          repo,
          checkout,
          JSON.stringify(defaultConsumers),
          null,
          "redpoll.profile.json",
        );
      } catch (error) {
        console.warn(
          `Ignoring REDPOLL_WATCH_REPO entry "${value}": ${error instanceof Error ? error.message : "invalid"}`,
        );
      }
    });
  }

  function state(): WatchState {
    return {
      repos: (rows.all() as Row[]).map(shape),
      graphify: hasGraphify(),
      defaultGraphPath: options.defaultGraphPath,
    };
  }

  function get(repo: string): WatchedRepo | undefined {
    let name: string;
    try {
      name = parseRepository(repo);
    } catch {
      return;
    }
    const row = read.get(name) as Row | undefined;
    return row ? shape(row) : undefined;
  }

  function add(
    repo: string,
    settings: { checkout?: string; consumers?: string[] } = {},
  ): WatchState {
    const name = parseRepository(repo);
    const existing = read.get(name) as Row | undefined;
    const checkout = settings.checkout
      ? resolve(settings.checkout)
      : (existing?.checkout ?? join(dataDir, "checkouts", name));
    const consumers = normaliseConsumers(
      settings.consumers ??
        (existing ? consumersOf(existing) : defaultConsumers),
    );
    write.run(
      name,
      checkout,
      JSON.stringify(consumers),
      existing?.indexed_at ?? null,
      existing?.profile ?? "redpoll.profile.json",
    );
    return state();
  }

  function remove(repo: string): WatchState {
    drop.run(parseRepository(repo));
    return state();
  }

  function consumersFor(repo: string): string[] {
    const row = read.get(parseRepository(repo)) as Row | undefined;
    return row ? consumersOf(row) : [];
  }

  function graphPathFor(repo: string): string {
    let name: string;
    try {
      name = parseRepository(repo);
    } catch {
      return options.defaultGraphPath;
    }
    const row = read.get(name) as Row | undefined;
    if (!row) return options.defaultGraphPath;
    const local = join(row.checkout, "graphify-out", "graph.json");
    return existsSync(local) ? local : options.defaultGraphPath;
  }

  function index(repo?: string): {
    indexed: Array<WatchedRepo & { detail: string }>;
  } {
    if (!hasGraphify())
      throw new Error(
        "Graphify is not installed. Run: python -m pip install graphifyy",
      );
    const targets = repo
      ? [get(repo)].filter((entry): entry is WatchedRepo => Boolean(entry))
      : (rows.all() as Row[]).map(shape);
    if (repo && !targets.length) throw new Error(`${repo} is not under watch.`);
    if (!targets.length) throw new Error("No repository is under watch.");
    const indexed: Array<WatchedRepo & { detail: string }> = [];
    for (const target of targets) {
      if (!target.checkout || !existsSync(target.checkout))
        throw new Error(
          `No checkout at ${target.checkout}. Clone the repository there, or set the checkout path.`,
        );
      const result = spawnSync(
        process.platform === "win32" ? "python" : "python3",
        ["-m", "graphify", "update", "."],
        { cwd: target.checkout, timeout: 300_000, encoding: "utf8" },
      );
      if (result.status !== 0)
        throw new Error(
          `Graphify failed for ${target.repo}: ${(result.stderr || result.stdout || "no output").trim().slice(-400)}`,
        );
      write.run(
        target.repo,
        target.checkout,
        JSON.stringify(target.consumers),
        new Date().toISOString(),
        target.profile,
      );
      stats.clear();
      const next = get(target.repo) as WatchedRepo;
      indexed.push({
        ...next,
        detail: `Indexed ${next.nodes} nodes and ${next.edges} edges from ${next.checkout}.`,
      });
    }
    return { indexed };
  }

  return {
    state,
    add,
    remove,
    get,
    has: (repo) => Boolean(get(repo)),
    consumersFor,
    graphPathFor,
    index,
  };
}
