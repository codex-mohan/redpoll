import { object } from "./http.ts";

/**
 * Correction verification.
 *
 * The deterministic part of "verifying a fix": the unchanged consumer must
 * have passed the previous payload and failed the current one; the corrected
 * consumer must read a field the current payload still has and observe the
 * expected value. No model chooses this outcome.
 */

export type CorrectionSide = {
  payload: Record<string, unknown>;
  actual: unknown;
  passed: boolean;
};

export type CorrectionInput = {
  legacy: {
    field: string;
    expected: unknown;
    before: CorrectionSide;
    after: CorrectionSide;
  };
  corrected: {
    field: string;
    expected: unknown;
    before: CorrectionSide;
    after: CorrectionSide;
  };
  changes: { removed: string[]; added: string[] };
  ambiguous?: boolean;
};

export type CorrectionVerdict = {
  status: "Fix verified" | "Fix inconclusive";
  reason: string;
  verifiedAt: string;
};

export function verifyCorrection(
  input: CorrectionInput,
  now = () => new Date().toISOString(),
): CorrectionVerdict {
  const inconclusive = (reason: string): CorrectionVerdict => ({
    status: "Fix inconclusive",
    reason,
    verifiedAt: now(),
  });
  if (!input.legacy.before.passed)
    return inconclusive(
      "The unchanged consumer did not pass the previous payload.",
    );
  if (input.legacy.after.passed)
    return inconclusive(
      "The unchanged consumer still passes the current payload.",
    );
  if (!input.changes.removed.includes(input.legacy.field))
    return inconclusive("The regression is not tied to a removed field.");
  if (input.corrected.field === input.legacy.field)
    return inconclusive("The correction still reads the removed field.");
  if (input.corrected.expected !== input.legacy.expected)
    return inconclusive("The correction changed the expected value.");
  if (input.ambiguous)
    return inconclusive("The replacement field mapping is ambiguous.");
  const current = object(input.corrected.after.payload);
  if (!current || !Object.hasOwn(current, input.corrected.field))
    return inconclusive(
      "The corrected field is absent from the current payload.",
    );
  if (!input.corrected.after.passed)
    return inconclusive(
      "The corrected consumer does not pass the current payload.",
    );
  return {
    status: "Fix verified",
    reason: `The corrected consumer reads ${input.corrected.field} and passes against the identical current payload.`,
    verifiedAt: now(),
  };
}
