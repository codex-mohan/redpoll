import { correctedConsumers } from "./corrected-consumers.ts";
import { ledgerProbes } from "./ledger-probes.ts";
import { probes as shipmentProbes } from "./shipment-probes.ts";

export type ConsumerProbe = {
  id: string;
  name: string;
  expression: string;
  read: (payload: Record<string, unknown>) => unknown;
};

export type CorrectedConsumer = {
  id: string;
  name: string;
  expression: string;
  field: string;
  expected: string | number | boolean | null;
  read: (payload: Record<string, unknown>) => unknown;
};

export type OperationDefinition = {
  key: OperationKey;
  provider: ProviderId;
  providerLabel: string;
  label: string;
  operation: string;
  sample: string;
  sourceName: string;
  source: URL;
  correctedSource: URL;
  migrationProfile: URL;
  probes: readonly ConsumerProbe[];
  probeFields: Record<string, readonly string[]>;
  corrected: CorrectedConsumer;
  removedField: string;
  replacementField: string;
  expected: string | number;
  issueTitle: string;
  migration: string;
};

export type ProviderId = "shipment" | "ledger";
export type OperationKey = "shipment" | "ledger";

export const operations: Record<OperationKey, OperationDefinition> = {
  shipment: {
    key: "shipment",
    provider: "shipment",
    providerLabel: "Shipment sandbox",
    label: "Shipment API",
    operation: "/shipments/{id}",
    sample: "shipments/demo",
    sourceName: "shipment-probes.ts",
    source: new URL("./shipment-probes.ts", import.meta.url),
    correctedSource: new URL("./corrected-consumers.ts", import.meta.url),
    migrationProfile: new URL("./migration-profile.json", import.meta.url),
    probes: shipmentProbes,
    probeFields: {
      legacy: ["state"],
      compatible: ["status", "state"],
    },
    corrected: correctedConsumers.shipment,
    removedField: "state",
    replacementField: "status",
    expected: "in_transit",
    issueTitle: "Restore shipment state after provider change",
    migration: "use status with state as a compatibility fallback",
  },
  ledger: {
    key: "ledger",
    provider: "ledger",
    providerLabel: "Ledger sandbox",
    label: "Ledger API",
    operation: "/ledger/accounts/{id}",
    sample: "ledger/accounts/demo",
    sourceName: "ledger-probes.ts",
    source: new URL("./ledger-probes.ts", import.meta.url),
    correctedSource: new URL("./corrected-consumers.ts", import.meta.url),
    migrationProfile: new URL(
      "./ledger-migration-profile.json",
      import.meta.url,
    ),
    probes: ledgerProbes,
    probeFields: {
      "ledger-legacy": ["balance_cents"],
      "ledger-compatible": ["available_cents", "balance_cents"],
    },
    corrected: correctedConsumers.ledger,
    removedField: "balance_cents",
    replacementField: "available_cents",
    expected: 1550,
    issueTitle: "Restore ledger balance after provider change",
    migration:
      "use available_cents with balance_cents as a compatibility fallback",
  },
};

export const providers: ReadonlyArray<{
  id: ProviderId;
  label: string;
  operations: readonly OperationKey[];
}> = [
  { id: "shipment", label: "Shipment sandbox", operations: ["shipment"] },
  { id: "ledger", label: "Ledger sandbox", operations: ["ledger"] },
];

export function isProviderId(value: unknown): value is ProviderId {
  return (
    typeof value === "string" &&
    providers.some(({ id }) => id === (value as ProviderId))
  );
}

export function isOperationKey(value: unknown): value is OperationKey {
  return typeof value === "string" && Object.hasOwn(operations, value);
}

/** The operation a provider exposes; a provider currently owns one operation. */
export function operationFor(
  provider: ProviderId,
  key?: OperationKey,
): OperationDefinition {
  const definition = key
    ? operations[key]
    : (Object.values(operations).find((entry) => entry.provider === provider) as
        | OperationDefinition
        | undefined);
  if (!definition || definition.provider !== provider)
    throw new Error(`${provider} does not expose ${key ?? "an operation"}.`);
  return definition;
}
