import {
  animate,
  MotionConfig,
  motion,
  useMotionValue,
  useReducedMotion,
  useTransform,
} from "framer-motion";
import { useEffect, useMemo } from "react";
import { AreaChart, Sparkline } from "./charts.tsx";
import {
  accent,
  duration,
  elapsed,
  median,
  metrics,
  stages,
  stamp,
  tone,
} from "./metrics.ts";
import { mount } from "./mount.ts";
import { motionMode } from "./prefs.ts";
import type { Names, PickRun, Run } from "./types.ts";

/** Overview: the live replay story for the selected run. */

function AnimatedNumber({ value }: { value: number }) {
  const reduce = useReducedMotion();
  const raw = useMotionValue(value);
  const text = useTransform(raw, (current: number) =>
    Math.round(current).toLocaleString(),
  );
  useEffect(() => {
    if (reduce) {
      raw.set(value);
      return;
    }
    const controls = animate(raw, value, { duration: 0.55, ease: "easeOut" });
    return () => controls.stop();
  }, [raw, reduce, value]);
  return <motion.span>{text}</motion.span>;
}

type StatProps = {
  index: number;
  label: string;
  value: number;
  unit?: string;
  note: string;
  series?: number[];
  color: string;
};

function Stat({ index, label, value, unit, note, series, color }: StatProps) {
  const reduce = useReducedMotion();
  return (
    <motion.article
      className="stat"
      initial={reduce ? false : { opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: index * 0.06, duration: 0.4, ease: "easeOut" }}
    >
      <p className="stat-label">{label}</p>
      <p className="stat-value">
        <AnimatedNumber value={value} />
        {unit ? <span className="stat-unit">{unit}</span> : null}
      </p>
      <p className="stat-note">{note}</p>
      {series ? <Sparkline values={series} accent={color} /> : null}
    </motion.article>
  );
}

function Stats({ recent }: { recent: readonly Run[] }) {
  const data = useMemo(() => metrics(recent), [recent]);
  const series = [...data.durations].reverse();
  return (
    <div className="stat-grid">
      <Stat
        color="var(--amber)"
        index={0}
        label="Replays"
        note={`${recent.length - data.done.length} running · ${data.done.length} finished`}
        series={series.length > 1 ? series : undefined}
        value={recent.length}
      />
      <Stat
        color="var(--red)"
        index={1}
        label="Verified breaks"
        note={
          data.rate === undefined
            ? "No finished replays yet"
            : `${data.rate}% of finished replays`
        }
        value={data.breaks}
      />
      <Stat
        color="var(--green)"
        index={2}
        label="Median replay"
        note={`p95 ${duration(data.p95)}`}
        series={series.length > 1 ? series.slice(-10) : undefined}
        unit="ms"
        value={data.median ?? 0}
      />
      <Stat
        color="var(--gray)"
        index={3}
        label="Model-planned"
        note={`${data.tokens.toLocaleString()} tokens · ${data.cached} cached`}
        unit={`/ ${data.planned}`}
        value={data.modelled}
      />
    </div>
  );
}

function Stages({ run, names }: { run?: Run; names: Names }) {
  const reduce = useReducedMotion();
  let previous = Date.parse(run?.events[0]?.at ?? "");
  const steps = stages.map(([id, label, legacy]) => {
    const event = run?.events.find((entry) =>
      entry.stage ? entry.stage === id : legacy.test(entry.message),
    );
    const at = Date.parse(event?.at ?? "");
    const ms = at - previous;
    previous = at;
    return { id, label, done: Boolean(event), ms };
  });
  const active =
    run?.status === "Running" ? steps.findIndex(({ done }) => !done) : -1;
  const max = Math.max(
    1,
    ...steps.map(({ ms }) => (Number.isFinite(ms) ? ms : 0)),
  );

  return (
    <div className="panel pipeline-panel">
      <header className="pipeline-heading">
        <div>
          <h2>Replay stages</h2>
          <p>
            {run
              ? (names[run.scenario] ?? run.scenario)
              : "Run a scenario to see each stage and its timing."}
          </p>
        </div>
        {run && (
          <span className={`verdict ${tone(run.status)}`}>
            {run.publishing ? "Delivering issue" : run.status}
          </span>
        )}
      </header>
      <ol className="stage-grid" aria-label="Replay progression">
        {steps.map(({ id, label, done, ms }, index) => {
          const running = index === active;
          const timed = Number.isFinite(ms) && ms >= 0;
          const state = done
            ? "Complete"
            : running
              ? "Running"
              : run?.status === "Running" || !run
                ? "Queued"
                : "Not reached";
          return (
            <li
              key={id}
              data-state={state}
              aria-current={running ? "step" : undefined}
            >
              <div className="stage-label">
                <span aria-hidden="true">
                  {String(index + 1).padStart(2, "0")}
                </span>
                <strong>{label}</strong>
              </div>
              <div className="stage-track" aria-hidden="true">
                {(done || running) && (
                  <motion.span
                    key={`${run?.id}-${id}`}
                    initial={reduce ? false : { scaleX: 0 }}
                    animate={{ scaleX: running ? 1 : timed ? ms / max : 0 }}
                    transition={{ duration: 0.32, ease: "easeOut" }}
                  />
                )}
                {running && <i className="stage-pulse" />}
              </div>
              <div className="stage-meta">
                <span>{state}</span>
                {timed && <span>{duration(ms)}</span>}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function Latency({
  recent,
  selected,
  names,
  pick,
  locked,
}: {
  recent: readonly Run[];
  selected?: Run;
  names: Names;
  pick: PickRun;
  locked: boolean;
}) {
  const data = useMemo(
    () =>
      [...recent]
        .reverse()
        .flatMap((run) => {
          const ms = elapsed(run);
          return ms === undefined ? [] : [{ run, ms }];
        })
        .slice(-16),
    [recent],
  );
  const marker = median(data.map(({ ms }) => ms));
  const series = data.map(({ run, ms }) => ({
    id: run.id,
    run,
    value: ms,
    label: names[run.scenario] ?? run.scenario,
    caption: `${run.status} · ${duration(ms)} · ${stamp(run.events.at(-1)?.at)}`,
    stamp: stamp(run.events[0]?.at),
  }));
  return (
    <section className="panel chart-panel" aria-labelledby="duration-title">
      <header className="panel-heading">
        <div>
          <h2 id="duration-title">Replay duration</h2>
          <p>Select a point to open its evidence.</p>
        </div>
        <span className="chart-window">
          Last {series.length || 16} finished
        </span>
      </header>
      <div className="chart-body">
        {series.length ? (
          <AreaChart
            accent={selected ? accent(selected.status) : "var(--amber)"}
            ariaLabel="Replay duration by finish order"
            format={(value) => duration(value)}
            locked={locked}
            marker={marker}
            onSelect={pick}
            selectedId={selected?.id}
            series={series}
          />
        ) : (
          <div className="chart-empty">
            Duration appears after the first replay finishes.
          </div>
        )}
      </div>
    </section>
  );
}

export function renderOverview(
  recent: readonly Run[],
  selected: Run | undefined,
  names: Names,
  pick: PickRun,
  locked: boolean,
): void {
  mount(
    "stats",
    <MotionConfig reducedMotion={motionMode()}>
      <Stats recent={recent} />
    </MotionConfig>,
  );
  mount(
    "pipeline",
    <MotionConfig reducedMotion={motionMode()}>
      <Stages names={names} run={selected} />
    </MotionConfig>,
  );
  mount(
    "observatory",
    <MotionConfig reducedMotion={motionMode()}>
      <Latency
        locked={locked}
        names={names}
        pick={pick}
        recent={recent}
        selected={selected}
      />
    </MotionConfig>,
  );
}
