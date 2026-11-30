import { MotionConfig } from "framer-motion";
import { renderOverview } from "./analytics.tsx";
import { ChatPanel } from "./chat.tsx";
import { enhanceSelects, refreshSelects } from "./dropdown.ts";
import { renderInsights } from "./insights.tsx";
import { elapsed, tone } from "./metrics.ts";
import { mount } from "./mount.ts";
import { loadPreferences, motionMode, savePreferences } from "./prefs.ts";
import type { Names, Run } from "./types.ts";

type TabName = "overview" | "runs" | "insights" | "settings";

type RuntimeConfig = {
  mode: "mastra" | "compatible" | "offline";
  models: string[];
  providers: Array<{ id: string; provider: string; kind: string }>;
  schedule: { cron: string; scenario: string } | null;
  tools: boolean;
  github: { repo?: string; mode?: string; configured: boolean };
  retention: number;
  chat: boolean;
  chatModel: string | null;
  dataDir: string | null;
  hosted: boolean;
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
  "insights",
  "settings",
];
let scenarios: Names = {};
let history: Run[] = [];
let selected: Run | undefined;
let stream: EventSource | undefined;
let busy = false;
let config: RuntimeConfig | undefined;
let ready = false;
let connection = "connecting";
let activeTab: TabName = "overview";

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
    !ready || locked() || !byId<HTMLSelectElement>("scenario").value;
  byId<HTMLButtonElement>("stop").disabled =
    busy || selected?.status !== "Running";
  const configured = Boolean((config?.models ?? []).length);
  const probe = byId<HTMLButtonElement>("probe-route");
  probe.disabled = busy || !ready || !configured;
  probe.title = configured
    ? "Run the configured provider route against a fixed change set"
    : "Set REDPOLL_MODELS to configure a provider route";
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

/* -------------------------------------------------------------- evidence */

function paintEvidence(): void {
  const run = selected;
  const probe = run?.probes.find(
    ({ id }) => id === byId<HTMLSelectElement>("probe").value,
  );
  const title = run?.status ?? "Ready";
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
      ? `GET /shipments/{id} · ${run.revision.slice(0, 12)}${ms === undefined ? "" : ` · ${ms} ms`}`
      : "GET /shipments/{id}",
  );
  text(
    "source",
    probe?.source ?? "Consumer source appears after the replay starts.",
  );
  byId("source-link").hidden = !probe;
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
        ? `${JSON.stringify(result.payload, null, 2)}\n\nExpected: in_transit\nReceived: ${String(result.actual ?? "missing")}`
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

function paintHistory(): void {
  const filter = byId<HTMLSelectElement>("history-filter").value;
  const focused = document.activeElement;
  const priorFocus =
    focused instanceof HTMLElement ? focused.dataset.run : undefined;
  const matching = history.filter(
    (entry) => !filter || entry.status === filter,
  );
  text("history-count", `${matching.length}/${history.length}`);
  text("tab-runs-count", String(history.length));
  byId("history").replaceChildren(
    ...matching.map((entry) => {
      const row = document.createElement("li");
      const button = document.createElement("button");
      const label = document.createElement("span");
      const status = document.createElement("span");
      const time = document.createElement("time");
      button.type = "button";
      button.dataset.run = entry.id;
      label.textContent = scenarios[entry.scenario] ?? entry.scenario;
      status.textContent = entry.status;
      status.className = `history-status ${tone(entry.status)}`;
      label.append(status);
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
    empty.textContent = filter ? "No matching runs." : "No runs yet.";
    byId("history").append(empty);
  }
}

/* -------------------------------------------------------------- settings */

function paintSettings(): void {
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

for (const id of ["pref-motion", "pref-density", "pref-decor"])
  byId<HTMLSelectElement>(id).addEventListener("change", (event) => {
    const target = event.target as HTMLSelectElement;
    savePreferences({ [id.replace("pref-", "")]: target.value });
    paint();
  });

byId<HTMLSelectElement>("pref-scenario").addEventListener("change", (event) => {
  const target = event.target as HTMLSelectElement;
  savePreferences({ scenario: target.value });
  if (target.value) byId<HTMLSelectElement>("scenario").value = target.value;
});

/* ----------------------------------------------------------------- paint */

function paintFacts(): void {
  text("fact-scenarios", String(Object.keys(scenarios).length || 0));
  text("fact-plan", modeLabel().toLowerCase());
}

function paint(): void {
  paintControls();
  paintEvidence();
  paintPlanner();
  paintHistory();
  paintFacts();
  paintSettings();
  if (activeTab === "overview")
    renderOverview(history, selected, scenarios, openRun, locked());
  if (activeTab === "insights") renderInsights(history, scenarios);
  if (activeTab === "runs") {
    const chat = byId("chat");
    chat.hidden = !selected;
    if (selected)
      mount(
        "chat",
        <MotionConfig reducedMotion={motionMode()}>
          <ChatPanel
            key={selected.id}
            chatEnabled={config?.chat ?? false}
            run={selected}
          />
        </MotionConfig>,
      );
  }
}

function update(run: Run): void {
  const position = history.findIndex(({ id }) => id === run.id);
  history =
    position < 0
      ? [run, ...history].slice(0, 48)
      : history.map((entry, index) => (index === position ? run : entry));
  selected = run;
  text("status", run.publishing ? "Delivering GitHub issue" : "");
  byId("status").dataset.tone = tone(run.status);
  paint();
}

function openRun(run: Run): void {
  follow(run);
  selectTab("runs");
  byId("report").scrollIntoView({ block: "nearest" });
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
byId<HTMLButtonElement>("copy").addEventListener("click", () =>
  act(async () => {
    if (!selected?.issue) return;
    await navigator.clipboard.writeText(selected.issue.draft);
    text("status", "Issue draft copied.");
  }),
);

/* ------------------------------------------------------------------ boot */

async function connect(): Promise<void> {
  const retry = byId<HTMLButtonElement>("retry");
  retry.disabled = true;
  setConnection("connecting", "Connecting");
  text("status", "Loading run history.");
  paintPlanner();
  try {
    [history, scenarios, config] = await Promise.all([
      request<Run[]>("/api/runs"),
      request<Names>("/api/scenarios"),
      request<RuntimeConfig>("/api/runtime"),
    ]);
  } catch {
    setConnection("offline", "Runtime unavailable");
    text("status", "Redpoll could not connect to the runtime.");
    retry.hidden = false;
    retry.disabled = false;
    paintPlanner();
    paintFacts();
    return;
  }
  retry.hidden = true;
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
  byId<HTMLSelectElement>("pref-scenario").value = preferences.scenario ?? "";
  if (preferences.scenario && scenarios[preferences.scenario])
    byId<HTMLSelectElement>("scenario").value = preferences.scenario;
  refreshSelects();
  ready = true;
  setConnection("online", "Fixture sandbox");
  if (history.length) follow(history[0]);
  else paint();
}

byId<HTMLButtonElement>("retry").addEventListener("click", connect);
if ("scrollRestoration" in window.history)
  window.history.scrollRestoration = "manual";
enhanceSelects();
selectTab(window.location.hash.slice(1) || "overview");
void connect();
