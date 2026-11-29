export const scenarios = {
  removed: "Breaking change",
  handled: "Additive change",
  delayed: "Slow response",
  baseline: "Failing baseline",
  unavailable: "Provider unavailable",
} as const;

export type Scenario = keyof typeof scenarios;

export function isScenario(value: unknown): value is Scenario {
  return typeof value === "string" && Object.hasOwn(scenarios, value);
}
