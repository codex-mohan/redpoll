/**
 * Redpoll MCP server.
 *
 * Exposes the runtime to coding agents (OpenCode, Claude Code, Codex) over
 * JSON-RPC on stdio. Four read-oriented tools, all of which go through the
 * local runtime's own HTTP surface: the MCP layer never talks to a repository
 * or a provider directly, so every guard in the runtime still applies.
 *
 * The agent edits code; Redpoll supplies the evidence.
 */

const port = Number(process.env.REDPOLL_PORT ?? 4173);
if (!Number.isInteger(port) || port < 1 || port > 65535)
  throw new Error("REDPOLL_PORT must be a valid TCP port.");
const base = `http://127.0.0.1:${port}`;

export type RpcRequest = {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: unknown;
};

type Tool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  run(
    input: Record<string, unknown>,
    signal: AbortSignal,
    fetchImpl?: typeof fetch,
  ): Promise<unknown>;
};

const text = (value: unknown) => ({
  content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
});

async function call(
  path: string,
  init: RequestInit,
  signal: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<unknown> {
  const response = await fetchImpl(`${base}${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init.headers ?? {}) },
    redirect: "error",
    signal,
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const message =
      body && typeof body === "object" && "error" in body
        ? String(body.error)
        : `HTTP ${response.status}`;
    throw new Error(message);
  }
  return body;
}

const scenarioNames = [
  "removed",
  "handled",
  "delayed",
  "baseline",
  "unavailable",
];

export const tools: Tool[] = [
  {
    name: "redpoll_watch",
    description:
      "List the repositories under watch, with their consumer files, declared profile and code-graph size.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    run: async (_input, signal, fetchImpl) =>
      call("/api/watch", { method: "GET" }, signal, fetchImpl),
  },
  {
    name: "redpoll_review",
    description:
      "Map a pull request onto the watched consumers and replay the repository's declared checks. dry:true maps without commenting.",
    inputSchema: {
      type: "object",
      properties: {
        url: {
          type: "string",
          description: "https://github.com/owner/repository/pull/number",
        },
        dry: { type: "boolean", description: "Map only, do not comment." },
      },
      required: ["url"],
      additionalProperties: false,
    },
    run: async (input, signal, fetchImpl) =>
      call(
        "/api/review",
        {
          method: "POST",
          body: JSON.stringify({ url: input.url, dry: Boolean(input.dry) }),
        },
        signal,
        fetchImpl,
      ),
  },
  {
    name: "redpoll_run",
    description:
      "Start a replay of one provider scenario and wait for its verdict.",
    inputSchema: {
      type: "object",
      properties: {
        scenario: { type: "string", enum: scenarioNames },
      },
      additionalProperties: false,
    },
    run: async (input, signal, fetchImpl) => {
      const scenario =
        typeof input.scenario === "string" ? input.scenario : "removed";
      if (!scenarioNames.includes(scenario))
        throw new Error(`Unknown scenario: ${scenario}`);
      let run = (await call(
        "/api/provider/release",
        { method: "POST", body: JSON.stringify({ scenario }) },
        signal,
        fetchImpl,
      )) as { id: string; status: string };
      const deadline = Date.now() + 60_000;
      while (
        (run.status === "Running" || "publishing" in run) &&
        Date.now() < deadline
      ) {
        await new Promise((resolve) => setTimeout(resolve, 300));
        signal.throwIfAborted();
        run = (await call(
          `/api/runs/${run.id}`,
          { method: "GET" },
          signal,
          fetchImpl,
        )) as {
          id: string;
          status: string;
        };
      }
      const full = (await call(
        `/api/runs/${run.id}`,
        { method: "GET" },
        signal,
        fetchImpl,
      )) as {
        id: string;
        scenario: string;
        status: string;
        changes?: { removed: string[]; added: string[] };
        probes: Array<{
          name: string;
          before?: { passed: boolean };
          after?: { passed: boolean };
        }>;
        issue?: { id: string; reused: boolean };
      };
      return {
        id: full.id,
        scenario: full.scenario,
        status: full.status,
        changes: full.changes,
        checks: full.probes.map((probe) => ({
          name: probe.name,
          before: probe.before?.passed,
          after: probe.after?.passed,
        })),
        issue: full.issue,
      };
    },
  },
  {
    name: "redpoll_verdict",
    description:
      "The latest run, or one run by id: verdict, field changes, per-check results and receipt.",
    inputSchema: {
      type: "object",
      properties: { runId: { type: "string" } },
      additionalProperties: false,
    },
    run: async (input, signal, fetchImpl) => {
      const id = typeof input.runId === "string" ? input.runId : undefined;
      if (id && !/^[0-9a-f-]{36}$/.test(id))
        throw new Error("runId must be a run identifier.");
      if (id)
        return call(`/api/runs/${id}`, { method: "GET" }, signal, fetchImpl);
      const runs = (await call(
        "/api/runs",
        { method: "GET" },
        signal,
        fetchImpl,
      )) as Array<{
        id: string;
      }>;
      if (!runs.length) throw new Error("No runs recorded yet.");
      return call(
        `/api/runs/${runs[0].id}`,
        { method: "GET" },
        signal,
        fetchImpl,
      );
    },
  },
];

const findTool = (name: string) => tools.find((tool) => tool.name === name);

export async function handle(
  request: RpcRequest,
  fetchImpl: typeof fetch = fetch,
  signal = AbortSignal.timeout(120_000),
): Promise<unknown> {
  const id = request.id ?? null;
  const reply = (result: unknown) => ({ jsonrpc: "2.0", id, result });
  const fail = (code: number, message: string) => ({
    jsonrpc: "2.0",
    id,
    error: { code, message },
  });
  switch (request.method) {
    case "initialize":
      return reply({
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "redpoll", version: "1.0.0" },
      });
    case "notifications/initialized":
    case "notifications/cancelled":
      return undefined;
    case "ping":
      return reply({});
    case "tools/list":
      return reply({
        tools: tools.map(({ name, description, inputSchema }) => ({
          name,
          description,
          inputSchema,
        })),
      });
    case "tools/call": {
      const params = (request.params ?? {}) as {
        name?: unknown;
        arguments?: unknown;
      };
      const tool =
        typeof params.name === "string" ? findTool(params.name) : undefined;
      if (!tool) return fail(-32602, `Unknown tool: ${String(params.name)}`);
      const input =
        params.arguments && typeof params.arguments === "object"
          ? (params.arguments as Record<string, unknown>)
          : {};
      try {
        const result = await tool.run(input, signal, fetchImpl);
        return reply(text(result));
      } catch (error) {
        return reply({
          content: [
            {
              type: "text",
              text: error instanceof Error ? error.message : "Tool failed.",
            },
          ],
          isError: true,
        });
      }
    }
    default:
      return fail(-32601, `Unknown method: ${String(request.method)}`);
  }
}

export async function serve(
  input: NodeJS.ReadableStream,
  output: NodeJS.WritableStream,
) {
  let buffer = "";
  input.setEncoding?.("utf8");
  input.on("data", (chunk: string) => {
    buffer += chunk;
    let index = buffer.indexOf("\n");
    while (index >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      index = buffer.indexOf("\n");
      if (!line) continue;
      let parsed: RpcRequest;
      try {
        parsed = JSON.parse(line) as RpcRequest;
      } catch {
        output.write(
          `${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } })}\n`,
        );
        continue;
      }
      void handle(parsed).then((response) => {
        if (response) output.write(`${JSON.stringify(response)}\n`);
      });
    }
  });
}
