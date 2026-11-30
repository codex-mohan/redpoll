import { MotionConfig, motion, useReducedMotion } from "framer-motion";
import { useMemo } from "react";
import { BarRows, Histogram } from "./charts.tsx";
import { duration, elapsed, median, metrics, statuses } from "./metrics.ts";
import { mount } from "./mount.ts";
import { motionMode } from "./prefs.ts";
import type { BarRow, Bucket, Names, Run, StatusTone } from "./types.ts";
import { Ring } from "./vendor/bklit/ring.tsx";
import { RingChart } from "./vendor/bklit/ring-chart.tsx";

/**
 * Insights: aggregate views over stored runs. Each panel answers a question the
 * operator would otherwise have to read twenty traces to answer.
 */

type HeadlineItem = {
  label: string;
  value: string;
  note: string;
  accent: string;
};

function Headline({ recent }: { recent: readonly Run[] }) {
  const reduce = useReducedMotion();
  const data = useMemo(() => metrics(recent), [recent]);
  const reused = recent.filter(({ issue }) => issue?.reused).length;
  const items: HeadlineItem[] = [
    {
      label: "Verification rate",
      value: data.rate === undefined ? "—" : `${data.rate}%`,
      note: `${data.breaks} of ${data.done.length} finished runs proved a break`,
      accent: "var(--red)",
    },
    {
      label: "Median / p95",
      value: duration(data.median),
      note: `p95 ${duration(data.p95)} across ${data.durations.length} runs`,
      accent: "var(--green)",
    },
    {
      label: "Model-planned",
      value: `${data.modelled}/${data.planned}`,
      note: `${data.cached} cached · ${data.tokens.toLocaleString()} tokens`,
      accent: "var(--amber)",
    },
    {
      label: "Receipts reused",
      value: String(reused),
      note: `${recent.filter(({ issue }) => issue).length} runs produced a receipt`,
      accent: "var(--gray)",
    },
  ];
  return (
    <div className="insight-headline">
      {items.map(({ label, value, note, accent }, index) => (
        <motion.article
          key={label}
          initial={reduce ? false : { opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: index * 0.05, duration: 0.35 }}
        >
          <p className="stat-label">{label}</p>
          <p className="insight-value" style={{ color: accent }}>
            {value}
          </p>
          <p className="stat-note">{note}</p>
        </motion.article>
      ))}
    </div>
  );
}

function OutcomeRing({ recent }: { recent: readonly Run[] }) {
  const reduce = useReducedMotion() || motionMode() === "always";
  const counts = statuses.map(([status, label, style, color]) => ({
    label,
    style,
    color,
    value: recent.filter(({ status: value }) => value === status).length,
  }));
  const total = counts.reduce((sum, { value }) => sum + value, 0);
  const data = counts.map((item) => ({
    ...item,
    maxValue: Math.max(total, 1),
  }));
  const signature = `${total}:${counts.map(({ value }) => value).join("-")}`;
  return (
    <section className="panel insight-panel" aria-labelledby="ring-title">
      <header className="panel-heading">
        <div>
          <h2 id="ring-title">Run outcomes</h2>
          <p>Every stored replay by verdict.</p>
        </div>
        <span className="chart-window">{total} finished</span>
      </header>
      <div className="chart-body outcome-body">
        <div
          className="outcome-ring"
          data-chart="bklit-ring"
          aria-hidden="true"
        >
          <RingChart
            key={signature}
            data={data}
            size={148}
            baseInnerRadius={40}
            strokeWidth={4}
            ringGap={3}
            animationDuration={reduce ? 0 : 420}
            enterStaggerScale={0.35}
          >
            {data.map(({ label, color }, index) => (
              <Ring
                key={label}
                index={index}
                color={color}
                animate={!reduce}
                showGlow={false}
              />
            ))}
          </RingChart>
          <div className="ring-label">
            <strong>{total}</strong>
            <span>finished</span>
          </div>
        </div>
        <ul className="legend" aria-label={`${total} finished runs by outcome`}>
          {counts.map(({ label, value, style }) => (
            <li key={label}>
              <i className={`tone-${style}`} aria-hidden="true" />
              <span>{label}</span>
              <motion.b
                key={value}
                initial={reduce ? false : { opacity: 0.4, y: -2 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: reduce ? 0 : 0.3 }}
              >
                {value}
              </motion.b>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

const buckets = [
  { label: "< 50", min: 0, max: 50 },
  { label: "50–100", min: 50, max: 100 },
  { label: "100–250", min: 100, max: 250 },
  { label: "250–500", min: 250, max: 500 },
  { label: "0.5–1s", min: 500, max: 1000 },
  { label: "≥ 1s", min: 1000, max: Number.POSITIVE_INFINITY },
];

function LatencyDistribution({ recent }: { recent: readonly Run[] }) {
  const values = useMemo(
    () =>
      recent
        .map(elapsed)
        .filter((value): value is number => value !== undefined),
    [recent],
  );
  const data: Bucket[] = buckets.map(({ label, min, max }) => ({
    label,
    value: values.filter((value) => value >= min && value < max).length,
  }));
  return (
    <section className="panel insight-panel" aria-labelledby="hist-title">
      <header className="panel-heading">
        <div>
          <h2 id="hist-title">Duration distribution</h2>
          <p>
            Buckets, not averages: one slow provider cannot hide behind a
            median.
          </p>
        </div>
        <span className="chart-window">median {duration(median(values))}</span>
      </header>
      <div className="chart-body">
        {values.length ? (
          <Histogram buckets={data} ariaLabel="Replays per duration bucket" />
        ) : (
          <div className="chart-empty">
            Distribution appears after a replay finishes.
          </div>
        )}
      </div>
    </section>
  );
}

function StageTimings({ recent }: { recent: readonly Run[] }) {
  const rows: BarRow[] = useMemo(() => {
    const totals: Record<string, number[]> = {};
    for (const run of recent) {
      let previous = Date.parse(run.events[0]?.at ?? "");
      for (const entry of run.events) {
        const at = Date.parse(entry.at);
        if (!Number.isFinite(at) || !Number.isFinite(previous)) continue;
        const key = entry.stage;
        if (key) {
          totals[key] ??= [];
          totals[key].push(at - previous);
          previous = at;
        } else {
          previous = at;
        }
      }
    }
    const labels: Array<[string, string]> = [
      ["compare", "Compare specs"],
      ["plan", "Rank checks"],
      ["before", "Replay previous"],
      ["after", "Replay current"],
      ["verdict", "Record verdict"],
    ];
    return labels.map(([id, label]) => {
      const values = totals[id] ?? [];
      return {
        id,
        label,
        value: values.length
          ? Math.round(
              values.reduce((sum, value) => sum + value, 0) / values.length,
            )
          : 0,
        detail: `${values.length} run${values.length === 1 ? "" : "s"}`,
      };
    });
  }, [recent]);
  return (
    <section className="panel insight-panel" aria-labelledby="stage-title">
      <header className="panel-heading">
        <div>
          <h2 id="stage-title">Where the time goes</h2>
          <p>Average milliseconds per stage, across finished runs.</p>
        </div>
      </header>
      <div className="chart-body">
        <BarRows
          ariaLabel="Average stage duration"
          format={(value) => duration(value)}
          rows={rows}
        />
      </div>
    </section>
  );
}

type ProbeHistory = {
  id: string;
  name: string;
  before: boolean[];
  after: boolean[];
};

function ConsumerResilience({ recent }: { recent: readonly Run[] }) {
  const probes = useMemo(() => {
    const byId: Record<string, ProbeHistory> = {};
    for (const run of recent) {
      for (const probe of run.probes) {
        byId[probe.id] ??= {
          id: probe.id,
          name: probe.name,
          before: [],
          after: [],
        };
        if (probe.before) byId[probe.id].before.push(probe.before.passed);
        if (probe.after) byId[probe.id].after.push(probe.after.passed);
      }
    }
    return Object.values(byId);
  }, [recent]);
  const rate = (values: readonly boolean[]) =>
    values.length
      ? Math.round((values.filter(Boolean).length / values.length) * 100)
      : 0;
  return (
    <section className="panel insight-panel" aria-labelledby="consumer-title">
      <header className="panel-heading">
        <div>
          <h2 id="consumer-title">Consumer resilience</h2>
          <p>Pass rate of the same assertion before and after the release.</p>
        </div>
      </header>
      <div className="chart-body">
        {probes.length ? (
          <BarRows
            ariaLabel="Current API pass rate by probe"
            format={(value) => `${value}%`}
            rows={probes.map(({ id, name, before, after }) => ({
              id,
              label: name,
              value: rate(after),
              detail: `previous ${rate(before)}% · current ${rate(after)}% across ${after.length} replays`,
              tone: (rate(after) < rate(before)
                ? "tone-break"
                : "tone-pass") as StatusTone,
            }))}
          />
        ) : (
          <div className="chart-empty">
            Consumer outcomes appear after a replay.
          </div>
        )}
      </div>
    </section>
  );
}

type ScenarioGroup = {
  scenario: string;
  total: number;
  parts: Array<{ status: string; label: string; style: string; value: number }>;
};

function ScenarioOutcomes({
  recent,
  names,
}: {
  recent: readonly Run[];
  names: Names;
}) {
  const groups: ScenarioGroup[] = useMemo(() => {
    const byScenario: Record<string, Run[]> = {};
    for (const run of recent) {
      byScenario[run.scenario] ??= [];
      byScenario[run.scenario].push(run);
    }
    return Object.entries(byScenario).map(([scenario, runs]) => ({
      scenario,
      total: runs.length,
      parts: statuses.map(([status, label, style]) => ({
        status,
        label,
        style,
        value: runs.filter(({ status: value }) => value === status).length,
      })),
    }));
  }, [recent]);
  const reduce = useReducedMotion();
  return (
    <section className="panel insight-panel" aria-labelledby="scenario-title">
      <header className="panel-heading">
        <div>
          <h2 id="scenario-title">Scenario coverage</h2>
          <p>Which provider paths the operator actually exercises.</p>
        </div>
        <span className="chart-window">{statuses.length} outcomes</span>
      </header>
      <div className="chart-body">
        {groups.length ? (
          <ul className="scenario-list">
            {groups.map(({ scenario, total, parts }, index) => (
              <li key={scenario}>
                <div className="mix-label">
                  <span>{names[scenario] ?? scenario}</span>
                  <b>{total}</b>
                </div>
                <span className="mix-track" aria-hidden="true">
                  {parts
                    .filter(({ value }) => value > 0)
                    .map(({ status, label, style, value }) => (
                      <motion.i
                        key={status}
                        className={`tone-${style}`}
                        title={`${label}: ${value}`}
                        initial={reduce ? false : { scaleX: 0 }}
                        animate={{ scaleX: 1 }}
                        transition={{ delay: index * 0.04, duration: 0.4 }}
                        style={{ width: `${(value / total) * 100}%` }}
                      />
                    ))}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <div className="chart-empty">
            Scenario coverage appears after a replay.
          </div>
        )}
      </div>
    </section>
  );
}

function PlannerMix({ recent }: { recent: readonly Run[] }) {
  const sources = useMemo(() => {
    const planned = recent.filter(({ plan }) => plan);
    const counts = {
      model: planned.filter(
        ({ plan }) => plan?.source === "model" && !plan.cached,
      ).length,
      cached: planned.filter(({ plan }) => plan?.cached).length,
      fallback: planned.filter(({ plan }) => plan?.source === "fallback")
        .length,
      deterministic: planned.filter(
        ({ plan }) => plan?.source === "deterministic",
      ).length,
    };
    const total = Math.max(1, planned.length);
    return { counts, total, planned: planned.length };
  }, [recent]);
  const rows = [
    ["model", "Model ranked", "var(--green)"],
    ["cached", "Cached plan", "var(--gray)"],
    ["fallback", "Fallback used", "var(--red)"],
    ["deterministic", "Deterministic", "var(--amber)"],
  ].map(([key, label, color]) => ({
    key,
    label,
    color,
    value: sources.counts[key as keyof typeof sources.counts],
  }));
  return (
    <section
      className="panel insight-panel"
      aria-labelledby="planner-mix-title"
    >
      <header className="panel-heading">
        <div>
          <h2 id="planner-mix-title">Planner mix</h2>
          <p>How each finished run was ordered.</p>
        </div>
        <span className="chart-window">{sources.planned} planned</span>
      </header>
      <div className="chart-body">
        <div className="planner-mix" aria-hidden="true">
          {rows
            .filter(({ value }) => value > 0)
            .map(({ key, color, value }) => (
              <i
                key={key}
                style={{
                  width: `${(value / sources.total) * 100}%`,
                  background: color,
                }}
                title={`${value}`}
              />
            ))}
        </div>
        <ul className="legend">
          {rows.map(({ key, label, color, value }) => (
            <li key={key}>
              <i style={{ background: color }} aria-hidden="true" />
              <span>{label}</span>
              <b>{value}</b>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

export function renderInsights(recent: readonly Run[], names: Names): void {
  mount(
    "insights",
    <MotionConfig reducedMotion={motionMode()}>
      <div className="insights">
        <Headline recent={recent} />
        <div className="insights-grid">
          <OutcomeRing recent={recent} />
          <LatencyDistribution recent={recent} />
          <StageTimings recent={recent} />
          <ConsumerResilience recent={recent} />
          <ScenarioOutcomes names={names} recent={recent} />
          <PlannerMix recent={recent} />
        </div>
      </div>
    </MotionConfig>,
  );
}
