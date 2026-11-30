import { createHash } from "node:crypto";
import { readJsonObject } from "../packages/contracts/http.ts";
import {
  createSnapshotCache,
  parseSnapshotSources,
  type SnapshotSource,
} from "../packages/contracts/snapshot.ts";
import {
  type OperationDefinition,
  type OperationKey,
  operationFor,
  operations,
  type ProviderId,
  providers,
} from "./catalog.ts";
import type { Scenario } from "./scenarios.ts";

export type SpecSide = {
  spec: string;
  payload: string;
};

export type Resolution = {
  provider: ProviderId;
  operation: OperationDefinition;
  scenario: Scenario;
  previous: SpecSide;
  current: SpecSide;
};

export type SpecRead = {
  spec: Record<string, unknown>;
  hash: string;
  source: "fixture" | "snapshot";
  snapshot?: string;
  notModified: boolean;
  fetchedAt: string;
};

export type ProviderResolver = {
  providers: typeof providers;
  operations: typeof operations;
  resolve: (
    provider: ProviderId,
    scenario: Scenario,
    operation?: OperationKey,
  ) => Resolution;
  readSpec: (
    provider: ProviderId,
    side: "previous" | "current",
    scenario: Scenario,
    signal: AbortSignal,
    operation?: OperationKey,
  ) => Promise<SpecRead>;
  sampleForOperation: (operation: string) => string;
  baseForOperation: (operation: string) => string;
  snapshotSources: readonly SnapshotSource[];
};

/** The fixture version each side reads. A failing baseline replays `unstable`. */
export function versionFor(
  side: "previous" | "current",
  scenario: Scenario,
): string {
  return side === "previous" && scenario === "baseline"
    ? "unstable"
    : side === "previous"
      ? "previous"
      : scenario;
}

/**
 * A provider resolver replaces the replay engine's single hard-coded fixture
 * URL. Bases are operator-controlled loopback sandboxes; specs may be
 * overridden by pinned allowlisted snapshots under the same provider/side name.
 */
export function createProviderResolver(options: {
  bases: Record<ProviderId, string>;
  snapshots?: readonly SnapshotSource[];
  request?: typeof fetch;
  timeoutMs?: number;
  maxBytes?: number;
  now?: () => number;
}): ProviderResolver {
  const sources = options.snapshots ?? [];
  const cache = createSnapshotCache({
    sources,
    request: options.request,
    timeoutMs: options.timeoutMs,
    maxBytes: options.maxBytes,
    now: options.now,
  });

  const resolve = (
    provider: ProviderId,
    scenario: Scenario,
    operationKey?: OperationKey,
  ): Resolution => {
    const operation = operationKey
      ? operations[operationKey]
      : operationFor(provider);
    const base = options.bases[provider];
    if (!base) throw new Error(`No sandbox is configured for ${provider}.`);
    const side = (name: "previous" | "current"): SpecSide => {
      const version = versionFor(name, scenario);
      return {
        spec: `${base}/${version}/openapi.json`,
        payload: `${base}/${version}/${operation.sample}`,
      };
    };
    return {
      provider,
      operation,
      scenario,
      previous: side("previous"),
      current: side("current"),
    };
  };

  const readSpec: ProviderResolver["readSpec"] = async (
    provider,
    side,
    scenario,
    signal,
    operation,
  ) => {
    // A pinned snapshot is only interchangeable within one provider,
    // operation, release scenario and side. A removed schema pinned for one
    // scenario must never answer for a scenario that serves a different one.
    const operationKey = operation ?? operationFor(provider).key;
    const snapshotName = `${provider}-${operationKey}-${scenario}-${side}`;
    if (cache.has(snapshotName)) {
      const snapshot = await cache.load(snapshotName, signal);
      return {
        spec: snapshot.spec,
        hash: snapshot.hash,
        source: "snapshot",
        snapshot: snapshotName,
        notModified: snapshot.notModified,
        fetchedAt: snapshot.fetchedAt,
      };
    }
    const version = versionFor(side, scenario);
    const base = options.bases[provider];
    const spec = await readJsonObject(
      `${base}/${version}/openapi.json`,
      signal,
    );
    const hash = hashSpec(spec);
    return {
      spec,
      hash,
      source: "fixture",
      notModified: false,
      fetchedAt: new Date(options.now?.() ?? Date.now()).toISOString(),
    };
  };

  return {
    providers,
    operations,
    resolve,
    readSpec,
    sampleForOperation(operation) {
      const found = Object.values(operations).find(
        (entry) => entry.operation === operation,
      );
      if (!found) throw new Error(`No sandbox serves ${operation}.`);
      return found.sample;
    },
    baseForOperation(operation) {
      const found = Object.values(operations).find(
        (entry) => entry.operation === operation,
      );
      if (!found) throw new Error(`No sandbox serves ${operation}.`);
      return options.bases[found.provider];
    },
    snapshotSources: sources,
  };
}

function hashSpec(spec: Record<string, unknown>): string {
  return createHash("sha256").update(JSON.stringify(spec)).digest("hex");
}

export function resolverFromEnv(
  env: NodeJS.ProcessEnv,
  bases: Record<ProviderId, string>,
  request?: typeof fetch,
): ProviderResolver {
  return createProviderResolver({
    bases,
    snapshots: parseSnapshotSources(env.REDPOLL_SPEC_SOURCES),
    request,
  });
}
