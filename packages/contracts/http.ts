export type JsonObject = Record<string, unknown>;

export function object(value: unknown): JsonObject | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonObject)
    : undefined;
}

export async function readJsonObject(
  url: string,
  signal: AbortSignal,
): Promise<JsonObject> {
  const response = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]),
    redirect: "error",
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Provider returned HTTP ${response.status}.`);
  }
  return parseJsonObject(response, 1024 * 1024, "Provider");
}

export async function parseJsonObject(
  response: Response,
  byteLimit: number,
  source: string,
): Promise<JsonObject> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error(`${source} returned an empty response.`);
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > byteLimit)
        throw new Error(`${source} response exceeds its byte limit.`);
      text += decoder.decode(chunk.value, { stream: true });
    }
    text += decoder.decode();
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  let result: JsonObject | undefined;
  try {
    result = object(JSON.parse(text));
  } catch {
    throw new Error(`${source} response was not valid JSON.`);
  }
  if (!result) throw new Error(`${source} response was not a JSON object.`);
  return result;
}

export function responseFields(spec: JsonObject, operation: string) {
  const get = object(object(object(spec.paths)?.[operation])?.get);
  const ok = object(object(get?.responses)?.["200"]);
  const media = object(object(ok?.content)?.["application/json"]);
  let schema = object(media?.schema);
  const seen = new Set<string>();
  while (typeof schema?.$ref === "string") {
    const pointer = schema.$ref;
    const matched = /^#\/components\/schemas\/([^/]+)$/.exec(pointer);
    if (!matched || seen.has(pointer))
      throw new Error("Unsupported or cyclic response schema reference.");
    seen.add(pointer);
    const name = matched[1].replaceAll("~1", "/").replaceAll("~0", "~");
    const schemas = object(object(spec.components)?.schemas);
    schema =
      schemas && Object.hasOwn(schemas, name)
        ? object(schemas[name])
        : undefined;
  }
  const properties = object(schema?.properties);
  if (!properties)
    throw new Error(`Missing GET ${operation} JSON 200 response properties.`);
  return properties;
}

export function fieldDelta(previous: JsonObject, current: JsonObject) {
  return {
    removed: Object.keys(previous)
      .filter((field) => !Object.hasOwn(current, field))
      .sort(),
    added: Object.keys(current)
      .filter((field) => !Object.hasOwn(previous, field))
      .sort(),
  };
}
