import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import {
  type OperationKey,
  operationFor,
  operations,
  type ProviderId,
} from "./catalog.ts";

/**
 * Each sandbox serves both operations, but its payloads and OpenAPI document
 * carry that provider's identity. Provider and operation are independent
 * evaluation axes: the same operation against `shipment` and against `ledger`
 * must exercise different provider state while preserving the same scenario
 * outcomes.
 */
const payloads: Record<
  OperationKey,
  Record<string, Record<string, unknown>>
> = {
  shipment: {
    previous: { state: "in_transit" },
    removed: { status: "in_transit" },
    handled: { state: "in_transit", carrier: "demonstration" },
    delayed: { status: "in_transit" },
    baseline: { status: "in_transit" },
    unstable: { state: "queued" },
    unavailable: { status: "in_transit" },
  },
  ledger: {
    previous: { balance_cents: 1550, currency: "usd" },
    removed: { available_cents: 1550, currency: "usd" },
    handled: { balance_cents: 1550, available_cents: 1550, currency: "usd" },
    delayed: { available_cents: 1550, currency: "usd" },
    baseline: { available_cents: 1550, currency: "usd" },
    unstable: { balance_cents: 0, currency: "usd" },
    unavailable: { available_cents: 1550, currency: "usd" },
  },
};

const versions: Record<string, true> = {
  previous: true,
  removed: true,
  handled: true,
  delayed: true,
  baseline: true,
  unstable: true,
  unavailable: true,
};

function payloadFor(
  providerId: ProviderId,
  operationKey: OperationKey,
  version: string,
): Record<string, unknown> {
  const fields = payloads[operationKey][version];
  if (!fields) throw new Error(`No ${operationKey} payload for ${version}.`);
  return { provider: providerId, ...fields };
}

export const operation = operationFor("shipment").operation;

const samples = new Map(
  Object.values(operations).map((definition) => [
    definition.sample,
    definition,
  ]),
);

/**
 * One versioned provider sandbox. Both sandboxes serve both operations, so a
 * provider and an operation are independent evaluation axes. The provider id
 * is part of every payload and OpenAPI document, so an evaluation that mounts
 * the wrong sandbox cannot silently pass by reading identical bytes.
 */
export function createProvider(providerId: ProviderId = "shipment") {
  return createServer(async (req, res) => {
    const [version, ...rest] = (req.url?.split("/") ?? []).filter(Boolean);
    const route = rest.join("/");
    const definition = samples.get(route);
    const spec = route === "openapi.json";
    if (
      req.method !== "GET" ||
      (!spec && !definition) ||
      !version ||
      !Object.hasOwn(versions, version)
    ) {
      res.writeHead(404).end();
      return;
    }

    const sample = !spec;
    if (version === "unavailable" && sample) {
      res.writeHead(503, { "X-Redpoll-Sandbox": providerId }).end();
      return;
    }
    if (version === "delayed" && sample) {
      const controller = new AbortController();
      res.once("close", () => controller.abort());
      try {
        await delay(4000, undefined, { signal: controller.signal });
      } catch {
        return;
      }
    }

    const paths = Object.fromEntries(
      Object.values(operations).map((entry) => {
        const fields = payloadFor(
          providerId,
          entry.key,
          version === "unstable" ? "unstable" : version,
        );
        const properties = Object.fromEntries(
          Object.keys(fields).map((name) => [name, { type: "string" }]),
        );
        return [
          entry.operation,
          {
            get: {
              responses: {
                200: {
                  content: {
                    "application/json": {
                      schema: { type: "object", properties },
                    },
                  },
                },
              },
            },
          },
        ];
      }),
    );
    const body = sample
      ? definition
        ? payloadFor(providerId, definition.key, version)
        : undefined
      : {
          openapi: "3.1.0",
          info: { title: `${providerId} sandbox`, version },
          paths,
        };
    res
      .writeHead(200, {
        "Content-Type": "application/json",
        "X-Redpoll-Sandbox": providerId,
      })
      .end(JSON.stringify(body));
  });
}
