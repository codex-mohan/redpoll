import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";

const payloads = {
  previous: { state: "in_transit" },
  removed: { status: "in_transit" },
  handled: { state: "in_transit", carrier: "demonstration" },
  delayed: { status: "in_transit" },
  baseline: { status: "in_transit" },
  unstable: { state: "queued" },
  unavailable: { status: "in_transit" },
} as const;

export const operation = "/shipments/{id}";

export function createProvider() {
  return createServer(async (req, res) => {
    const [, version, route, item, extra] = req.url?.split("/") ?? [];
    if (
      req.method !== "GET" ||
      !Object.hasOwn(payloads, version) ||
      extra !== undefined ||
      !(
        (route === "openapi.json" && !item) ||
        (route === "shipments" && item === "demo")
      )
    ) {
      res.writeHead(404).end();
      return;
    }

    const payload = payloads[version as keyof typeof payloads];
    if (version === "unavailable" && route === "shipments") {
      res.writeHead(503).end();
      return;
    }
    if (version === "delayed" && route === "shipments") {
      const controller = new AbortController();
      res.once("close", () => controller.abort());
      try {
        await delay(4000, undefined, { signal: controller.signal });
      } catch {
        return;
      }
    }

    const properties = Object.fromEntries(
      Object.keys(payload).map((name) => [name, { type: "string" }]),
    );
    const schema = { type: "object", properties };
    const body =
      route === "openapi.json"
        ? {
            openapi: "3.1.0",
            paths: {
              [operation]: {
                get: {
                  responses: {
                    200: { content: { "application/json": { schema } } },
                  },
                },
              },
            },
          }
        : payload;
    res
      .writeHead(200, { "Content-Type": "application/json" })
      .end(JSON.stringify(body));
  });
}
