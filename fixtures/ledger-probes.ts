export type LedgerAccount = Record<string, unknown>;

/**
 * Second-operation consumers. The ledger provider renames `balance_cents` to
 * `available_cents` in the same way the shipment provider renames `state`.
 * These checks are pinned source and are replayed unchanged against both
 * provider versions, exactly like `shipment-probes.ts`.
 */
export const ledgerProbes = [
  {
    id: "ledger-legacy",
    name: "Legacy ledger consumer",
    expression: "account.balance_cents",
    read: (account: LedgerAccount) => account.balance_cents,
  },
  {
    id: "ledger-compatible",
    name: "Compatible ledger consumer",
    expression: "account.available_cents ?? account.balance_cents",
    read: (account: LedgerAccount) =>
      account.available_cents ?? account.balance_cents,
  },
] as const;
