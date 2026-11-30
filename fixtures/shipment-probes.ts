export type Shipment = Record<string, unknown>;

// Live review proof: this branch exists to exercise pull request review.
export const probes = [
  {
    id: "legacy",
    name: "Legacy shipment consumer",
    expression: "shipment.state",
    read: (shipment: Shipment) => shipment.state,
  },
  {
    id: "compatible",
    name: "Compatible shipment consumer",
    expression: "shipment.status ?? shipment.state",
    read: (shipment: Shipment) => shipment.status ?? shipment.state,
  },
] as const;
