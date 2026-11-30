import { object, parseJsonObject } from "../contracts/http.ts";

export type PlannerConfig = { url: string; model: string; token?: string };
type Candidate = { id: string; reads: readonly string[] };
type Changes = { removed: string[]; added: string[] };
type Usage = { input: number; output: number };
export type ToolCall = { name: string; input?: unknown };
export type ModelRanker = {
  model: string;
  rank: (
    context: string,
    signal: AbortSignal,
  ) => Promise<{ text: string; usage?: Usage; toolCalls?: ToolCall[] }>;
};
export type Plan = {
  source: "deterministic" | "model" | "fallback";
  order: string[];
  durationMs: number;
  reason?: string;
  model?: string;
  usage?: Usage;
  cached?: true;
  attemptedModels?: string[];
  toolCalls?: ToolCall[];
};
export const plannerInstructions =
  'Prioritize consumer checks most likely to catch a contract change, then useful controls. You may call inspect_changed_fields, inspect_consumer_checks, inspect_check or inspect_field to confirm which registered checks read a removed field. When you are done, return only {"order":["id1","id2"]}. Include every provided identifier exactly once and no other keys.';

export function plannerConfig(
  env: NodeJS.ProcessEnv,
): PlannerConfig | undefined {
  const name = env.REDPOLL_MODEL?.trim();
  const address = env.REDPOLL_MODEL_URL?.trim();
  const token = env.REDPOLL_MODEL_TOKEN?.trim();
  if (!name && !address && !token) return;
  if (!name || name.length > 120 || !address)
    throw new Error("Set REDPOLL_MODEL and REDPOLL_MODEL_URL.");
  const url = new URL(address);
  const loopback = ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
  if (
    (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !url.pathname.endsWith("/chat/completions")
  ) {
    throw new Error(
      "REDPOLL_MODEL_URL must be an HTTPS or loopback chat completions URL.",
    );
  }
  return { url: url.href, model: name, token };
}

class ModelResponseError extends Error {}

export function tokenCount(value: unknown): number | undefined {
  if (typeof value === "number")
    return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
  if (value && typeof value === "object") {
    const total = (value as { total?: unknown }).total;
    if (typeof total === "number" && Number.isSafeInteger(total) && total >= 0)
      return total;
  }
}

export function tokenUsage(input: unknown, output: unknown): Usage | undefined {
  if (
    typeof input === "number" &&
    Number.isSafeInteger(input) &&
    input >= 0 &&
    typeof output === "number" &&
    Number.isSafeInteger(output) &&
    output >= 0
  )
    return { input, output };
}

function compatibleRanker(
  settings: PlannerConfig,
  request: typeof fetch,
): ModelRanker {
  return {
    model: settings.model,
    async rank(context, signal) {
      const response = await request(settings.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(settings.token
            ? { Authorization: `Bearer ${settings.token}` }
            : {}),
        },
        redirect: "error",
        signal,
        body: JSON.stringify({
          model: settings.model,
          max_completion_tokens: 120,
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: plannerInstructions },
            { role: "user", content: context },
          ],
        }),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new ModelResponseError(
          `Model endpoint returned HTTP ${response.status}.`,
        );
      }
      const envelope = await parseJsonObject(response, 32 * 1024, "Model");
      const choice = Array.isArray(envelope.choices)
        ? object(envelope.choices[0])
        : undefined;
      const content = object(choice?.message)?.content;
      const rawUsage = object(envelope.usage);
      return {
        text: typeof content === "string" ? content : "",
        usage: tokenUsage(rawUsage?.prompt_tokens, rawUsage?.completion_tokens),
      };
    },
  };
}

function readOrder(text: string, ids: string[]): string[] | undefined {
  const answer = text.length <= 400 ? object(JSON.parse(text)) : undefined;
  const order = answer?.order;
  if (
    answer &&
    Object.keys(answer).length === 1 &&
    Array.isArray(order) &&
    order.length === ids.length &&
    new Set(order).size === order.length &&
    order.every((id) => typeof id === "string" && ids.includes(id))
  )
    return order;
}

export function createPlanner(
  settings?: PlannerConfig,
  request: typeof fetch = fetch,
  rankers: readonly ModelRanker[] = settings
    ? [compatibleRanker(settings, request)]
    : [],
) {
  const cache = new Map<string, { order: string[]; model: string }>();
  return async (
    changes: Changes,
    candidates: readonly Candidate[],
    signal: AbortSignal,
  ): Promise<Plan> => {
    signal.throwIfAborted();
    const started = performance.now();
    const inputs = candidates.map(({ id, reads }) => ({
      id,
      removedReads: reads.filter((field) => changes.removed.includes(field)),
      addedReads: reads.filter((field) => changes.added.includes(field)),
    }));
    const deterministic = [...inputs]
      .sort((a, b) => b.removedReads.length - a.removedReads.length)
      .map(({ id }) => id);
    const elapsed = () => Math.round(performance.now() - started);
    if (
      !rankers.length ||
      inputs.length < 2 ||
      !inputs.some(
        ({ removedReads, addedReads }) =>
          removedReads.length || addedReads.length,
      )
    )
      return {
        source: "deterministic",
        order: deterministic,
        durationMs: elapsed(),
      };

    const context = JSON.stringify(inputs);
    const hit = cache.get(context);
    if (hit)
      return {
        source: "model",
        model: hit.model,
        order: [...hit.order],
        durationMs: elapsed(),
        cached: true,
      };

    const budget = AbortSignal.timeout(18_000);
    const attemptedModels: string[] = [];
    let reason = "Model request failed.";
    let usage: Usage | undefined;
    let toolCalls: ToolCall[] | undefined;
    for (const ranker of rankers) {
      if (budget.aborted) break;
      signal.throwIfAborted();
      attemptedModels.push(ranker.model);
      const deadline = AbortSignal.any([
        signal,
        budget,
        AbortSignal.timeout(8000),
      ]);
      try {
        const response = await ranker.rank(context, deadline);
        deadline.throwIfAborted();
        if (response.toolCalls?.length)
          toolCalls = [...(toolCalls ?? []), ...response.toolCalls];
        if (response.usage) {
          usage = {
            input: (usage?.input ?? 0) + response.usage.input,
            output: (usage?.output ?? 0) + response.usage.output,
          };
        }
        reason = "Model returned an invalid probe plan.";
        const order = readOrder(response.text, deterministic);
        if (!order) continue;
        const oldest = cache.keys().next();
        if (cache.size >= 32 && !oldest.done) cache.delete(oldest.value);
        cache.set(context, { order: [...order], model: ranker.model });
        return {
          source: "model",
          model: ranker.model,
          order,
          durationMs: elapsed(),
          usage,
          attemptedModels,
          toolCalls,
        };
      } catch (error) {
        signal.throwIfAborted();
        if (deadline.aborted) reason = "Model deadline elapsed.";
        else if (error instanceof SyntaxError)
          reason = "Model returned an invalid probe plan.";
        else if (error instanceof ModelResponseError) reason = error.message;
        else reason = "Model request failed.";
      }
    }
    return {
      source: "fallback",
      model: attemptedModels.at(-1),
      order: deterministic,
      durationMs: elapsed(),
      reason,
      usage,
      attemptedModels,
      toolCalls,
    };
  };
}
