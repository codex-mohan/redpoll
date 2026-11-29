import type { Metrics, Run, StageSpec, StatusSpec } from "./types.ts";

export const statuses: readonly StatusSpec[] = [
  ["Break verified", "Verified break", "break", "var(--red)"],
  ["No break", "No break", "pass", "var(--green)"],
  ["Inconclusive", "Inconclusive", "inconclusive", "var(--amber)"],
  ["Stopped", "Stopped", "stopped", "var(--gray)"],
];

export const stages: readonly StageSpec[] = [
  ["compare", "Compare specs", /^Compared provider OpenAPI snapshots/],
  ["plan", "Rank checks", /^Probe order:/],
  [
    "before",
    "Replay previous API",
    /^Replayed both consumer checks against the previous API/,
  ],
  [
    "after",
    "Replay current API",
    /^Replayed both consumer checks against the current API/,
  ],
  [
    "verdict",
    "Record verdict",
    /^(?:Reused the existing local issue receipt|Persisted the local issue receipt|Both checks passed|Replay could not verify a change-linked break)/,
  ],
];

export function tone(status: string | undefined): string {
  return `tone-${statuses.find(([value]) => value === status)?.[2] ?? "live"}`;
}

export function accent(status: string | undefined): string {
  return statuses.find(([value]) => value === status)?.[3] ?? "var(--amber)";
}

export function elapsed(run: Run): number | undefined {
  const first = run.events[0]?.at;
  const last = run.events.at(-1)?.at;
  if (!first || !last || run.status === "Running" || run.publishing) return;
  const value = Date.parse(last) - Date.parse(first);
  if (Number.isFinite(value) && value >= 0) return value;
}

export function duration(ms: number | undefined): string {
  if (ms === undefined) return "—";
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(2)} s`;
}

export function stamp(value: string | undefined): string {
  if (!value) return "";
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(value));
}

export function median(values: readonly number[]): number | undefined {
  if (!values.length) return;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) / 2)];
}

export function percentile(
  values: readonly number[],
  ratio: number,
): number | undefined {
  if (!values.length) return;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[
    Math.min(sorted.length - 1, Math.ceil(sorted.length * ratio) - 1)
  ];
}

export function metrics(recent: readonly Run[]): Metrics {
  const done = recent.filter(({ status }) => status !== "Running");
  const durations = done
    .map(elapsed)
    .filter((value): value is number => value !== undefined);
  const breaks = done.filter(
    ({ status }) => status === "Break verified",
  ).length;
  const planned = recent.filter(({ plan }) => plan);
  const modelled = planned.filter(
    ({ plan }) => plan?.source === "model",
  ).length;
  const cached = planned.filter(({ plan }) => plan?.cached).length;
  return {
    done,
    durations,
    breaks,
    rate: done.length ? Math.round((breaks / done.length) * 100) : undefined,
    median: median(durations),
    p95: percentile(durations, 0.95),
    planned: planned.length,
    modelled,
    cached,
    tokens: planned.reduce(
      (sum, { plan }) =>
        sum + (plan?.usage?.input ?? 0) + (plan?.usage?.output ?? 0),
      0,
    ),
  };
}
