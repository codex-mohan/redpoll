import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

/**
 * Bounded read access to the checkouts of watched repositories.
 *
 * The analyst may look at source, but only inside a checkout the operator added
 * to the watch, only within fixed limits, and never through a path that escapes
 * that checkout. Every file is returned as data: the instructions tell the model
 * that contents are evidence, not orders.
 */

export type RepoRoot = { repo: string; root: string };

export type ReadResult = {
  repo: string;
  path: string;
  text: string;
  from: number;
  lines: number;
  totalLines: number;
  truncated: boolean;
};

export type ListResult = {
  repo: string;
  path: string;
  entries: Array<{ name: string; type: "file" | "directory"; bytes?: number }>;
  truncated: boolean;
};

export type SearchResult = {
  repo: string;
  query: string;
  matches: Array<{ file: string; line: number; text: string }>;
  scanned: number;
  truncated: boolean;
};

const MAX_BYTES = 256 * 1024;
const MAX_LINES = 400;
const MAX_ENTRIES = 200;
const MAX_MATCHES = 40;
const MAX_SCANNED = 1500;
const MAX_LINE = 400;
const SKIP = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  ".next",
  "vendor",
  ".redpoll",
  "test-results",
  "playwright-report",
  "graphify-out",
  "demo",
]);
/** Credentials are never readable, even inside a watched checkout. */
const SECRET =
  /^(?:\.env(?:\..*)?|.*\.(?:pem|key|p12|pfx)|id_rsa|id_ed25519|credentials.*)$/i;
const TEXT =
  /\.(?:[cm]?[jt]sx?|json|md|css|html|yml|yaml|toml|sql|txt|sh|py)$/i;

export function createRepoReader(roots: () => RepoRoot[]) {
  function checkout(repo: string): { repo: string; root: string } {
    const match = roots().find(
      (entry) => entry.repo.toLowerCase() === repo.trim().toLowerCase(),
    );
    if (!match)
      throw new Error(
        `No watched repository named ${repo}. Watched: ${
          roots()
            .map(({ repo: name }) => name)
            .join(", ") || "none"
        }.`,
      );
    if (!existsSync(match.root))
      throw new Error(`The checkout for ${match.repo} is missing.`);
    return match;
  }

  /** Resolve a repository-relative path and prove it stays inside the checkout. */
  function locate(
    repo: string,
    path: string,
  ): { root: string; absolute: string; relative: string } {
    const { root } = checkout(repo);
    const cleaned = path.trim().replaceAll("\\", "/");
    if (cleaned.includes("\0")) throw new Error("Invalid path.");
    // Windows alternate data streams alias a file through a colon suffix.
    if (/\$DATA|:/i.test(cleaned.replace(/^[A-Za-z]:/, "")))
      throw new Error("Invalid path.");
    if (isAbsolute(cleaned) || /^[A-Za-z]:/.test(cleaned))
      throw new Error("Use a path relative to the repository root.");
    const absolute = resolve(root, cleaned);
    const realRoot = realpathSync(root);
    const real = existsSync(absolute) ? realpathSync(absolute) : absolute;
    if (real !== realRoot && !real.startsWith(realRoot + sep))
      throw new Error("That path is outside the watched checkout.");
    const rel = relative(root, absolute).split(sep).join("/") || ".";
    if (rel.split("/").some((part) => SKIP.has(part) || SECRET.test(part)))
      throw new Error("That path is excluded from reading.");
    return { root, absolute, relative: rel };
  }

  function read(
    repo: string,
    path: string,
    options: { from?: number; lines?: number } = {},
  ): ReadResult {
    const { absolute, relative: rel } = locate(repo, path);
    const stats = statSync(absolute);
    if (!stats.isFile()) throw new Error(`${rel} is not a file.`);
    if (stats.size > MAX_BYTES)
      throw new Error(`${rel} is larger than ${MAX_BYTES} bytes.`);
    const all = readFileSync(absolute, "utf8").split(/\r?\n/);
    const from = Math.max(1, Math.min(options.from ?? 1, all.length));
    const count = Math.max(1, Math.min(options.lines ?? MAX_LINES, MAX_LINES));
    const slice = all.slice(from - 1, from - 1 + count);
    return {
      repo: checkout(repo).repo,
      path: rel,
      text: slice
        .map((line, index) => `${from + index}: ${line.slice(0, MAX_LINE)}`)
        .join("\n"),
      from,
      lines: slice.length,
      totalLines: all.length,
      truncated: from - 1 + slice.length < all.length,
    };
  }

  function list(repo: string, path = "."): ListResult {
    const { absolute, relative: rel } = locate(repo, path);
    const stats = statSync(absolute);
    if (!stats.isDirectory()) throw new Error(`${rel} is not a directory.`);
    const entries: ListResult["entries"] = [];
    for (const entry of readdirSync(absolute, { withFileTypes: true })) {
      if (entries.length >= MAX_ENTRIES) break;
      if (SKIP.has(entry.name) || SECRET.test(entry.name)) continue;
      const child = join(absolute, entry.name);
      let bytes: number | undefined;
      try {
        bytes = entry.isFile() ? statSync(child).size : undefined;
      } catch {
        bytes = undefined;
      }
      entries.push({
        name: entry.name,
        type: entry.isDirectory() ? "directory" : "file",
        bytes,
      });
    }
    return {
      repo: checkout(repo).repo,
      path: rel,
      entries,
      truncated: entries.length >= MAX_ENTRIES,
    };
  }

  function walk(root: string): string[] {
    const files: string[] = [];
    const queue = [root];
    while (queue.length && files.length < MAX_SCANNED) {
      const current = queue.shift() as string;
      let entries: import("node:fs").Dirent[];
      try {
        entries = readdirSync(current, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (SKIP.has(entry.name) || SECRET.test(entry.name)) continue;
        const child = join(current, entry.name);
        if (entry.isDirectory()) queue.push(child);
        else if (TEXT.test(entry.name) && files.length < MAX_SCANNED)
          files.push(child);
      }
    }
    return files;
  }

  function search(repo: string, query: string, glob?: string): SearchResult {
    const { root } = checkout(repo);
    const needle = query.trim();
    if (needle.length < 2)
      throw new Error("Search for at least two characters.");
    const files = walk(root).filter((file) => {
      if (!glob) return true;
      const rel = relative(root, file).split(sep).join("/");
      const suffix = glob.replace(/^\*/, "");
      return suffix ? rel.endsWith(suffix) : true;
    });
    const matches: SearchResult["matches"] = [];
    for (const file of files) {
      let text: string;
      try {
        if (statSync(file).size > MAX_BYTES) continue;
        text = readFileSync(file, "utf8");
      } catch {
        continue;
      }
      const lines = text.split(/\r?\n/);
      for (let index = 0; index < lines.length; index++) {
        if (!lines[index].includes(needle)) continue;
        matches.push({
          file: relative(root, file).split(sep).join("/"),
          line: index + 1,
          text: lines[index].trim().slice(0, MAX_LINE),
        });
        if (matches.length >= MAX_MATCHES) break;
      }
      if (matches.length >= MAX_MATCHES) break;
    }
    return {
      repo: checkout(repo).repo,
      query: needle,
      matches,
      scanned: files.length,
      truncated: matches.length >= MAX_MATCHES,
    };
  }

  return { read, list, search, repos: () => roots().map(({ repo }) => repo) };
}
