import { MotionConfig } from "framer-motion";
import { AgentsActivity } from "./agents.tsx";
import { renderOverview } from "./analytics.tsx";
import { ChatPanel } from "./chat.tsx";
import { enhanceSelects, refreshSelects } from "./dropdown.ts";
import { renderInsights } from "./insights.tsx";
import {
  duration,
  elapsed,
  repositoryOf,
  revealed,
  runScope,
  tone,
} from "./metrics.ts";
import { mount, unmount } from "./mount.ts";
import {
  loadPreferences,
  motionMode,
  paceStep,
  savePreferences,
} from "./prefs.ts";
import type { Names, Run } from "./types.ts";

type TabName = "overview" | "runs" | "agents" | "ask" | "insights" | "settings";

type RuntimeConfig = {
  mode: "mastra" | "compatible" | "offline";
  models: string[];
  providers: Array<{ id: string; provider: string; kind: string }>;
  schedule: { cron: string; scenario: string } | null;
  tools: boolean;
  github: { repo?: string; mode?: string; configured: boolean };
  review?: { configured: boolean; mapping: boolean; scenario?: string };
  watch?: {
    repos: Array<{
      repo: string;
      consumers: string[];
      profile: string;
      profilePresent: boolean;
      checkout: string | null;
      checkoutPresent: boolean;
      indexedAt: string | null;
      nodes: number;
      edges: number;
      graphPath: string;
      graphPresent: boolean;
    }>;
    graphify: boolean;
    defaultGraphPath: string;
  };
  retention: number;
  chat: boolean;
  chatModel: string | null;
  dataDir: string | null;
  hosted: boolean;
  devReload?: boolean;
  workflow?: { paused: boolean };
};

type ProbeSummary = {
  configured: boolean;
  mode: string;
  source: "model" | "fallback" | "deterministic";
  model?: string;
  durationMs: number;
  usage?: { input: number; output: number };
  reason?: string;
  accepted?: string;
};

const byId = <T extends HTMLElement = HTMLElement>(id: string): T => {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing element #${id}`);
  return element as T;
};
const tabNames: readonly TabName[] = [
  "overview",
  "runs",
  "agents",
  "ask",
  "insights",
  "settings",
];
let scenarios: Names = {};
let history: Run[] = [];
let scopedHistory:
  | { repo: string; runs?: Run[]; loading: boolean; failed?: boolean }
  | undefined;
let selected: Run | undefined;
/**
 * How much of the selected run's recorded sequence has been shown. The runtime
 * writes a whole replay in tens of milliseconds, so the browser receives every
 * frame at once; this cursor walks them at a readable pace and every panel
 * renders the projection instead of the finished object.
 */
let cursor: { id: string; count: number } = { id: "", count: 0 };
let cursorTimer: number | undefined;
let stream: EventSource | undefined;
let busy = false;
let config: RuntimeConfig | undefined;
let ready = false;
let connection = "connecting";
let activeTab: TabName = "overview";
let workflowError: string | undefined;

async function request<T>(
  path: string,
  data?: unknown,
  timeout = 8000,
): Promise<T> {
  const response = await fetch(
    path,
    data === undefined
      ? { signal: AbortSignal.timeout(timeout) }
      : {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(data),
          signal: AbortSignal.timeout(timeout),
        },
  );
  const body: unknown = await response.json().catch(() => {
    throw new Error("Redpoll did not return a valid runtime response.");
  });
  if (!response.ok) {
    let message = "Runtime request failed.";
    if (
      body &&
      typeof body === "object" &&
      "error" in body &&
      typeof body.error === "string"
    )
      message = body.error;
    throw new Error(message);
  }
  return body as T;
}

function link(id: string, href: string | false | undefined): void {
  const item = byId<HTMLAnchorElement>(id);
  item.hidden = !href;
  if (href) item.href = href;
}

function text(id: string, value: string): void {
  byId(id).textContent = value;
}

function list(
  id: string,
  entries: ReadonlyArray<readonly [string, string]>,
): void {
  const target = byId<HTMLOListElement>(id);
  target.hidden = !entries.length;
  target.replaceChildren(
    ...entries.map(([label, detail]) => {
      const item = document.createElement("li");
      const name = document.createElement("span");
      name.textContent = label;
      item.append(name);
      if (detail) {
        const state = document.createElement("small");
        state.textContent = detail;
        item.append(state);
      }
      return item;
    }),
  );
}

function setConnection(state: string, label: string): void {
  connection = state;
  byId("environment").dataset.state = state;
  text("connection", label);
}

function locked(): boolean {
  return (
    busy || selected?.status === "Running" || Boolean(selected?.publishing)
  );
}

function modeLabel(): string {
  const mode = config?.mode;
  if (mode === "mastra") return "Mastra";
  if (mode === "compatible") return "Compatible API";
  if (mode === "offline") return "Deterministic";
  return connection === "offline" ? "Unavailable" : "Connecting";
}

/* ------------------------------------------------------------------ tabs */

function selectTab(name: string, focus = false): void {
  const target = tabNames.includes(name as TabName)
    ? (name as TabName)
    : "overview";
  if (activeTab === "agents" && target !== "agents") unmount("agents-activity");
  activeTab = target;
  document.body.dataset.tab = target;
  for (const tab of document.querySelectorAll<HTMLElement>('[role="tab"]')) {
    const on = tab.dataset.tab === target;
    tab.setAttribute("aria-selected", String(on));
    tab.tabIndex = on ? 0 : -1;
    const panel = document.getElementById(`panel-${tab.dataset.tab}`);
    if (panel) panel.hidden = !on;
  }
  if (window.location.hash !== `#${target}`)
    window.history.replaceState(null, "", `#${target}`);
  window.scrollTo(0, 0);
  paint();
  if (focus)
    document.getElementById(`panel-${target}`)?.focus({ preventScroll: true });
}

document
  .getElementById("tab-overview")
  ?.closest(".tabs")
  ?.addEventListener("keydown", (event) => {
    if (!(event instanceof KeyboardEvent)) return;
    const index = tabNames.indexOf(activeTab);
    const offsets: Record<string, number> = {
      ArrowRight: index + 1,
      ArrowLeft: index - 1,
      Home: 0,
      End: tabNames.length - 1,
    };
    if (!(event.key in offsets)) return;
    event.preventDefault();
    selectTab(
      tabNames[(offsets[event.key] + tabNames.length) % tabNames.length],
      true,
    );
  });

for (const tab of document.querySelectorAll<HTMLElement>('[role="tab"]'))
  tab.addEventListener("click", () => selectTab(tab.dataset.tab ?? "overview"));

document.addEventListener("click", (event) => {
  const target = event.target;
  const anchor =
    target instanceof Element
      ? target.closest<HTMLAnchorElement>('a[href^="#"]')
      : null;
  if (!anchor) return;
  const name = anchor.getAttribute("href")?.slice(1) ?? "";
  if (!tabNames.includes(name as TabName)) return;
  event.preventDefault();
  selectTab(name);
});

window.addEventListener("hashchange", () =>
  selectTab(window.location.hash.slice(1)),
);

/* -------------------------------------------------------------- controls */

function paintControls(): void {
  byId<HTMLSelectElement>("scenario").disabled = !ready || locked();
  byId<HTMLButtonElement>("run").disabled =
    !ready ||
    locked() ||
    config?.workflow?.paused === true ||
    !byId<HTMLSelectElement>("scenario").value;
  byId<HTMLButtonElement>("stop").disabled =
    busy || selected?.status !== "Running";
  const configured = Boolean((config?.models ?? []).length);
  const probe = byId<HTMLButtonElement>("probe-route");
  probe.disabled = busy || !ready || !configured;
  probe.title = configured
    ? "Run the configured provider route against a fixed change set"
    : "Set REDPOLL_MODELS to configure a provider route";
  byId<HTMLButtonElement>("workflow-toggle").disabled = busy || !ready;
  byId<HTMLButtonElement>("workflow-stop").disabled = busy || !ready;
}

function paintPlanner(): void {
  const mode = config?.mode;
  const plan = selected?.plan;
  text("engine", modeLabel());
  byId("engine").dataset.mode = mode ?? "";
  text(
    "planner-mode",
    mode === "mastra" || mode === "compatible"
      ? "Ordered priority · failover on error"
      : mode === "offline"
        ? config?.hosted
          ? "Hosted fixture · local ranking"
          : "No model credentials · local ranking"
        : "",
  );
  text(
    "planner-result",
    plan
      ? {
          deterministic: "Deterministic ordering",
          model: plan.cached ? "Cached model plan" : "Model ranked the checks",
          fallback: "Model unavailable · local ordering",
        }[plan.source]
      : selected?.status === "Running"
        ? "Waiting for the schema comparison…"
        : "Planner evidence appears when a run reaches comparison.",
  );
  text(
    "planner-detail",
    plan
      ? [
          plan.model ?? "local ranking",
          `${plan.durationMs} ms`,
          plan.usage
            ? `${plan.usage.input} input / ${plan.usage.output} output tokens`
            : undefined,
          plan.toolCalls?.length
            ? `Tools ${plan.toolCalls.map(({ name }) => name).join(", ")}`
            : undefined,
          plan.attemptedModels && plan.attemptedModels.length > 1
            ? `Tried ${plan.attemptedModels.join(" → ")}`
            : undefined,
          plan.reason,
        ]
          .filter((entry): entry is string => Boolean(entry))
          .join(" · ")
      : "",
  );
  list(
    "probe-order",
    (plan?.order ?? []).map((id) => [
      selected?.probes.find((probe) => probe.id === id)?.name ?? id,
      "",
    ]),
  );
  const schedule = config?.schedule;
  byId("schedule").hidden = !schedule;
  if (schedule)
    text(
      "schedule",
      `Scheduled · ${schedule.cron} · ${scenarios[schedule.scenario] ?? schedule.scenario} · Mastra workflow`,
    );
  paintRoute();
}

function paintRoute(): void {
  const entries = config?.providers ?? [];
  const target = byId<HTMLOListElement>("model-route");
  const plan = selected?.plan;
  target.hidden = !entries.length;
  target.replaceChildren(
    ...entries.map((entry, index) => {
      const item = document.createElement("li");
      const state =
        plan?.model === entry.id
          ? plan.cached
            ? "cached"
            : "selected"
          : plan?.attemptedModels?.includes(entry.id)
            ? "attempted"
            : index === 0
              ? "primary"
              : "fallback";
      item.dataset.state = state;
      const dot = document.createElement("i");
      dot.setAttribute("aria-hidden", "true");
      const name = document.createElement("code");
      name.textContent = entry.id;
      const label = document.createElement("small");
      label.textContent = {
        primary: "Primary",
        fallback: `Fallback ${index}`,
        selected: "Selected",
        cached: "Cached",
        attempted: "Attempted",
      }[state];
      item.append(dot, name, label);
      return item;
    }),
  );
}

/* ------------------------------------------------- recorded sequence */

/** The selected run as far as the recorded sequence has been shown. */
function view(): Run | undefined {
  if (!selected) return;
  const count =
    cursor.id === selected.id
      ? Math.min(cursor.count, selected.events.length)
      : selected.events.length;
  return revealed(selected, count);
}

/**
 * The recent list with the selected run at the point its walk has reached.
 * Aggregates read this list, so a verdict or duration the walk has not shown
 * yet cannot appear in a statistic, chart or summary ahead of its stage.
 */
function projectedHistory(): Run[] {
  const shown = view();
  if (!shown) return history;
  return history.map((entry) => (entry.id === shown.id ? shown : entry));
}

/**
 * Reveal one recorded event per step. A run that is still executing produces
 * events slower than the step, so the cursor stays live; a run that finished
 * in one burst is walked at the pace set in Settings. The engine is never
 * delayed — this changes only how fast the recording is shown.
 */
function advance(): void {
  if (cursorTimer !== undefined || !selected) return;
  if (cursor.count >= selected.events.length) return;
  const pace = paceStep();
  if (
    pace === 0 ||
    motionMode() === "always" ||
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  ) {
    cursor = { id: selected.id, count: selected.events.length };
    return;
  }
  const id = selected.id;
  cursorTimer = window.setTimeout(() => {
    cursorTimer = undefined;
    if (cursor.id !== id || !selected) return;
    cursor = { id, count: Math.min(cursor.count + 1, selected.events.length) };
    paint();
    advance();
  }, pace);
}

/* -------------------------------------------------------------- evidence */

function paintEvidence(): void {
  const run = view();
  const walking = Boolean(
    run && selected && run.events.length < selected.events.length,
  );
  const select = byId<HTMLSelectElement>("probe");
  const options = run?.probes.map(({ id, name }) => [id, name] as const) ?? [];
  if (
    options.length &&
    select.options.length === options.length &&
    options.every(([id], index) => select.options[index]?.value === id)
  ) {
    // The same operation keeps its options; no rebuild while the user selects.
  } else if (options.length) {
    const prior = select.value;
    select.replaceChildren(
      ...options.map(([id, name]) => new Option(name, id)),
    );
    if (options.some(([id]) => id === prior)) select.value = prior;
  }
  const probe = run?.probes.find(({ id }) => id === select.value);
  const title = walking
    ? selected?.status === "Running"
      ? "Running"
      : "Replaying"
    : (run?.status ?? "Ready");
  byId("empty-report").hidden = Boolean(run);
  byId("finding").hidden = !run;
  byId("trace").hidden = !run;
  text("verdict", title);
  byId("verdict").className = `verdict ${run ? tone(title) : ""}`;
  text("evidence-verdict", title);
  byId("evidence-verdict").className = `verdict ${run ? tone(title) : ""}`;
  const ms = run && elapsed(run);
  text(
    "revision",
    run
      ? `GET ${run.operation} · ${runScope(run)} · ${run.revision.slice(0, 12)}${ms === undefined ? "" : ` · ${ms} ms`}`
      : "GET /shipments/{id}",
  );
  text(
    "source",
    probe?.source ?? "Consumer source appears after the replay starts.",
  );
  byId("source-link").hidden = !probe;
  if (probe)
    byId<HTMLAnchorElement>("source-link").href =
      run?.operationKey === "ledger"
        ? "/source/ledger-probes.ts"
        : "/source/shipment-probes.ts";
  const fix = run?.fix;
  byId("fix").hidden = !fix;
  if (fix) {
    text("fix-verdict", fix.status);
    byId("fix-verdict").className =
      fix.status === "Fix verified" ? "green" : "tone-inconclusive";
    text("fix-reason", fix.reason);
    const verdict = (label: string, side: typeof fix.previous) =>
      side ? `${label} ${side.passed ? "PASS" : "FAIL"}` : `${label} —`;
    text(
      "fix-paths",
      [
        verdict("Previous", fix.previous),
        verdict("Broken current", fix.brokenCurrent),
        verdict("Fixed current", fix.fixedCurrent),
        fix.payloads?.current ? `payload ${fix.payloads.current.ref}` : "",
        `corrected revision ${fix.consumer.revision.slice(0, 12)}`,
      ]
        .filter(Boolean)
        .join(" · "),
    );
    byId<HTMLAnchorElement>("fix-source").href = fix.consumer.link;
    text("fix-source", `Read corrected consumer · ${fix.consumer.expression}`);
  }
  text(
    "issue",
    run?.issue
      ? `${run.issue.reused ? "Existing local issue" : "Local issue created"} · ${run.issue.title}`
      : "No local issue receipt.",
  );
  link("receipt", run?.issue ? `/issues/${run.issue.id}` : undefined);
  link(
    "github-receipt",
    run?.delivery?.state === "delivered" && run.delivery.url
      ? run.delivery.url
      : undefined,
  );
  link("export", run ? `/api/runs/${run.id}/export` : undefined);
  byId("copy").hidden = !run?.issue;
  byId("delta").hidden = !run?.changes;
  byId("delta").replaceChildren(
    ...(run?.changes
      ? (
          [
            ["Removed", run.changes.removed, "red"],
            ["Added", run.changes.added, "green"],
          ] as const
        ).map(([label, fields, color]) => {
          const group = document.createElement("span");
          const value = document.createElement("strong");
          value.className = color;
          value.textContent = fields.join(", ") || "none";
          group.append(`${label} `, value);
          return group;
        })
      : []),
  );
  const hasDetail = ["Inconclusive", "Stopped"].includes(title);
  byId("verdict-detail").hidden = !hasDetail;
  text("verdict-detail", hasDetail ? (run?.events.at(-1)?.message ?? "") : "");
  byId("outcomes").replaceChildren(
    ...(run?.probes ?? []).map((entry) => {
      const row = document.createElement("tr");
      const name = document.createElement("th");
      name.scope = "row";
      name.textContent = entry.name;
      row.append(name);
      for (const result of [entry.before, entry.after]) {
        const cell = document.createElement("td");
        cell.textContent = result
          ? result.passed
            ? "Pass"
            : "Fail"
          : "Pending";
        cell.className = result ? (result.passed ? "green" : "red") : "muted";
        row.append(cell);
      }
      return row;
    }),
  );
  for (const side of ["before", "after"] as const) {
    const result = probe?.[side];
    const label = byId(`${side}-label`);
    label.textContent = result ? (result.passed ? "PASS" : "FAIL") : "Pending";
    label.className = result ? (result.passed ? "green" : "red") : "muted";
    text(
      side,
      result
        ? [
            result.payload === undefined
              ? "No payload captured for this check."
              : JSON.stringify(result.payload, null, 2),
            "",
            `Expected: ${String(probe?.expected ?? "not declared")}`,
            `Received: ${String(result.actual ?? "missing")}`,
          ].join("\n")
        : "No response recorded.",
    );
  }
  byId("events").replaceChildren(
    ...(run?.events ?? []).map(({ at, message }) => {
      const row = document.createElement("li");
      const time = document.createElement("time");
      time.dateTime = at;
      time.textContent = `${at.slice(11, 23)}Z`;
      row.append(time, message);
      return row;
    }),
  );
}

/* --------------------------------------------------------------- history */

function historyScopeOf(run: Run): string {
  return repositoryOf(run) ?? "fixture";
}

async function refreshScopedHistory(): Promise<void> {
  const repo = byId<HTMLSelectElement>("history-repository").value;
  if (!repo.includes("/")) {
    scopedHistory = undefined;
    paintHistory();
    return;
  }
  if (scopedHistory?.repo !== repo) scopedHistory = { repo, loading: false };
  const scope = scopedHistory;
  if (scope.loading) return;
  scope.loading = true;
  scope.failed = false;
  paintHistory();
  try {
    scope.runs = await request<Run[]>(
      `/api/runs?repo=${encodeURIComponent(repo)}`,
    );
  } catch {
    scope.failed = true;
  } finally {
    scope.loading = false;
    if (scopedHistory === scope) paintHistory();
  }
}

function paintHistory(): void {
  const filter = byId<HTMLSelectElement>("history-filter").value;
  const repoFilter = byId<HTMLSelectElement>("history-repository");
  const repoNames = [
    ...new Set([
      ...(config?.hosted
        ? []
        : (config?.watch?.repos ?? []).map(({ repo }) => repo)),
      ...history
        .map(repositoryOf)
        .filter((repo): repo is string => Boolean(repo)),
    ]),
  ].sort();
  const options = Array.from(repoFilter.options)
    .slice(2)
    .map(({ value }) => value);
  if (repoNames.join("\n") !== options.join("\n")) {
    const prior = repoFilter.value;
    repoFilter.replaceChildren(
      new Option("All repositories", "all"),
      new Option("Standalone fixtures", "fixture"),
      ...repoNames.map((repo) => new Option(repo, repo)),
    );
    repoFilter.value =
      prior === "fixture" || repoNames.includes(prior) ? prior : "all";
  }
  const scope = repoFilter.value;
  const scoped = scopedHistory?.repo === scope ? scopedHistory : undefined;
  const source = scoped?.runs ?? history;
  const focused = document.activeElement;
  const priorFocus =
    focused instanceof HTMLElement ? focused.dataset.run : undefined;
  const inScope = source.filter(
    (entry) => scope === "all" || scope === historyScopeOf(entry),
  );
  const matching = inScope.filter(
    (entry) => !filter || entry.status === filter,
  );
  text("history-count", `${matching.length}/${inScope.length}`);
  text("tab-runs-count", String(history.length));
  const outsideFilter = Boolean(
    selected &&
      (scope !== "all" || filter) &&
      !matching.some(({ id }) => id === selected?.id),
  );
  byId("report").hidden = outsideFilter;
  byId("trace").hidden = outsideFilter || !view();
  byId("filtered-run-empty").hidden = !outsideFilter;
  byId("history").replaceChildren(
    ...matching.map((entry) => {
      const row = document.createElement("li");
      const button = document.createElement("button");
      const label = document.createElement("span");
      const status = document.createElement("span");
      const repo = document.createElement("span");
      const time = document.createElement("time");
      button.type = "button";
      button.dataset.run = entry.id;
      label.textContent =
        entry.origin === "review"
          ? "Pull request review"
          : (scenarios[entry.scenario] ?? entry.scenario);
      repo.textContent = runScope(entry);
      repo.className = "history-scope";
      status.textContent = entry.status;
      status.className = `history-status ${tone(entry.status)}`;
      label.append(repo, status);
      time.dateTime = entry.events[0]?.at ?? "";
      if (time.dateTime)
        time.textContent = new Date(time.dateTime).toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
        });
      button.append(label, time);
      button.setAttribute("aria-current", String(entry.id === selected?.id));
      button.disabled = locked();
      button.addEventListener("click", () => openRun(entry));
      row.append(button);
      return row;
    }),
  );
  if (priorFocus)
    byId("history")
      .querySelector<HTMLElement>(`[data-run="${priorFocus}"]`)
      ?.focus({ preventScroll: true });
  if (!matching.length) {
    const empty = document.createElement("li");
    empty.className = "muted";
    empty.textContent =
      scoped?.loading && !scoped.runs
        ? `Loading runs for ${scope}…`
        : scoped?.failed && !scoped.runs
          ? `Could not load runs for ${scope}.`
          : !inScope.length && scope.includes("/")
            ? `No recorded runs for ${scope} yet.`
            : filter || scope !== "all"
              ? "No matching runs."
              : "No runs yet.";
    byId("history").append(empty);
  }
}

/* -------------------------------------------------------------- settings */

function paintWatch(): void {
  const state = config?.watch;
  const repos = state?.repos ?? [];
  text(
    "watch-name",
    repos.length === 0
      ? "nothing"
      : repos.length === 1
        ? repos[0].repo
        : `${repos.length} repositories`,
  );
  byId("watch-chip").dataset.state = repos.length ? "set" : "unset";
  text("watch-state", repos.length ? `${repos.length} watched` : "Not set");
  const consumers = byId<HTMLInputElement>("watch-consumers");
  if (document.activeElement !== consumers && !consumers.value)
    consumers.value = repos[0]?.consumers.join(", ") ?? "";
  const checkout = byId<HTMLInputElement>("watch-checkout");
  if (document.activeElement !== checkout && !checkout.value)
    checkout.value = repos[0]?.checkout ?? "";
  byId<HTMLButtonElement>("watch-index").disabled = repos.length === 0;

  const list = byId("watch-repos");
  list.replaceChildren(
    ...repos.map(
      ({
        repo,
        profile,
        profilePresent,
        checkout,
        checkoutPresent,
        nodes,
        edges,
        graphPresent,
      }) => {
        const row = document.createElement("li");
        row.className = "watch-row";
        row.dataset.repo = repo;
        const main = document.createElement("div");
        main.className = "watch-row-main";
        const name = document.createElement("strong");
        name.textContent = repo;
        const path = document.createElement("span");
        path.textContent = checkout ?? "no checkout";
        main.append(name, path);
        const meta = document.createElement("div");
        meta.className = "watch-row-meta";
        meta.textContent = [
          checkoutPresent ? "checkout present" : "checkout missing",
          profilePresent ? profile : `${profile} not declared`,
          graphPresent
            ? `${nodes} nodes · ${edges} edges`
            : "graph not indexed",
        ].join(" · ");
        const actions = document.createElement("div");
        actions.className = "watch-row-actions";
        const reindex = document.createElement("button");
        reindex.type = "button";
        reindex.dataset.action = "index";
        reindex.dataset.repo = repo;
        reindex.textContent = "Reindex";
        reindex.disabled = !state?.graphify || !checkoutPresent;
        const remove = document.createElement("button");
        remove.type = "button";
        remove.dataset.action = "remove";
        remove.dataset.repo = repo;
        remove.textContent = "Remove";
        actions.append(reindex, remove);
        row.append(main, meta, actions);
        return row;
      },
    ),
  );
  if (!repos.length) {
    const empty = document.createElement("li");
    empty.className = "watch-row watch-empty";
    empty.textContent =
      "No repository under watch. Add one to review its pull requests.";
    list.append(empty);
  }
}

function paintSettings(): void {
  paintWatch();
  text("settings-mode", modeLabel());
  byId("settings-mode").dataset.mode = config?.mode ?? "";
  const github = config?.github;
  const rows: Array<[string, string]> = [
    ["Mode", modeLabel()],
    ["Models", (config?.models ?? []).join(" · ") || "none configured"],
    ["Planner tools", config?.tools ? "enabled" : "disabled"],
    [
      "Schedule",
      config?.schedule
        ? `${config.schedule.cron} · ${scenarios[config.schedule.scenario] ?? config.schedule.scenario}`
        : "manual runs only",
    ],
    [
      "GitHub",
      github?.configured
        ? `${github.repo ?? "configured"} · ${github.mode ?? "manual"}`
        : "not configured · local receipts only",
    ],
    [
      "Watching",
      (config?.watch?.repos ?? []).length
        ? (config?.watch?.repos ?? [])
            .map(
              ({ repo, profilePresent, profile }) =>
                `${repo}${profilePresent ? "" : ` · no ${profile}`}`,
            )
            .join(" · ")
        : "not set · add one in Watched repositories",
    ],
    [
      "Code graph",
      (config?.watch?.repos ?? []).some(({ graphPresent }) => graphPresent)
        ? (config?.watch?.repos ?? [])
            .filter(({ graphPresent }) => graphPresent)
            .map(({ repo, nodes, edges }) => `${repo}: ${nodes}/${edges}`)
            .join(" · ")
        : "not indexed",
    ],
    [
      "Review",
      config?.review?.configured
        ? `comments enabled · ${config.review.scenario ?? "removed"}`
        : "mapping only · set REDPOLL_REVIEW_TOKEN to comment",
    ],
    ["Retention", `${config?.retention ?? 48} runs`],
    ["Hosted mode", config?.hosted ? "yes · session scoped" : "no · loopback"],
    ["Data", config?.dataDir ?? "—"],
  ];
  byId("settings-runtime").replaceChildren(
    ...rows.flatMap(([label, value]) => {
      const term = document.createElement("dt");
      term.textContent = label;
      const detail = document.createElement("dd");
      detail.textContent = value;
      return [term, detail];
    }),
  );
}

function paintWorkflow(): void {
  const workflow = config?.workflow;
  byId("workflow-controls").hidden = !workflow;
  if (workflow) {
    text(
      "workflow-toggle",
      workflow.paused ? "Resume workflow" : "Pause workflow",
    );
    text(
      "workflow-status",
      workflowError ??
        (workflow.paused
          ? "New runs and GitHub retries are paused."
          : "The workflow is accepting new runs."),
    );
  } else {
    text(
      "workflow-status",
      config?.hosted
        ? "Showing activity for this demo session."
        : connection === "offline"
          ? "Runtime unavailable."
          : "Connecting to the runtime.",
    );
  }
}

function updateWorkflow(action: "pause" | "resume" | "stop") {
  return act(async () => {
    workflowError = undefined;
    try {
      const workflow = await request<NonNullable<RuntimeConfig["workflow"]>>(
        "/api/workflow",
        { action },
      );
      if (config) config = { ...config, workflow };
    } catch (error) {
      workflowError =
        error instanceof Error
          ? error.message
          : "Could not update the workflow.";
    }
  });
}

byId<HTMLButtonElement>("workflow-toggle").addEventListener(
  "click",
  () => void updateWorkflow(config?.workflow?.paused ? "resume" : "pause"),
);
byId<HTMLButtonElement>("workflow-stop").addEventListener(
  "click",
  () => void updateWorkflow("stop"),
);

byId<HTMLButtonElement>("watch-chip").addEventListener("click", () =>
  selectTab("settings"),
);

async function refreshWatch(): Promise<void> {
  const state = await request<RuntimeConfig["watch"]>("/api/watch");
  config = { ...(config as RuntimeConfig), watch: state };
  paintSettings();
}

byId<HTMLButtonElement>("watch-add").addEventListener("click", () =>
  act(async () => {
    const repo = byId<HTMLInputElement>("watch-repo").value.trim();
    if (!repo) {
      text("watch-status", "Enter owner/repository.");
      return;
    }
    const consumers = byId<HTMLInputElement>("watch-consumers")
      .value.split(",")
      .map((entry) => entry.trim())
      .filter(Boolean);
    const checkout = byId<HTMLInputElement>("watch-checkout").value.trim();
    text("watch-status", `Adding ${repo}…`);
    await request("/api/watch", { repo, consumers, checkout });
    await refreshWatch();
    const watched = config?.watch?.repos?.find(
      ({ repo: name }) => name === repo,
    );
    text(
      "watch-status",
      watched?.checkoutPresent
        ? `${repo} is watched. ${watched.profilePresent ? "Its declared checks drive reviews." : `It has no ${watched.profile} yet.`}`
        : `${repo} is watched. Clone it to ${watched?.checkout} before reviewing.`,
    );
  }),
);

byId<HTMLButtonElement>("watch-index").addEventListener("click", () =>
  act(async () => {
    text("watch-status", "Indexing the watched checkouts with Graphify…");
    try {
      const result = await request<{
        indexed: Array<{ repo: string; detail: string }>;
      }>("/api/watch/index", {}, 300_000);
      await refreshWatch();
      text(
        "watch-status",
        result.indexed.map(({ detail }) => detail).join(" ") ||
          "Nothing to index.",
      );
    } catch (error) {
      text("watch-status", (error as Error).message);
    }
  }),
);

byId("watch-repos").addEventListener("click", (event) => {
  const button = (event.target as HTMLElement).closest("button");
  if (!(button instanceof HTMLButtonElement)) return;
  const repo = button.dataset.repo;
  if (!repo) return;
  if (button.dataset.action === "remove")
    void act(async () => {
      text("watch-status", `Removing ${repo}…`);
      await request("/api/watch/remove", { repo });
      await refreshWatch();
      text("watch-status", `${repo} is no longer watched.`);
    });
  else
    void act(async () => {
      text("watch-status", `Indexing ${repo}…`);
      try {
        const result = await request<{
          indexed: Array<{ detail: string }>;
        }>("/api/watch/index", { repo }, 300_000);
        await refreshWatch();
        text("watch-status", result.indexed[0]?.detail ?? "Indexed.");
      } catch (error) {
        text("watch-status", (error as Error).message);
      }
    });
});

byId<HTMLButtonElement>("probe-route").addEventListener("click", () =>
  act(async () => {
    text("probe-status", "Testing model route…");
    const result = await request<ProbeSummary>(
      "/api/planner/probe",
      {},
      15_000,
    );
    const outcome = !result.configured
      ? "No model credentials"
      : result.source === "model"
        ? "Model ranked"
        : result.source === "fallback"
          ? "Fallback"
          : "Deterministic";
    text(
      "probe-status",
      [
        outcome,
        `${result.durationMs} ms`,
        result.model,
        result.usage
          ? `${result.usage.input} in / ${result.usage.output} out`
          : undefined,
        result.reason,
        result.accepted ? `accepted ${result.accepted}` : undefined,
      ]
        .filter((entry): entry is string => Boolean(entry))
        .join(" · "),
    );
  }),
);

byId<HTMLButtonElement>("settings-health").addEventListener("click", () =>
  act(async () => {
    text("settings-health-status", "Checking…");
    const started = performance.now();
    const response = await fetch("/healthz", {
      signal: AbortSignal.timeout(4000),
    });
    const body: unknown = await response.json().catch(() => ({}));
    let status = "unknown";
    if (
      body &&
      typeof body === "object" &&
      "status" in body &&
      typeof body.status === "string"
    )
      status = body.status;
    text(
      "settings-health-status",
      `${response.status} ${status} · ${Math.round(performance.now() - started)} ms`,
    );
  }),
);

byId<HTMLButtonElement>("settings-export").addEventListener("click", () =>
  act(async () => {
    const runs = await request<Run[]>("/api/runs");
    const blob = new Blob([JSON.stringify(runs, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `redpoll-runs-${new Date().toISOString().slice(0, 10)}.json`;
    anchor.click();
    URL.revokeObjectURL(url);
    text("settings-health-status", `Exported ${runs.length} runs.`);
  }),
);

for (const id of ["pref-motion", "pref-density", "pref-decor", "pref-pace"])
  byId<HTMLSelectElement>(id).addEventListener("change", (event) => {
    const target = event.target as HTMLSelectElement;
    savePreferences({ [id.replace("pref-", "")]: target.value });
    // A pace change takes effect on the walk that is already running.
    if (id === "pref-pace" && cursorTimer !== undefined) {
      window.clearTimeout(cursorTimer);
      cursorTimer = undefined;
      advance();
    }
    paint();
  });

byId<HTMLSelectElement>("pref-scenario").addEventListener("change", (event) => {
  const target = event.target as HTMLSelectElement;
  savePreferences({ scenario: target.value });
  if (target.value) byId<HTMLSelectElement>("scenario").value = target.value;
});

/* ----------------------------------------------------------------- paint */

function paintHeader(): void {
  const id = selected?.scenario ?? byId<HTMLSelectElement>("scenario").value;
  const ms = selected ? elapsed(selected) : undefined;
  text("run-scenario", scenarios[id] ?? (id || "—"));
  text(
    "run-duration",
    selected?.status === "Running" ? "running" : duration(ms),
  );
}

function paint(): void {
  paintControls();
  paintEvidence();
  paintPlanner();
  paintHistory();
  paintHeader();
  paintSettings();
  paintWorkflow();
  if (activeTab === "agents" && ready)
    mount(
      "agents-activity",
      <AgentsActivity
        names={scenarios}
        openRun={openAgentRun}
        showDeliveries={!config?.hosted}
      />,
    );
  if (activeTab === "overview")
    renderOverview(
      projectedHistory(),
      view(),
      scenarios,
      openRun,
      locked(),
      config?.watch?.repos ?? [],
    );
  if (activeTab === "insights") renderInsights(history, scenarios);
  if (activeTab === "ask") {
    const chat = byId("chat");
    chat.hidden = !selected;
    byId("ask-empty").hidden = Boolean(selected);
    if (selected) {
      mount(
        "chat",
        <MotionConfig reducedMotion={motionMode()}>
          <ChatPanel
            key={selected.id}
            chatEnabled={config?.chat ?? false}
            run={selected}
            scenario={scenarios[selected.scenario] ?? selected.scenario}
            watchedRepos={(config?.watch?.repos ?? []).map(({ repo }) => repo)}
          />
        </MotionConfig>,
      );
    }
  }
}

function update(run: Run): void {
  const position = history.findIndex(({ id }) => id === run.id);
  const scopedRuns = scopedHistory?.runs;
  const fromScopedHistory = scopedRuns?.some(({ id }) => id === run.id);
  history =
    position < 0 && !fromScopedHistory
      ? [run, ...history].slice(0, 48)
      : history.map((entry, index) => (index === position ? run : entry));
  if (scopedHistory && scopedRuns && fromScopedHistory)
    scopedHistory.runs = scopedRuns.map((entry) =>
      entry.id === run.id ? run : entry,
    );
  selected = run;
  if (cursor.id !== run.id) {
    if (cursorTimer !== undefined) {
      window.clearTimeout(cursorTimer);
      cursorTimer = undefined;
    }
    cursor = { id: run.id, count: Math.min(1, run.events.length) };
  }
  text("status", run.publishing ? "Delivering GitHub issue" : "");
  byId("status").dataset.tone = tone(run.status);
  advance();
  paint();
}

function openRun(run: Run): void {
  const repo = byId<HTMLSelectElement>("history-repository");
  const outcome = byId<HTMLSelectElement>("history-filter");
  if (repo.value !== "all" && repo.value !== historyScopeOf(run))
    repo.value = "all";
  if (outcome.value && outcome.value !== run.status) outcome.value = "";
  refreshSelects(byId("run-history"));
  follow(run);
  selectTab("runs");
  byId("report").scrollIntoView({ block: "nearest" });
}

function openAgentRun(id: string): void {
  void act(async () => openRun(await request<Run>(`/api/runs/${id}`)));
}

function follow(run: Run): void {
  stream?.close();
  update(run);
  if (run.status !== "Running" && !run.publishing) return;
  const events = new EventSource(`/api/runs/${run.id}/events`);
  stream = events;
  events.onmessage = ({ data }: MessageEvent<string>) => {
    if (stream !== events) return;
    const current = JSON.parse(data) as Run;
    update(current);
    if (current.status !== "Running" && !current.publishing) events.close();
  };
  events.onerror = () => {
    if (stream === events)
      text("status", "Evidence stream interrupted. Reconnecting.");
  };
}

async function act(action: () => Promise<void>): Promise<void> {
  busy = true;
  paintControls();
  try {
    await action();
  } catch (error) {
    text("status", error instanceof Error ? error.message : "Request failed.");
  } finally {
    busy = false;
    paint();
  }
}

byId<HTMLButtonElement>("run").addEventListener("click", () =>
  act(async () => {
    text("status", "Starting replay…");
    follow(
      await request<Run>("/api/provider/release", {
        scenario: byId<HTMLSelectElement>("scenario").value,
      }),
    );
  }),
);
byId<HTMLButtonElement>("stop").addEventListener("click", () =>
  act(async () => {
    const id = selected?.id;
    if (!id) return;
    await request(`/api/runs/${id}/stop`, {});
    if (selected?.id === id && selected.status === "Running")
      text("status", "Stopping replay…");
  }),
);
byId("probe").addEventListener("change", paintEvidence);
byId("history-filter").addEventListener("change", paintHistory);
byId("history-repository").addEventListener(
  "change",
  () => void refreshScopedHistory(),
);
byId<HTMLButtonElement>("copy").addEventListener("click", () =>
  act(async () => {
    if (!selected?.issue) return;
    await navigator.clipboard.writeText(selected.issue.draft);
    text("status", "Issue draft copied.");
  }),
);

/* ------------------------------------------------------------------ boot */

const POLL_MS = 15_000;
let poll: number | undefined;

/**
 * Pick up runs another origin recorded — a scheduled replay or a watched
 * repository's pull-request review — without disturbing the run on screen.
 * Only unseen ids are prepended, so an in-flight reveal is never restarted.
 */
function startPolling(): void {
  if (poll !== undefined) return;
  poll = window.setInterval(() => {
    if (document.hidden) return;
    if (activeTab === "runs" && scopedHistory) void refreshScopedHistory();
    void request<Run[]>("/api/runs")
      .then((runs) => {
        const known = new Set(history.map(({ id }) => id));
        const added = runs.filter(({ id }) => !known.has(id));
        if (!added.length) return;
        history = [...added, ...history].slice(0, 48);
        paint();
      })
      .catch(() => undefined);
  }, POLL_MS);
}

async function connect(): Promise<void> {
  const retry = byId<HTMLButtonElement>("retry");
  retry.disabled = true;
  setConnection("connecting", "Connecting");
  text("status", "Loading run history.");
  paintPlanner();
  try {
    const [runs, names, runtime] = await Promise.all([
      request<Run[]>("/api/runs"),
      request<Names>("/api/scenarios"),
      request<RuntimeConfig>("/api/runtime"),
    ]);
    // A replay started while this page was loading must not be replaced by the
    // history snapshot that was requested before it existed.
    history = [
      ...history,
      ...runs.filter(({ id }) => !history.some((entry) => entry.id === id)),
    ].slice(0, 48);
    scenarios = names;
    config = runtime;
  } catch {
    setConnection("offline", "Runtime unavailable");
    text("status", "Redpoll could not connect to the runtime.");
    retry.hidden = false;
    retry.disabled = false;
    paintPlanner();
    paintHeader();
    paintWorkflow();
    return;
  }
  retry.hidden = true;
  if (config?.devReload) {
    const key = "redpoll.dev.generation";
    const reloads = new EventSource("/api/dev/reload");
    reloads.onmessage = ({ data }: MessageEvent<string>) => {
      try {
        const generation = String(
          (JSON.parse(data) as { generation?: unknown }).generation ?? "",
        );
        const stored = sessionStorage.getItem(key);
        sessionStorage.setItem(key, generation);
        if (stored && stored !== generation) window.location.reload();
      } catch {
        /* ignore malformed development reload frames */
      }
    };
    window.addEventListener("beforeunload", () => reloads.close());
  }
  byId<HTMLSelectElement>("scenario").replaceChildren(
    ...Object.entries(scenarios).map(([id, label]) => new Option(label, id)),
  );
  byId<HTMLSelectElement>("pref-scenario").replaceChildren(
    new Option("First scenario", ""),
    ...Object.entries(scenarios).map(([id, label]) => new Option(label, id)),
  );
  const preferences = loadPreferences();
  byId<HTMLSelectElement>("pref-motion").value =
    preferences.motion === "reduce" ? "reduce" : "auto";
  byId<HTMLSelectElement>("pref-density").value =
    preferences.density === "compact" ? "compact" : "comfortable";
  byId<HTMLSelectElement>("pref-decor").value =
    preferences.decor === "off" ? "off" : "on";
  byId<HTMLSelectElement>("pref-pace").value = preferences.pace ?? "normal";
  byId<HTMLSelectElement>("pref-scenario").value = preferences.scenario ?? "";
  if (preferences.scenario && scenarios[preferences.scenario])
    byId<HTMLSelectElement>("scenario").value = preferences.scenario;
  refreshSelects();
  ready = true;
  setConnection("online", "Fixture sandbox");
  startPolling();
  if (selected) paint();
  else if (history.length) follow(history[0]);
  else paint();
}

byId<HTMLButtonElement>("retry").addEventListener("click", connect);
if ("scrollRestoration" in window.history)
  window.history.scrollRestoration = "manual";
enhanceSelects();
selectTab(window.location.hash.slice(1) || "overview");
void connect();
