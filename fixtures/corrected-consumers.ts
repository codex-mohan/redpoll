/**
 * Corrected consumers.
 *
 * A correction is source, not a model guess: each declaration reads the
 * replacement field the provider introduced and names the value it expects.
 * The replay engine runs these against the identical current payload that
 * broke the unchanged consumer. Whether the correction passes or fails is
 * recorded as evidence; it never replaces the regression verdict.
 */

export type CorrectedShipment = Record<string, unknown>;
export type CorrectedAccount = Record<string, unknown>;

export const correctedConsumers = {
  shipment: {
    id: "corrected-shipment",
    name: "Corrected shipment consumer",
    expression: "shipment.status",
    field: "status",
    expected: "in_transit",
    read: (shipment: CorrectedShipment) => shipment.status,
  },
  ledger: {
    id: "corrected-ledger",
    name: "Corrected ledger consumer",
    expression: "account.available_cents",
    field: "available_cents",
    expected: 1550,
    read: (account: CorrectedAccount) => account.available_cents,
  },
  // Deliberate negative fixtures: these read the removed field or expect a
  // different value, so a regression replay must report Fix inconclusive.
  incorrect: {
    removedField: {
      id: "incorrect-removed-field",
      name: "Incorrect correction (reads the removed field)",
      expression: "shipment.state",
      field: "state",
      expected: "in_transit",
      read: (shipment: CorrectedShipment) => shipment.state,
    },
    wrongExpected: {
      id: "incorrect-expected",
      name: "Incorrect correction (wrong expected value)",
      expression: "shipment.status",
      field: "status",
      expected: "delivered",
      read: (shipment: CorrectedShipment) => shipment.status,
    },
  },
} as const;
