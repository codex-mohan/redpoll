import { readFileSync } from "node:fs";

/**
 * Code graph adapter.
 *
 * Graphify (`graphify update .`) parses the repository with tree-sitter and
 * writes `graphify-out/graph.json`: nodes for files and symbols, edges for
 * `imports_from`, `calls` and `contains`, each tagged EXTRACTED (read from the
 * source) or INFERRED (resolved). No model is involved, nothing leaves the
 * machine, and the build takes seconds.
 *
 * This adapter answers one question for the review flow: given the files a pull
 * request touched, which other files depend on them, and therefore which
 * registered consumer checks actually need replaying. It replaces the previous
 * path-string guess with a real dependency walk.
 */

export type GraphNode = {
  id: string;
  label?: string;
  source_file?: string;
  source_location?: string;
  community?: number;
};

export type GraphLink = {
  source: string;
  target: string;
  relation: string;
  confidence?: string;
};

export type CodeGraph = {
  nodes: GraphNode[];
  links: GraphLink[];
  version?: string;
};

export type AffectedFile = {
  file: string;
  hops: number;
  via: string;
  confidence: string;
};

const relations: Record<string, true> = { imports_from: true, calls: true };

export function normalise(path: string): string {
  return path
    .replaceAll("\\", "/")
    .replace(/\/{2,}/g, "/")
    .replace(/^\.\//, "");
}

export function loadGraph(
  path = "graphify-out/graph.json",
): CodeGraph | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (!parsed || typeof parsed !== "object") return;
    const graph = parsed as { nodes?: unknown; links?: unknown };
    if (!Array.isArray(graph.nodes) || !Array.isArray(graph.links)) return;
    return {
      nodes: graph.nodes as GraphNode[],
      links: graph.links as GraphLink[],
    };
  } catch {
    return undefined;
  }
}

/**
 * Files that depend on the given files, walking `imports_from` and `calls`
 * backwards by default — a pull request that changes a client is felt by its
 * importers, not by what it imports.
 */
export function affectedFiles(
  graph: CodeGraph | undefined,
  changed: readonly string[],
  options: { maxHops?: number; direction?: "incoming" | "outgoing" } = {},
): AffectedFile[] {
  if (!graph) return [];
  const maxHops = options.maxHops ?? 3;
  const incoming = (options.direction ?? "incoming") === "incoming";
  const wanted = new Set(changed.map(normalise));
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  const adjacency = new Map<
    string,
    Array<{ to: string; relation: string; confidence: string }>
  >();
  for (const link of graph.links) {
    if (!relations[link.relation]) continue;
    const from = incoming ? link.target : link.source;
    const to = incoming ? link.source : link.target;
    const list = adjacency.get(from) ?? [];
    list.push({
      to,
      relation: link.relation,
      confidence: link.confidence ?? "EXTRACTED",
    });
    adjacency.set(from, list);
  }

  const found = new Map<string, AffectedFile>();
  const queue: Array<{
    id: string;
    hops: number;
    via: string;
    confidence: string;
  }> = [];
  for (const node of graph.nodes) {
    if (node.source_file && wanted.has(normalise(node.source_file)))
      queue.push({
        id: node.id,
        hops: 0,
        via: node.source_file,
        confidence: "EXTRACTED",
      });
  }
  const seen = new Set(queue.map(({ id }) => id));
  while (queue.length) {
    const current = queue.shift();
    if (!current) break;
    if (current.hops >= maxHops) continue;
    for (const edge of adjacency.get(current.id) ?? []) {
      if (seen.has(edge.to)) continue;
      seen.add(edge.to);
      const node = byId.get(edge.to);
      const file = node?.source_file ? normalise(node.source_file) : undefined;
      const next = {
        id: edge.to,
        hops: current.hops + 1,
        via: `${current.via} --${edge.relation}--> ${file ?? edge.to}`,
        confidence: edge.confidence,
      };
      if (file && !wanted.has(file)) {
        const previous = found.get(file);
        if (!previous || previous.hops > next.hops)
          found.set(file, {
            file,
            hops: next.hops,
            via: next.via,
            confidence: next.confidence,
          });
      }
      queue.push(next);
    }
  }
  return [...found.values()].sort(
    (a, b) => a.hops - b.hops || a.file.localeCompare(b.file),
  );
}

/** Registered consumer files among the affected set, with the reason they matched. */
export function consumersTouched(
  graph: CodeGraph | undefined,
  changed: readonly string[],
  consumerFiles: readonly string[],
  options: { maxHops?: number } = {},
): Array<AffectedFile & { consumer: string }> {
  const consumers = new Map(
    consumerFiles.map((file) => [normalise(file), file]),
  );
  const direct = changed
    .map(normalise)
    .filter((file) => consumers.has(file))
    .map((file) => ({
      file,
      hops: 0,
      via: `changed file is the consumer`,
      confidence: "EXTRACTED",
      consumer: consumers.get(file) as string,
    }));
  const reached = affectedFiles(graph, changed, options)
    .filter(({ file }) => consumers.has(file))
    .map((entry) => ({
      ...entry,
      consumer: consumers.get(entry.file) as string,
    }));
  const seen = new Set(direct.map(({ file }) => file));
  return [...direct, ...reached.filter(({ file }) => !seen.has(file))];
}
