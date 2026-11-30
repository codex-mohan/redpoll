import type { OperationKey, ProviderId } from "../../fixtures/catalog.ts";
import type { Scenario } from "../../fixtures/scenarios.ts";

export const corpusScenarios: readonly Scenario[] = [
  "removed",
  "handled",
  "baseline",
  "unavailable",
];

export const expectedVerdicts: Record<Scenario, string> = {
  delayed: "Stopped",
  removed: "Break verified",
  handled: "No break",
  baseline: "Inconclusive",
  unavailable: "Inconclusive",
};

export const expectedFix: Record<Scenario, string> = {
  delayed: "Fix inconclusive",
  removed: "Fix verified",
  handled: "Fix inconclusive",
  baseline: "Fix inconclusive",
  unavailable: "Fix inconclusive",
};

type CorpusRun = {
  status: string;
  publishing?: boolean;
  provider?: string;
  events: Array<{ message: string }>;
  fix?: { status: string; reason: string };
  issue?: { id: string };
  probes?: Array<{
    before?: { payload?: Record<string, unknown> };
  }>;
};

type CorpusReplay = {
  start: (
    scenario: Scenario,
    demoSession?: string,
    origin?: string,
    selection?: { provider?: ProviderId; operation?: OperationKey },
  ) => ({ id: string } & CorpusRun) | undefined;
  get: (id: string) => CorpusRun | undefined;
};

export type MatrixResult = {
  provider: ProviderId;
  operation: OperationKey;
  scenario: Scenario;
  expectedVerdict: string;
  observedVerdict: string;
  expectedFix: string;
  observedFix: string;
  /** The provider the replay recorded, and the sandbox marker in its payload. */
  observedProvider: string | null;
  payloadProvider: string | null;
  latencyMs: number;
  issueCreated: boolean;
  failureDetail: string | null;
  passed: boolean;
};

export async function evaluateCorpus(options: {
  replay: CorpusReplay;
  providers: readonly ProviderId[];
  operations: readonly OperationKey[];
  scenarios?: readonly Scenario[];
  timeoutMs?: number;
  pollMs?: number;
}): Promise<MatrixResult[]> {
  const scenarios = options.scenarios ?? corpusScenarios;
  const timeout = options.timeoutMs ?? 5000;
  const poll = options.pollMs ?? 20;
  const results: MatrixResult[] = [];
  for (const provider of options.providers) {
    for (const operation of options.operations) {
      for (const scenario of scenarios) {
        const started = options.replay.start(scenario, undefined, "event", {
          provider,
          operation,
        });
        if (!started) throw new Error("Replay capacity exceeded.");
        const began = performance.now();
        let run = options.replay.get(started.id) ?? started;
        while (
          (run.status === "Running" || run.publishing) &&
          performance.now() - began < timeout
        ) {
          await new Promise((resolve) => setTimeout(resolve, poll));
          run = options.replay.get(started.id) ?? run;
        }
        const latencyMs = Math.round(performance.now() - began);
        const failure = run.events.at(-1)?.message ?? null;
        const observedVerdict = run.status;
        const observedFix = run.fix?.status ?? "none";
        const marker = run.probes?.[0]?.before?.payload?.provider;
        const payloadProvider = typeof marker === "string" ? marker : null;
        const observedProvider = run.provider ?? null;
        // A verdict that matches the expected word is not enough: the replay
        // and the bytes it read must both belong to the provider under test.
        const providerMatches =
          (observedProvider === null || observedProvider === provider) &&
          (payloadProvider === null || payloadProvider === provider);
        results.push({
          provider,
          operation,
          scenario,
          expectedVerdict: expectedVerdicts[scenario],
          observedVerdict,
          expectedFix: expectedFix[scenario],
          observedFix,
          observedProvider,
          payloadProvider,
          latencyMs,
          issueCreated: Boolean(run.issue),
          failureDetail:
            scenario === "unavailable" || scenario === "baseline"
              ? failure
              : null,
          passed:
            observedVerdict === expectedVerdicts[scenario] &&
            observedFix === expectedFix[scenario] &&
            providerMatches,
        });
      }
    }
  }
  return results;
}
