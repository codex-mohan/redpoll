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
  identityAccents,
  identityOf,
  median,
  metrics,
  offset,
  repositoryOf,
  stages,
  stamp,
  tone,
} from "./metrics.ts";
import { mount } from "./mount.ts";
import { motionMode } from "./prefs.ts";
import type { Names, PickRun, Run, StageId } from "./types.ts";

/** Overview: the live replay story for the selected run. */

function AnimatedNumber({ value }: { value: number }) {
  const reduce = useReducedMotion() || motionMode() === "always";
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
 * Evidence behind one stage, taken from the same projection the console walks.
 * Returns nothing until the stage is reached, so a later stage can never show
 * a result the recording has not produced yet.
 */
function StageEvidence({ stage, run }: { stage: StageId; run: Run }) {
  if (stage === "compare") {
    if (!run.changes) return null;
    return (
      <span className="stage-fields">
        <span className="field-field field-removed">
          − {run.changes.removed.join(", ") || "none"}
        </span>
        <span className="field-field field-added">
          + {run.changes.added.join(", ") || "none"}
        </span>
      </span>
    );
  }
  if (stage === "plan") {
    if (!run.plan) return null;
    return (
      <span className="stage-checks">
        {run.plan.order.map((id) => {
          const name = run.probes.find((probe) => probe.id === id)?.name ?? id;
          return (
            <span className="stage-check" key={id}>
              {name}
            </span>
          );
        })}
        <span className="stage-note">planner {run.plan.source}</span>
      </span>
    );
  }
  if (stage === "before" || stage === "after") {
    const results = run.probes.filter((probe) => probe[stage]);
    if (!results.length) return null;
    return (
      <span className="stage-checks">
        {results.map((probe) => {
          const result = probe[stage];
          return (
            <span
              className="stage-check"
              key={probe.id}
              data-pass={result?.passed ? "yes" : "no"}
            >
              <b>{result?.passed ? "PASS" : "FAIL"}</b> {probe.name}
              <em>{String(result?.actual ?? "missing")}</em>
            </span>
          );
        })}
      </span>
    );
  }
  return (
    <span className="stage-checks">
      <span
        className="stage-check stage-verdict"
        data-pass={run.status === "Break verified" ? "no" : "yes"}
      >
        <b>{run.status}</b>
      </span>
      {run.fix && (
        <span
          className="stage-check"
          data-pass={run.fix.status === "Fix verified" ? "yes" : "no"}
        >
          <b>{run.fix.status}</b> corrected consumer
        </span>
      )}
      <span className="stage-note">
        {run.issue ? `receipt ${run.issue.id}` : "no issue receipt"}
      </span>
    </span>
  );
}

/**
 * The recorded five-stage sequence. A replay takes tens of milliseconds, so the
 * caller walks the recorded events and this panel renders exactly the stages
 * reached so far, each with the offset it was actually recorded at and the
 * evidence that stage produced. No stage is marked "Now" once the recording
 * ends, and nothing is interpolated.
 */
function Stages({ run }: { run?: Run }) {
  const steps = stages.map(([id, label, legacy]) => {
    const found = run?.events.findIndex((entry) =>
      entry.stage ? entry.stage === id : legacy.test(entry.message),
    );
    return { id, label, index: found === undefined ? -1 : found };
  });
  const completed = steps.filter(({ index }) => index >= 0).length;
  const walking = run?.status === "Running";
  const message =
    run?.events.at(-1)?.message ??
    "Run a replay to watch the comparison, plan, both provider sides and the verdict.";
  return (
    <div className="pipeline-body">
      <header className="panel-heading">
        <div>
          <h2>Replay progression</h2>
          <p>
            Compare → Plan → Previous → Current → Verdict, replayed from the
            recorded run events.
          </p>
        </div>
        <span className="chart-window">
          {run ? (walking ? "replaying" : run.status) : "idle"}
        </span>
      </header>
      <ol className="stage-grid" aria-label="Replay progression">
        {steps.map(({ id, label, index }, position) => {
          const state =
            index >= 0
              ? "Complete"
              : walking && position === completed
                ? "Running"
                : walking
                  ? "Queued"
                  : run
                    ? "Not reached"
                    : "Queued";
          const recorded = run && index >= 0 ? offset(run, index) : undefined;
          return (
            <li
              key={id}
              data-stage={id}
              data-state={state}
              data-visible={index >= 0}
              aria-current={state === "Running" ? "step" : undefined}
            >
              <span className="stage-head">
                <span className="stage-marker" aria-hidden="true">
                  {String(position + 1).padStart(2, "0")}
                </span>
                <span className="stage-name">{label}</span>
                <span className="stage-offset">
                  {recorded === undefined ? "" : `+${Math.round(recorded)} ms`}
                </span>
              </span>
              <span className="stage-state">
                {state === "Complete"
                  ? "Done"
                  : state === "Running"
                    ? "Now"
                    : state === "Not reached"
                      ? "Skipped"
                      : "Queued"}
              </span>
              {run && index >= 0 ? (
                <StageEvidence run={run} stage={id} />
              ) : null}
            </li>
          );
        })}
      </ol>
      <p className="stage-live" aria-live="polite">
        {message}
      </p>
    </div>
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

function Watched({
  repos,
  recent,
  accents,
}: {
  repos: readonly WatchedRepo[];
  recent: readonly Run[];
  accents: Map<string, string>;
}) {
  return (
    <section className="panel watched-panel" aria-labelledby="watched-title">
      <header className="panel-heading">
        <div>
          <h2 id="watched-title">Watched repositories</h2>
          <p>Declared profile, indexed graph and the replays it produced.</p>
        </div>
        <span className="chart-window">
          {repos.length ? `${repos.length} watched` : "none"}
        </span>
      </header>
      {repos.length ? (
        <ul className="watched-list">
          {repos.map(
            ({ repo, profile, profilePresent, graphPresent, nodes, edges }) => {
              const runs = recent.filter((run) => repositoryOf(run) === repo);
              const last = runs[0];
              return (
                <li key={repo}>
                  <span
                    className="watched-swatch"
                    style={
                      {
                        "--point": accents.get(repo) ?? "var(--gray)",
                      } as React.CSSProperties
                    }
                    aria-hidden="true"
                  />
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
                    <span data-state={last ? "present" : "missing"}>
                      {last
                        ? `${runs.length} ${runs.length === 1 ? "replay" : "replays"} · last ${last.status}`
                        : "no replays yet"}
                    </span>
                  </span>
                </li>
              );
            },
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
  accents,
}: {
  recent: readonly Run[];
  selected?: Run;
  names: Names;
  pick: PickRun;
  locked: boolean;
  accents: Map<string, string>;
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
  const series = data.map(({ run, ms }) => {
    const identity = identityOf(run);
    return {
      id: run.id,
      run,
      value: ms,
      label: names[run.scenario] ?? run.scenario,
      caption: `${run.status} · ${duration(ms)} · ${stamp(run.events.at(-1)?.at)}`,
      stamp: stamp(run.events[0]?.at),
      identity,
      accent: accents.get(identity) ?? "var(--gray)",
    };
  });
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
  // One palette for the whole view, so a repository keeps the same accent in
  // the duration chart and in the watched list.
  const accents = identityAccents([...recent, ...(selected ? [selected] : [])]);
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
        accents={accents}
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
      <Watched accents={accents} recent={recent} repos={repos} />
    </MotionConfig>,
  );
  mount(
    "latest",
    <MotionConfig reducedMotion={motionMode()}>
      <Latest
        locked={locked}
        names={names}
        pick={pick}
        run={selected?.id === recent[0]?.id ? selected : recent[0]}
      />
    </MotionConfig>,
  );
}
