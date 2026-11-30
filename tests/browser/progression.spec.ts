import { readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";

declare global {
  interface Window {
    __stageLog: Array<{ at: number; states: string[] }>;
    __pointLog: Array<{ at: number; left: string }>;
    __pointTimer?: number;
    __statLog: string[];
    __statTimer?: number;
  }
}

const assets = new Map<string, string>([
  ["/", "index.html"],
  ["/runtime.js", "dist/runtime.js"],
  ["/runtime.css", "dist/runtime.css"],
  ["/console.css", "console.css"],
  ...["bdo-regular", "bdo-bold", "commit"].map(
    (name) => [`/fonts/${name}.woff2`, `fonts/${name}.woff2`] as const,
  ),
]);

const baseRun = JSON.parse(
  readFileSync(new URL("../../traces/breaking.json", import.meta.url), "utf8"),
);

function finished(overrides = {}) {
  const events = [
    {
      at: "2026-12-01T10:00:00.000Z",
      message:
        "Compared provider OpenAPI snapshots. Removed: state. Added: status.",
      stage: "compare",
    },
    {
      at: "2026-12-01T10:00:00.030Z",
      message: "Probe order: legacy, compatible.",
      stage: "plan",
    },
    {
      at: "2026-12-01T10:00:00.070Z",
      message:
        "Replayed both consumer checks against the previous API over HTTP.",
      stage: "before",
    },
    {
      at: "2026-12-01T10:00:00.110Z",
      message:
        "Replayed both consumer checks against the current API over HTTP.",
      stage: "after",
    },
    {
      at: "2026-12-01T10:00:00.150Z",
      message: "Persisted the local issue receipt.",
      stage: "verdict",
    },
  ];
  return {
    ...baseRun,
    id: "11111111-1111-4111-8111-111111111111",
    provider: "shipment",
    operationKey: "shipment",
    operation: "/shipments/{id}",
    status: "Break verified",
    events,
    ...overrides,
  };
}

async function mock(page: Page, initialRuns: ReturnType<typeof finished>[]) {
  let runs = initialRuns;
  const running = {
    ...finished(),
    id: "22222222-2222-4222-8222-222222222222",
    status: "Running",
    events: [
      {
        at: "2026-12-01T10:05:00.000Z",
        message: "Provider release event received for removed.",
      },
      {
        at: "2026-12-01T10:05:00.020Z",
        message:
          "Compared provider OpenAPI snapshots. Removed: state. Added: status.",
        stage: "compare",
      },
    ],
    issue: undefined,
  };
  const complete = finished({
    id: running.id,
    events: [
      ...running.events,
      {
        at: "2026-12-01T10:05:00.040Z",
        message: "Probe order: legacy, compatible.",
        stage: "plan",
      },
      {
        at: "2026-12-01T10:05:00.080Z",
        message:
          "Replayed both consumer checks against the previous API over HTTP.",
        stage: "before",
      },
      {
        at: "2026-12-01T10:05:00.120Z",
        message:
          "Replayed both consumer checks against the current API over HTTP.",
        stage: "after",
      },
      {
        at: "2026-12-01T10:05:00.150Z",
        message: "Persisted the local issue receipt.",
        stage: "verdict",
      },
    ],
  });
  await page.route(/^https?:\/\/redpoll\.test\//, async (route) => {
    const path = new URL(route.request().url()).pathname;
    const asset = assets.get(path);
    if (asset) return route.fulfill({ path: `apps/web/${asset}` });
    if (path === "/api/runs") return route.fulfill({ json: runs });
    if (path === "/api/scenarios")
      return route.fulfill({
        json: { removed: "Breaking change", handled: "Additive change" },
      });
    if (path === "/api/runtime")
      return route.fulfill({
        json: {
          mode: "offline",
          models: [],
          providers: [],
          schedule: null,
          tools: false,
          github: { configured: false },
          retention: 48,
          chat: false,
          chatModel: null,
          dataDir: null,
          hosted: false,
          devReload: false,
        },
      });
    if (path === "/api/provider/release") {
      runs = [running, ...runs];
      return route.fulfill({ json: running });
    }
    if (path.endsWith("/events"))
      return route.fulfill({
        contentType: "text/event-stream",
        body: `data: ${JSON.stringify(complete)}\n\n`,
      });
    return route.fulfill({ status: 404, json: { error: "Not found" } });
  });
  return { running, complete };
}

async function observeStages(page: Page) {
  await page.evaluate(() => {
    window.__stageLog = [];
    const observer = new MutationObserver(() => {
      const states = [...document.querySelectorAll(".stage-grid li")].map(
        (element) => (element as HTMLElement).dataset.state ?? "",
      );
      const log = window.__stageLog;
      const previous = log.at(-1);
      if (!previous || previous.states.join("|") !== states.join("|"))
        log.push({ at: performance.now(), states });
    });
    const target = document.querySelector("#pipeline");
    if (target)
      observer.observe(target, {
        attributes: true,
        subtree: true,
        attributeFilter: ["data-state"],
      });
  });
}

async function observePoints(page: Page) {
  await page.evaluate(() => {
    window.__pointLog = [];
    window.__pointTimer = window.setInterval(() => {
      const point = document.querySelector(".trend-point");
      if (!point) return;
      const left = getComputedStyle(point).left;
      const log = window.__pointLog;
      if (log[log.length - 1]?.left !== left)
        log.push({ at: performance.now(), left });
    }, 16);
  });
}

test("replay stages progress visibly and charts interpolate between updates", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const first = finished();
  await mock(page, [first]);
  await page.goto("http://redpoll.test/");
  await observeStages(page);
  await observePoints(page);
  // Every test starts with the walk switched off; measure the walk on purpose.
  await page.locator('[data-tab="settings"]').click();
  await page.locator("#pref-pace").selectOption("fast");
  await page.locator('[data-tab="overview"]').click();
  await page.locator("#scenario").selectOption("removed");
  // Ignore the fixture already on screen; measure only this replay's walk.
  await page.evaluate(() => {
    window.__stageLog = [];
  });
  await page.getByRole("button", { name: "Run replay" }).click();
  await expect(page.locator("#verdict")).toHaveText("Break verified");
  await expect(page.locator("#pipeline")).toBeVisible();
  await page.waitForTimeout(3200);
  const stages = await page.evaluate(() => window.__stageLog);
  expect(stages.length).toBeGreaterThan(1);
  const completed = stages.map(
    ({ states }) => states.filter((state) => state === "Complete").length,
  );
  // The walk only advances: the completed count never falls and a stage never
  // slips back from Complete/Running to Queued.
  expect(
    completed.every(
      (count, index) => index === 0 || count >= completed[index - 1],
    ),
  ).toBe(true);
  const stateRank: Record<string, number> = { Complete: 2, Running: 1 };
  expect(
    stages.every(
      ({ states }, frame) =>
        frame === 0 ||
        states.every(
          (state, position) =>
            (stateRank[state] ?? 0) >=
            (stateRank[stages[frame - 1]?.states[position] ?? ""] ?? 0),
        ),
    ),
  ).toBe(true);
  // Intermediate levels are observed, not only the first and last frame.
  expect(new Set(completed).size).toBeGreaterThanOrEqual(5);
  expect(completed[completed.length - 1]).toBe(5);
  const runningPositions = new Set(
    stages.flatMap(({ states }) =>
      states.flatMap((state, position) =>
        state === "Running" ? [position] : [],
      ),
    ),
  );
  // Each recorded stage was caught mid-walk as the active one.
  expect([...runningPositions].sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4]);
  const firstDone = stages.find(({ states }) =>
    states.includes("Complete"),
  )?.at;
  const allDone = stages[stages.length - 1]?.at ?? 0;
  // The replay engine finishes in tens of milliseconds; the console walks its
  // recorded events at the configured pace. This bounds that walk, not the
  // engine: five steps at the fast pace plus paint latency.
  expect(allDone - (firstDone ?? 0)).toBeLessThanOrEqual(2500);
  await expect(page.locator(".stage-offset").first()).toHaveText(/^\+\d+ ms$/);
  // Each stage shows what it actually produced, not just its label.
  await expect(
    page.locator('.stage-grid li[data-stage="compare"] .stage-fields'),
  ).toContainText("state");
  await expect(
    page.locator('.stage-grid li[data-stage="before"] .stage-check').first(),
  ).toContainText("PASS");

  const points = await page.evaluate(() => {
    clearInterval(window.__pointTimer);
    return window.__pointLog;
  });
  const lefts = points
    .map(({ left }) => Number.parseFloat(left))
    .filter((value) => Number.isFinite(value));
  const positions = [...new Set(lefts)];
  // A plotted point is sampled mid-tween, not only at its start and settle.
  expect(positions.length).toBeGreaterThanOrEqual(4);
  const low = Math.min(...positions);
  const high = Math.max(...positions);
  expect(high - low).toBeGreaterThan(1);
  expect(
    positions.filter((value) => value > low && value < high).length,
  ).toBeGreaterThanOrEqual(2);
  await expect(page.locator(".trend-point")).toHaveCount(2);
  await expect(page.locator(".trend-point").first()).toBeVisible();
  await page.locator(".trend-point").first().focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#panel-runs")).toBeVisible();
  expect(errors).toEqual([]);
});

test("the walk keeps the selected verdict and duration out of the overview aggregates", async ({
  page,
}) => {
  await mock(page, [finished()]);
  await page.goto("http://redpoll.test/");
  await page.locator('[data-tab="settings"]').click();
  await page.locator("#pref-pace").selectOption("slow");
  await page.locator('[data-tab="overview"]').click();
  await page.locator("#scenario").selectOption("removed");
  await page.getByRole("button", { name: "Run replay" }).click();
  // The engine has finished, but the console is still walking the recording:
  // the selected run is projected as Running, so its verdict and duration
  // cannot reach the statistics or the duration chart yet.
  await expect(
    page.locator('.stage-grid li[data-state="Running"]'),
  ).toHaveCount(1);
  await expect(page.locator("#verdict")).toHaveText("Replaying");
  const breaks = page
    .locator(".stat", { hasText: "Verified breaks" })
    .locator(".stat-value");
  await expect(breaks).toHaveText("1");
  await expect(page.locator(".trend-point")).toHaveCount(1);
  // Past the first recorded stages the aggregates still describe only the
  // run that finished before this walk began.
  await page.waitForTimeout(1500);
  await expect(
    page.locator('.stage-grid li[data-state="Complete"]').first(),
  ).toBeVisible();
  await expect(
    page.locator('.stage-grid li[data-state="Complete"]'),
  ).not.toHaveCount(5);
  await expect(page.locator("#verdict")).toHaveText("Replaying");
  await expect(breaks).toHaveText("1");
  await expect(page.locator(".trend-point")).toHaveCount(1);
  // Reaching the verdict event publishes it; only now may the aggregate move.
  await expect(page.locator("#verdict")).toHaveText("Break verified");
  await expect(breaks).toHaveText("2");
  await expect(page.locator(".trend-point")).toHaveCount(2);
});

test("the in-app motion preference settles counters and rings without tweens", async ({
  page,
}) => {
  const quick = finished({
    id: "33333333-3333-4333-8333-333333333333",
    events: [
      {
        at: "2026-12-01T09:00:00.000Z",
        message: "Compared provider OpenAPI snapshots.",
        stage: "compare",
      },
      {
        at: "2026-12-01T09:00:00.000Z",
        message: "Persisted the local issue receipt.",
        stage: "verdict",
      },
    ],
  });
  const slow = finished({
    id: "44444444-4444-4444-8444-444444444444",
    events: [
      {
        at: "2026-12-01T09:01:00.000Z",
        message: "Compared provider OpenAPI snapshots.",
        stage: "compare",
      },
      {
        at: "2026-12-01T09:01:02.000Z",
        message: "Persisted the local issue receipt.",
        stage: "verdict",
      },
    ],
  });
  await mock(page, [quick, slow]);
  await page.goto("http://redpoll.test/");
  await page.locator('[data-tab="settings"]').click();
  await page.locator("#pref-motion").selectOption("reduce");
  await page.locator("#pref-pace").selectOption("instant");
  await page.locator('[data-tab="overview"]').click();
  // The OS is not in reduced-motion mode; only the in-app preference is.
  // Watch the median counter while a finished replay changes it: honoring the
  // preference jumps the text, while an imperative tween passes through many
  // interpolated values.
  await page.evaluate(() => {
    window.__statLog = [];
    window.__statTimer = window.setInterval(() => {
      const value =
        [...document.querySelectorAll(".stat")]
          .find(
            (element) =>
              element.querySelector(".stat-label")?.textContent ===
              "Median replay",
          )
          ?.querySelector(".stat-value")?.textContent ?? "";
      if (window.__statLog.at(-1) !== value) window.__statLog.push(value);
    }, 16);
  });
  await page.locator("#scenario").selectOption("removed");
  await page.getByRole("button", { name: "Run replay" }).click();
  await expect(page.locator("#verdict")).toHaveText("Break verified");
  await page.waitForTimeout(700);
  const values = await page.evaluate(() => {
    clearInterval(window.__statTimer);
    return window.__statLog;
  });
  expect(values[0]).toBe("0ms");
  expect(values.at(-1)).toBe("150ms");
  expect(values.length).toBeLessThanOrEqual(2);
  // The outcome ring renders its final arcs immediately instead of growing.
  await page.locator('[data-tab="insights"]').click();
  await expect(page.locator(".outcome-ring svg path").first()).toBeVisible();
  await page.waitForTimeout(150);
  const arcFrames = new Set<string>();
  const deadline = Date.now() + 700;
  while (Date.now() < deadline) {
    arcFrames.add(
      await page.evaluate(() =>
        [...document.querySelectorAll(".outcome-ring svg path")]
          .map((path) => path.getAttribute("d") ?? "")
          .join("|"),
      ),
    );
    await page.waitForTimeout(20);
  }
  expect(arcFrames.size).toBe(1);
});

test("390 px keeps the progression and charts inside the viewport", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mock(page, [finished()]);
  await page.goto("http://redpoll.test/");
  await expect(page.locator("#pipeline")).toBeVisible();
  await expect(page.locator(".stage-grid li")).toHaveCount(5);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.locator(".trend-point").first().focus();
  expect(
    await page
      .locator(".trend-point")
      .first()
      .evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return rect.left >= 0 && rect.right <= innerWidth;
      }),
  ).toBe(true);
});

test("reduced motion settles stages immediately and removes travel", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await mock(page, [finished()]);
  await page.goto("http://redpoll.test/");
  await observeStages(page);
  await observePoints(page);
  await page.locator("#scenario").selectOption("removed");
  await page.getByRole("button", { name: "Run replay" }).click();
  await expect(page.locator("#verdict")).toHaveText("Break verified");
  await expect(
    page.locator('.stage-grid li[data-state="Complete"]'),
  ).toHaveCount(5);
  await page.waitForTimeout(500);
  const points = await page.evaluate(() => {
    clearInterval(window.__pointTimer);
    return window.__pointLog;
  });
  expect(points.length).toBeLessThanOrEqual(2);
  const animation = await page.evaluate(() => {
    const marker = document.querySelector(
      '.stage-grid li[data-stage="verdict"] .stage-marker',
    );
    return marker ? getComputedStyle(marker).animationName : "none";
  });
  expect(animation).toBe("none");
});

test("a plotted point opens its own hover card, not the browser tooltip", async ({
  page,
}) => {
  await mock(page, [finished()]);
  await page.goto("http://redpoll.test/");
  const point = page.locator(".trend-point").first();
  await expect(point).toBeVisible();
  // Centre the chart so the card has room around the plot, then let the
  // measured chart settle: a late re-measure moves the point out from under
  // the pointer and closes the card.
  await page
    .locator(".trend")
    .evaluate((element) =>
      element.scrollIntoView({ block: "center", behavior: "instant" }),
    );
  await page.waitForTimeout(300);
  // A native `title` produced the system overlay; the card replaces it.
  await expect(point).not.toHaveAttribute("title", /.+/);
  await point.hover();
  const tip = page.locator(".trend-tip");
  await expect(tip).toBeVisible();
  await expect(tip).toContainText("shipment");
  await expect(tip).toContainText("Break verified");
  await expect(tip).toContainText("Select to open evidence");
  expect(
    await tip.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return (
        rect.x >= 0 &&
        rect.y >= 0 &&
        rect.right <= innerWidth &&
        rect.bottom <= innerHeight
      );
    }),
  ).toBe(true);
  await page.mouse.move(0, 0);
  await expect(tip).toHaveCount(0);
});

test("the replay pace preference controls the recorded walk", async ({
  page,
}) => {
  await mock(page, [finished()]);
  await page.goto("http://redpoll.test/");
  await page.locator('[data-tab="settings"]').click();
  await page.locator("#pref-pace").selectOption("instant");
  await page.locator('[data-tab="overview"]').click();
  await page.getByRole("button", { name: "Run replay" }).click();
  await expect(page.locator("#verdict")).toHaveText("Break verified");
  // "Instant" shows the whole recording at once, with no intermediate steps.
  await expect(
    page.locator('.stage-grid li[data-state="Complete"]'),
  ).toHaveCount(5);
  await page.reload();
  await page.locator('[data-tab="settings"]').click();
  await expect(page.locator("#pref-pace")).toHaveValue("instant");
});

test("Ask places conversation history beside the thread and presents named tool cards", async ({
  page,
}) => {
  const text = "The baseline passed and the current replay failed.";
  const answer = { answer: text, mode: "model", durationMs: 25 };
  const calls = ["check_detail", "field_changes", "check_detail"];
  await mock(page, [finished()]);
  await page.route("**/api/runs/*/conversations", (route) =>
    route.fulfill({
      json:
        route.request().method() === "POST"
          ? { id: "conversation" }
          : [
              { id: "conversation", title: "Replay question", messages: 2 },
              { id: "another", title: "Earlier question", messages: 2 },
            ],
    }),
  );
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (value: string) =>
          sessionStorage.setItem("copied", value),
      },
    });
  });
  await page.route("**/api/conversations/*/ask/stream", (route) =>
    route.fulfill({
      contentType: "text/event-stream",
      body: `data: ${JSON.stringify({ type: "done", answer: { ...answer, toolCalls: calls.map((name) => ({ name, args: { hidden: "raw-argument" } })) } })}\n\n`,
    }),
  );
  await page.goto("https://redpoll.test/#ask");
  const chat = page.getByRole("region", { name: "Ask about this run" });
  await expect(chat).toBeVisible();
  const history = chat.getByRole("navigation", { name: "Conversations" });
  const current = history.getByRole("button", { name: /Replay question/ });
  const earlier = history.getByRole("button", { name: /Earlier question/ });
  const toggle = history.getByRole("button", {
    name: "Conversations",
    exact: true,
  });
  if (await toggle.isVisible()) {
    await expect(current).toBeHidden();
    await toggle.click();
    await expect(current).toBeVisible();
  } else {
    await expect(current).toBeVisible();
    const [rail, pane, first, second] = await Promise.all([
      history.boundingBox(),
      chat.locator(".chat-main").boundingBox(),
      current.boundingBox(),
      earlier.boundingBox(),
    ]);
    if (!rail || !pane || !first || !second)
      throw new Error("Conversation layout is missing");
    expect(rail.x + rail.width).toBeLessThanOrEqual(pane.x + 1);
    expect(first.y).toBeLessThan(second.y);
  }
  await expect(current).toHaveAttribute("aria-current", "true");
  await current.click();
  if (await toggle.isVisible()) await expect(current).toBeHidden();
  expect(
    await chat.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const panel = element.closest("#panel-ask")?.getBoundingClientRect();
      if (!panel) throw new Error("Ask panel is missing");
      return Math.abs(rect.left + rect.right - panel.left - panel.right);
    }),
  ).toBeLessThan(3);
  const runDetails = chat.locator("summary", { hasText: "Breaking change" });
  await runDetails.click();
  await expect(chat.getByText("Run ID", { exact: true })).toBeVisible();
  await expect(chat.locator(".chat-run-card strong")).toHaveText(
    "Breaking change",
  );
  await runDetails.click();
  const question = page.locator("#chat-question");
  await question.fill("Why did it fail?");
  await question.press("Shift+Enter");
  await expect(question).toHaveValue("Why did it fail?\n");
  await page.getByRole("button", { name: "Send question" }).click();
  const tools = page.getByRole("list", { name: "Tools used" });
  await expect(tools.getByRole("listitem")).toHaveCount(2);
  await expect(tools).toContainText("Check details ×2");
  await expect(tools).toContainText("Field changes");
  await expect(tools).not.toContainText(/check_detail|raw-argument/);
  await page.getByRole("button", { name: "Copy answer" }).click();
  await expect(page.getByText("Copied", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem("copied"))).toBe(
    text,
  );
  await page.route("**/api/conversations/*/messages", (route) =>
    route.fulfill({
      json: [
        { seq: 1, role: "user", text: "Why did it fail?" },
        { seq: 2, role: "analyst", answer, toolCalls: calls },
      ],
    }),
  );
  await page.reload();
  await expect(tools.getByRole("listitem")).toHaveCount(2);
  await expect(tools).toContainText("Check details ×2");
  await page.getByRole("button", { name: "Ask again" }).click();
  await expect(page.locator(".chat-message.user")).toHaveCount(2);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test("Agents shows live work and keeps workflow controls beside it", async ({
  page,
}) => {
  await mock(page, []);
  const actions: string[] = [];
  let active = true;
  const completed = finished();
  await page.route("**/api/agents", (route) =>
    route.fulfill({
      json: {
        runs: [
          {
            ...completed,
            status: active ? "Running" : completed.status,
            latest: {
              message: active
                ? "Replaying current provider response."
                : "Persisted the local issue receipt.",
            },
          },
        ],
        reviews: active
          ? [{ repo: "acme/store", pull: 17, stage: "Reading pull request" }]
          : [],
        queuedWebhooks: 1,
        writes: [
          {
            fingerprint: "comment:one",
            kind: "comment",
            state: "retry",
            repo: "acme/store",
            target: "pull/17",
            attempts: 1,
          },
        ],
      },
    }),
  );
  await page.route(`**/api/runs/${completed.id}`, (route) =>
    route.fulfill({ json: completed }),
  );
  await page.route("**/api/runtime", (route) =>
    route.fulfill({
      json: {
        mode: "offline",
        models: [],
        providers: [],
        workflow: { paused: false },
      },
    }),
  );
  await page.route("**/api/workflow", (route) => {
    const { action } = route.request().postDataJSON() as { action: string };
    actions.push(action);
    return route.fulfill({ json: { paused: action !== "resume", stopped: 0 } });
  });
  await page.goto("http://redpoll.test/#settings");
  const pause = page.getByRole("button", { name: "Pause workflow" });
  const resume = page.getByRole("button", { name: "Resume workflow" });
  const stop = page.getByRole("button", { name: "Stop workflow" });
  await expect(pause).toBeHidden();
  await page.getByRole("tab", { name: "Agents" }).click();
  const current = page.getByRole("region", { name: "In progress" });
  await expect(current).toContainText("Replaying current provider response.");
  await expect(current).toContainText("Reading pull request");
  await expect(
    page.getByRole("region", { name: "GitHub delivery" }),
  ).toContainText("Waiting to retry");
  await pause.click();
  await expect(page.getByRole("button", { name: "Run replay" })).toBeDisabled();
  await expect(page.locator("#workflow-status")).toContainText("paused");
  await resume.click();
  await expect(page.getByRole("button", { name: "Run replay" })).toBeEnabled();
  await stop.click();
  await expect(resume).toBeVisible();
  expect(actions).toEqual(["pause", "resume", "stop"]);
  active = false;
  await expect(current).toContainText("No replays or reviews in progress.");
  const recent = page.getByRole("region", { name: "Recent runs" });
  await expect(recent).toContainText("Persisted the local issue receipt.");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await recent.getByRole("button", { name: /Breaking change/ }).click();
  await expect(page.getByRole("tab", { name: /^Runs/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
});

test("Runs labels and filters repository reviews, webhook replays and standalone fixtures", async ({
  page,
}) => {
  const review = finished({ origin: "review", repo: "acme/checkout" });
  const webhook = finished({
    id: "33333333-3333-4333-8333-333333333333",
    trigger: { repo: "acme/store", event: "push", delivery: "test-delivery" },
  });
  const standalone = finished({ id: "44444444-4444-4444-8444-444444444444" });
  await mock(page, [review, webhook, standalone]);
  await page.goto("http://redpoll.test/#runs");
  const rows = page.locator("#history button");
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText("acme/checkout");
  await expect(rows.nth(1)).toContainText("acme/store · Fixture replay");
  await expect(rows.nth(2)).toContainText("Fixture · shipment");
  const filter = page.getByRole("combobox", { name: "Repository" });
  await filter.click();
  await page.getByRole("option", { name: "acme/store" }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("acme/store");
  await filter.click();
  await page.getByRole("option", { name: "Standalone fixtures" }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Fixture · shipment");
  await filter.click();
  await page.getByRole("option", { name: "All repositories" }).click();
  await expect(rows).toHaveCount(3);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test("watched repositories appear even when the recent history is all fixtures", async ({
  page,
}) => {
  const standalone = finished();
  const archived = finished({
    id: "33333333-3333-4333-8333-333333333333",
    origin: "review",
    repo: "acme/store",
  });
  await mock(page, [standalone]);
  await page.route("**/api/runtime", (route) =>
    route.fulfill({
      json: {
        mode: "offline",
        models: [],
        providers: [],
        watch: {
          repos: [
            { repo: "acme/store", consumers: [] },
            { repo: "acme/catalog", consumers: [] },
          ],
        },
      },
    }),
  );
  await page.route(/\/api\/runs\?repo=/, (route) => {
    const repo = new URL(route.request().url()).searchParams.get("repo");
    return route.fulfill({ json: repo === "acme/store" ? [archived] : [] });
  });
  await page.goto("http://redpoll.test/#runs");
  await expect(page.locator("#history button")).toHaveCount(1);
  const filter = page.getByRole("combobox", { name: "Repository" });
  await filter.click();
  await page.getByRole("option", { name: "acme/catalog" }).click();
  await expect(page.locator("#history")).toContainText(
    "No recorded runs for acme/catalog yet.",
  );
  await expect(page.locator("#report")).toBeHidden();
  await filter.click();
  await page.getByRole("option", { name: "acme/store" }).click();
  const archivedRun = page.locator("#history button");
  await expect(archivedRun).toHaveText(/Pull request review.*acme\/store/s);
  await archivedRun.click();
  await expect(page.locator("#report")).toBeVisible();
  await expect(page.locator("#revision")).toContainText("acme/store");
  await filter.click();
  await page.getByRole("option", { name: "All repositories" }).click();
  await expect(page.locator("#history button")).toHaveCount(1);
  await expect(page.locator("#history button")).toContainText("Fixture");
});
