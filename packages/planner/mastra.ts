import {
  createOpenAICompatible,
  type OpenAICompatibleProvider,
} from "@ai-sdk/openai-compatible";
import { Agent } from "@mastra/core/agent";
import {
  type ModelRanker,
  plannerInstructions,
  tokenCount,
  tokenUsage,
} from "./plan.ts";
import { createPlannerTools } from "./tools.ts";

type AgentModel = ConstructorParameters<typeof Agent>[0]["model"];

const native = {
  openai: "OPENAI_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
  google: "GOOGLE_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
  groq: "GROQ_API_KEY",
  deepseek: "DEEPSEEK_API_KEY",
  mistral: "MISTRAL_API_KEY",
  cerebras: "CEREBRAS_API_KEY",
  xai: "XAI_API_KEY",
} as const;

export type NativeProvider = keyof typeof native;
export type ModelId = `${NativeProvider}/${string}` | `${string}/${string}`;
export type ModelRoute = {
  id: string;
  provider: string;
  model: string;
  kind: "native" | "compatible";
};

const idPattern = /^([a-z][a-z0-9-]{0,23})\/([\w.:\-/]{1,120})$/;
const loopbackHosts = new Set(["127.0.0.1", "[::1]", "localhost"]);

function compatibleSettings(env: NodeJS.ProcessEnv) {
  const address = env.REDPOLL_COMPATIBLE_BASE_URL?.trim();
  if (!address) return;
  const url = new URL(address);
  if (
    (url.protocol !== "https:" &&
      !(url.protocol === "http:" && loopbackHosts.has(url.hostname))) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error(
      "REDPOLL_COMPATIBLE_BASE_URL must be an HTTPS base URL or a loopback HTTP base URL without credentials, query or fragment.",
    );
  return {
    url: url.href.replace(/\/+$/, ""),
    key: env.REDPOLL_COMPATIBLE_API_KEY?.trim() ?? "redpoll",
  };
}

/** Parses and validates REDPOLL_MODELS into ordered provider routes. */
export function modelRoutes(env: NodeJS.ProcessEnv): ModelRoute[] {
  const value = env.REDPOLL_MODELS?.trim();
  if (!value) return [];
  const ids = value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  if (ids.length > 3 || new Set(ids).size !== ids.length)
    throw new Error("Set one to three distinct entries in REDPOLL_MODELS.");
  return ids.map((id) => {
    const match = idPattern.exec(id);
    if (!match)
      throw new Error(
        "Use provider/model entries in REDPOLL_MODELS, such as openai/gpt-6.2-sol or ollama/qwen2.5:7b.",
      );
    const [, provider, model] = match;
    if (Object.hasOwn(native, provider)) {
      const key = native[provider as NativeProvider];
      if (!env[key]?.trim())
        throw new Error(`Set ${key} to use ${provider} in REDPOLL_MODELS.`);
      return { id, provider, model, kind: "native" } as const;
    }
    if (!compatibleSettings(env))
      throw new Error(
        `Set REDPOLL_COMPATIBLE_BASE_URL to use ${provider} as an OpenAI-compatible provider, or use one of ${Object.keys(native).join(", ")}.`,
      );
    return { id, provider, model, kind: "compatible" } as const;
  });
}

export function configuredModels(env: NodeJS.ProcessEnv): ModelId[] {
  return modelRoutes(env).map(({ id }) => id as ModelId);
}

/** Resolved language models, in route order, for callers that build their own agent. */
export function resolveModels(
  env: NodeJS.ProcessEnv,
): Array<{ id: string; model: AgentModel }> {
  const routes = modelRoutes(env);
  const models = languageModels(env, routes);
  return routes.map((route, index) => ({ id: route.id, model: models[index] }));
}

function languageModels(env: NodeJS.ProcessEnv, routes: ModelRoute[]) {
  const compatible = routes.some(({ kind }) => kind === "compatible")
    ? compatibleSettings(env)
    : undefined;
  const providers: Record<string, OpenAICompatibleProvider> = {};
  return routes.map((route): AgentModel => {
    if (route.kind === "native") return route.id as AgentModel;
    if (!compatible)
      throw new Error("Compatible provider settings are missing.");
    let provider = providers[route.provider];
    if (!provider) {
      provider = createOpenAICompatible({
        name: route.provider,
        baseURL: compatible.url,
        apiKey: compatible.key,
      });
      providers[route.provider] = provider;
    }
    return provider.chatModel(route.model) as unknown as AgentModel;
  });
}

export function createMastraRanker(
  model: ModelId,
  languageModel: AgentModel = model,
  options: { tools?: boolean } = {},
): ModelRanker {
  const withTools = options.tools !== false;
  return {
    model,
    async rank(context, signal) {
      const planner = withTools ? createPlannerTools(context) : undefined;
      const agent = new Agent({
        id: "redpoll-contract-planner",
        name: "Redpoll contract planner",
        instructions: plannerInstructions,
        model: languageModel,
        maxRetries: 0,
        ...(planner ? { tools: planner.tools } : {}),
      });
      let stepInput = 0;
      let stepOutput = 0;
      const result = await agent.generate(context, {
        abortSignal: signal,
        maxSteps: planner ? 4 : 1,
        // Reasoning models spend output tokens on thinking before the answer; 120
        // truncated every current Claude and GPT model into invalid JSON.
        modelSettings: { maxOutputTokens: 1024, maxRetries: 0 },
        onStepFinish: ({ usage }) => {
          stepInput += tokenCount(usage?.inputTokens) ?? 0;
          stepOutput += tokenCount(usage?.outputTokens) ?? 0;
        },
      });
      const steps = tokenUsage(stepInput, stepOutput);
      return {
        text: result.text,
        usage:
          steps ??
          tokenUsage(result.usage?.inputTokens, result.usage?.outputTokens),
        toolCalls: planner?.takeCalls(),
      };
    },
  };
}

/** Ordered Mastra rankers for every configured route, first entry preferred. */
export function createRankers(env: NodeJS.ProcessEnv): ModelRanker[] {
  const routes = modelRoutes(env);
  const models = languageModels(env, routes);
  const tools = env.REDPOLL_TOOLS?.trim().toLowerCase() !== "off";
  return routes.map((route, index) =>
    createMastraRanker(route.id as ModelId, models[index], { tools }),
  );
}
