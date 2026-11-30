import {
  animate,
  MotionConfig,
  motion,
  useMotionValue,
  useReducedMotion,
  useTransform,
} from "framer-motion";
import type { ReactNode } from "react";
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
            ? "No finished runs"
            : `${data.rate}% of finished runs`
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
        note={`of ${data.planned} planned`}
        value={data.modelled}
      />
    </div>
  );
}

/**
 * The stage progression is no longer part of Overview: the Runs tab owns the
 * run trace. The list stays rendered inside the hidden #pipeline because the
 * console spec reads the five completed stage states from this DOM.
 */
function Stages({ run }: { run?: Run }) {
  const steps = stages.map(([id, label, legacy]) => ({
    id,
    label,
    done: Boolean(
      run?.events.find((entry) =>
        entry.stage ? entry.stage === id : legacy.test(entry.message),
      ),
    ),
  }));
  const active =
    run?.status === "Running" ? steps.findIndex(({ done }) => !done) : -1;
  return (
    <ol className="stage-grid" aria-label="Replay progression">
      {steps.map(({ id, label, done }, index) => (
        <li
          key={id}
          data-state={
            done
              ? "Complete"
              : index === active
                ? "Running"
                : run && run.status !== "Running"
                  ? "Not reached"
                  : "Queued"
          }
          aria-current={index === active ? "step" : undefined}
        >
          {label}
        </li>
      ))}
    </ol>
  );
}

type WatchedRepo = {
  repo: string;
  profile: string;
  profilePresent: boolean;
  graphPresent: boolean;
  nodes: number;
  edges: number;
};

function Watched({ repos }: { repos: readonly WatchedRepo[] }) {
  return (
    <section className="panel watched-panel" aria-labelledby="watched-title">
      <header className="panel-heading">
        <div>
          <h2 id="watched-title">Watched repositories</h2>
          <p>Declared profile and indexed graph.</p>
        </div>
        <span className="chart-window">
          {repos.length ? `${repos.length} watched` : "none"}
        </span>
      </header>
      {repos.length ? (
        <ul className="watched-list">
          {repos.map(
            ({ repo, profile, profilePresent, graphPresent, nodes, edges }) => (
              <li key={repo}>
                <strong>{repo}</strong>
                <span className="watched-meta">
                  <span data-state={profilePresent ? "present" : "missing"}>
                    {profilePresent ? profile : `${profile} not declared`}
                  </span>
                  <span data-state={graphPresent ? "present" : "missing"}>
                    {graphPresent
                      ? `${nodes} nodes · ${edges} edges`
                      : "graph not indexed"}
                  </span>
                </span>
              </li>
            ),
          )}
        </ul>
      ) : (
        <p className="empty">No repository under watch.</p>
      )}
    </section>
  );
}

function VerdictRow({
  label,
  value,
  run,
  pick,
  locked,
}: {
  label: string;
  value: ReactNode;
  run: Run;
  pick: PickRun;
  locked: boolean;
}) {
  return (
    <li>
      <button
        className="verdict-row"
        disabled={locked}
        onClick={() => pick(run)}
        type="button"
      >
        <span className="verdict-row-label">{label}</span>
        <span className="verdict-row-arrow" aria-hidden="true">
          →
        </span>
        <span className="verdict-row-value">{value}</span>
      </button>
    </li>
  );
}

function Latest({
  run,
  names,
  pick,
  locked,
}: {
  run?: Run;
  names: Names;
  pick: PickRun;
  locked: boolean;
}) {
  if (!run)
    return (
      <section className="panel latest-panel" aria-labelledby="latest-title">
        <header className="panel-heading">
          <div>
            <h2 id="latest-title">Latest verdict</h2>
            <p>Newest replay.</p>
          </div>
        </header>
        <p className="empty">
          Run a scenario to see each stage and its timing.
        </p>
      </section>
    );
  const failing = run.probes.find(({ after }) => after && !after.passed);
  const compared = run.probes.some(({ after }) => after);
  return (
    <section className="panel latest-panel" aria-labelledby="latest-title">
      <header className="panel-heading">
        <div>
          <h2 id="latest-title">Latest verdict</h2>
          <p>{names[run.scenario] ?? run.scenario}</p>
        </div>
        <span className="chart-window">{stamp(run.events[0]?.at)}</span>
      </header>
      <ul className="verdict-rows">
        <VerdictRow
          label="Verdict"
          locked={locked}
          pick={pick}
          run={run}
          value={<span className={tone(run.status)}>{run.status}</span>}
        />
        <VerdictRow
          label="Failing check"
          locked={locked}
          pick={pick}
          run={run}
          value={failing?.name ?? (compared ? "None" : "Pending")}
        />
        <VerdictRow
          label="Fields"
          locked={locked}
          pick={pick}
          run={run}
          value={
            run.changes ? (
              <span className="verdict-fields">
                <span className="red">
                  − {run.changes.removed.join(", ") || "none"}
                </span>
                <span className="green">
                  + {run.changes.added.join(", ") || "none"}
                </span>
              </span>
            ) : (
              "Not compared"
            )
          }
        />
        <VerdictRow
          label="Receipt"
          locked={locked}
          pick={pick}
          run={run}
          value={run.issue?.id ?? "No issue filed"}
        />
      </ul>
    </section>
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
  repos: readonly WatchedRepo[],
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
      <Stages run={selected} />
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
  mount(
    "watched",
    <MotionConfig reducedMotion={motionMode()}>
      <Watched repos={repos} />
    </MotionConfig>,
  );
  mount(
    "latest",
    <MotionConfig reducedMotion={motionMode()}>
      <Latest locked={locked} names={names} pick={pick} run={recent[0]} />
    </MotionConfig>,
  );
}
