import { useEffect, useState } from "react";
import type { WriteRecord } from "../../packages/github/supervisor.ts";
import { runScope, tone } from "./metrics.ts";
import type { Names, Run } from "./types.ts";

type AgentRun = Pick<
  Run,
  "id" | "repo" | "origin" | "status" | "scenario" | "publishing" | "provider"
> & {
  latest?: Run["events"][number];
  planner?: { source: string; model?: string };
};
type Activity = {
  runs: AgentRun[];
  reviews: { repo: string; pull: number; stage: string }[];
  queuedWebhooks: number;
  writes: Pick<
    WriteRecord,
    "fingerprint" | "kind" | "repo" | "target" | "state" | "attempts" | "nextAt"
  >[];
};

const writeNames = {
  comment: "PR comment",
  check: "Check run",
  issue: "Issue",
};
const writeStates = {
  queued: "Queued",
  running: "Sending",
  retry: "Waiting to retry",
  done: "Delivered",
  terminal: "Failed",
};
const clock = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit",
});

function RunActivity({
  run,
  names,
  open,
}: {
  run: AgentRun;
  names: Names;
  open: (id: string) => void;
}) {
  return (
    <li className="agent-entry">
      <div className="agent-entry-title">
        <button
          type="button"
          className="agent-run-link"
          onClick={() => open(run.id)}
        >
          {run.origin === "review"
            ? "Pull request review"
            : (names[run.scenario] ?? run.scenario)}
          <span className="sr-only">, open run</span>
        </button>
        <span
          className={`verdict ${tone(run.publishing ? "Running" : run.status)}`}
        >
          {run.publishing ? "Delivering issue" : run.status}
        </span>
      </div>
      <p className="agent-entry-meta">
        <span>{runScope(run)}</span>
        {run.planner && (
          <span>
            {run.planner.model ??
              (run.planner.source === "fallback"
                ? "Planner fallback"
                : "Deterministic planner")}
          </span>
        )}
      </p>
      {run.latest && <p className="agent-event">{run.latest.message}</p>}
    </li>
  );
}

export function AgentsActivity({
  names,
  openRun,
  showDeliveries,
}: {
  names: Names;
  openRun: (id: string) => void;
  showDeliveries: boolean;
}) {
  const [activity, setActivity] = useState<Activity>();
  const [stale, setStale] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;
    async function refresh() {
      if (!document.hidden) {
        try {
          const response = await fetch("/api/agents", {
            signal: AbortSignal.any([
              controller.signal,
              AbortSignal.timeout(5000),
            ]),
          });
          if (!response.ok) throw new Error("Activity unavailable");
          const snapshot = (await response.json()) as Activity;
          if (controller.signal.aborted) return;
          setActivity(snapshot);
          setStale(false);
        } catch {
          if (!controller.signal.aborted) setStale(true);
        }
      }
      if (!controller.signal.aborted)
        timer = window.setTimeout(() => void refresh(), 1500);
    }
    void refresh();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, []);

  if (!activity)
    return (
      <p className="agent-empty" role="status">
        {stale
          ? "Agent activity is unavailable. Reconnecting…"
          : "Loading agent activity…"}
      </p>
    );

  const active = activity.runs.filter(
    (run) => run.status === "Running" || run.publishing,
  );
  const recent = activity.runs.filter(
    (run) => run.status !== "Running" && !run.publishing,
  );
  return (
    <>
      {stale && (
        <p className="agent-empty" role="status">
          Activity updates interrupted. Reconnecting…
        </p>
      )}
      <div className="agent-grid">
        <div className="agent-stack">
          <section className="panel" aria-labelledby="agent-active-title">
            <header className="panel-heading">
              <h2 id="agent-active-title">In progress</h2>
              <span className="muted">
                {active.length + activity.reviews.length} active
              </span>
            </header>
            {active.length + activity.reviews.length ? (
              <ul className="agent-list">
                {activity.reviews.map((review) => (
                  <li
                    className="agent-entry"
                    key={`${review.repo}#${review.pull}`}
                  >
                    <div className="agent-entry-title">
                      <strong>
                        {review.repo} #{review.pull}
                      </strong>
                      <span className="verdict tone-live">Reviewing</span>
                    </div>
                    <p className="agent-event">{review.stage}</p>
                  </li>
                ))}
                {active.map((run) => (
                  <RunActivity
                    key={run.id}
                    run={run}
                    names={names}
                    open={openRun}
                  />
                ))}
              </ul>
            ) : (
              <p className="agent-empty">No replays or reviews in progress.</p>
            )}
          </section>
          <section className="panel" aria-labelledby="agent-recent-title">
            <header className="panel-heading">
              <h2 id="agent-recent-title">Recent runs</h2>
            </header>
            {recent.length ? (
              <ul className="agent-list">
                {recent.map((run) => (
                  <RunActivity
                    key={run.id}
                    run={run}
                    names={names}
                    open={openRun}
                  />
                ))}
              </ul>
            ) : (
              <p className="agent-empty">No completed runs yet.</p>
            )}
          </section>
        </div>
        {showDeliveries && (
          <section className="panel" aria-labelledby="agent-delivery-title">
            <header className="panel-heading">
              <h2 id="agent-delivery-title">GitHub delivery</h2>
            </header>
            <p className="agent-queue">
              {activity.queuedWebhooks} queued webhook
              {activity.queuedWebhooks === 1 ? "" : "s"}
            </p>
            {activity.writes.length ? (
              <ul className="agent-list">
                {activity.writes.map((write) => (
                  <li className="agent-entry" key={write.fingerprint}>
                    <div className="agent-entry-title">
                      <strong>{writeNames[write.kind]}</strong>
                      <span
                        className="agent-write-state"
                        data-state={write.state}
                      >
                        {writeStates[write.state]}
                      </span>
                    </div>
                    <p className="agent-entry-meta">
                      <span>{write.repo}</span>
                      <span>{write.target}</span>
                    </p>
                    {write.nextAt && (
                      <p className="agent-event">
                        Retry at {clock.format(new Date(write.nextAt))}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="agent-empty">No GitHub writes recorded.</p>
            )}
          </section>
        )}
      </div>
    </>
  );
}
