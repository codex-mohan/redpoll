import type { Metrics, Run, StageId, StageSpec, StatusSpec } from "./types.ts";

export const statuses: readonly StatusSpec[] = [
  ["Break verified", "Verified break", "break", "var(--red)"],
  ["No break", "No break", "pass", "var(--green)"],
  ["Inconclusive", "Inconclusive", "inconclusive", "var(--amber)"],
  ["Stopped", "Stopped", "stopped", "var(--gray)"],
];

export const stages: readonly StageSpec[] = [
  ["compare", "Compare", /^Compared provider OpenAPI snapshots/],
  ["plan", "Plan", /^Probe order:/],
  [
    "before",
    "Previous",
    /^Replayed both consumer checks against the previous API/,
  ],
  [
    "after",
    "Current",
    /^Replayed both consumer checks against the current API/,
  ],
  [
    "verdict",
    "Verdict",
    /^(?:Reused the existing local issue receipt|Persisted the local issue receipt|Both checks passed|Replay could not verify a change-linked break)/,
  ],
];

export function repositoryOf(
  run: Pick<Run, "repo" | "trigger">,
): string | undefined {
  return run.repo ?? run.trigger?.repo;
}

export function runScope(
  run: Pick<Run, "repo" | "trigger" | "origin" | "provider">,
): string {
  const repo = repositoryOf(run);
  if (run.origin === "review" && repo) return repo;
  return repo ? `${repo} · Fixture replay` : `Fixture · ${run.provider}`;
}

/** The repository associated with a run, or its standalone fixture provider. */
export function identityOf(run: Run): string {
  return repositoryOf(run) ?? run.provider;
}

/**
 * A stable colour per identity, ordered by name so the same repository keeps
 * its accent as runs arrive. Colours here mean *which repository*, never
 * verdict state; the verdict stays in text and in the tone tokens.
 */
export function identityAccents(runs: readonly Run[]): Map<string, string> {
  const names = [...new Set(runs.map(identityOf))].sort();
  const palette = [
    "var(--amber)",
    "var(--blue)",
    "var(--violet)",
    "var(--gray)",
  ];
  return new Map(
    names.map((name, index) => [name, palette[index % palette.length]]),
  );
}

/** The recorded event that carries the corrected-consumer result. */
const fixEvent = /^Fix (?:verified|inconclusive)\b/;

/**
 * The recorded run truncated to its first `count` events.
 *
 * A replay finishes in tens of milliseconds, so every recorded frame reaches
 * the browser in one burst. Rendering the finished object hides the order it
 * happened in; rendering this projection walks the real recorded sequence
 * instead. Nothing is invented: the events, their order and their timestamps
 * are the ones the runtime wrote, and evidence a later stage produced stays
 * withheld until that stage is reached.
 */
export function revealed(run: Run, count: number): Run {
  if (count >= run.events.length) return run;
  const events = run.events.slice(0, Math.max(0, count));
  const reached = (id: StageId) => {
    const spec = stages.find(([value]) => value === id);
    return events.some(({ stage, message }) =>
      stage ? stage === id : Boolean(spec?.[2].test(message)),
    );
  };
  const compared = reached("compare");
  const planned = reached("plan");
  const before = reached("before");
  const after = reached("after");
  const verdict = reached("verdict");
  const fixed =
    after &&
    (run.fix === undefined ||
      events.some(({ message }) => fixEvent.test(message)));
  return {
    ...run,
    status: "Running",
    events,
    specs: compared ? run.specs : undefined,
    changes: compared ? run.changes : undefined,
    plan: planned ? run.plan : undefined,
    probes: run.probes.map((probe) => ({
      ...probe,
      before: before ? probe.before : undefined,
      after: after ? probe.after : undefined,
    })),
    fix: fixed ? run.fix : undefined,
    issue: verdict ? run.issue : undefined,
    delivery: verdict ? run.delivery : undefined,
    publishing: false,
  };
}

/**
 * Milliseconds from the first recorded event to the event at `index`.
 * Undefined until that event exists, so a stage never shows a guessed offset.
 */
export function offset(run: Run, index: number): number | undefined {
  const first = run.events[0]?.at;
  const at = run.events[index]?.at;
  if (!first || !at) return;
  const value = Date.parse(at) - Date.parse(first);
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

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
