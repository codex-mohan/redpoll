import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { createProvider } from "../../fixtures/provider.ts";
import { isScenario, scenarios } from "../../fixtures/scenarios.ts";
import {
  checkProfile,
  compareProfile,
  loadProfile,
} from "../../packages/contracts/profile.ts";
import type { DeliveryResult } from "../../packages/github/delivery.ts";
import type { Run } from "../runtime/replay.ts";

const help = `Redpoll · Replay provider changes against the same consumer expectations

  pnpm redpoll scenarios                    List bundled provider scenarios
  pnpm redpoll fixture                      Start the standalone provider for examples
  pnpm redpoll run [scenario] [--json]       Run a scenario and wait for its verdict
  pnpm redpoll runs [--json]                 List recent runs
  pnpm redpoll inspect [id] [--json]        Show the latest run or one by ID
  pnpm redpoll stop [id]                     Cancel the latest active run or one by ID
  pnpm redpoll publish <id> [--apply]       Preview or send a verified GitHub issue
  pnpm redpoll plan <profile> [--json]      Validate an integration profile offline
  pnpm redpoll check <profile> [--json]     Check two provider versions
  pnpm redpoll watch <profile> [--every 30] Recheck after a field-set change
  pnpm redpoll repo [owner/name]            Show or set the watched repository
  pnpm redpoll review <pull-url> [--dry]    Map a pull request; comment when broken
  pnpm redpoll mcp                          Serve the runtime to a coding agent over MCP

Runtime commands use 127.0.0.1:4173. Start the server with pnpm demo.
REDPOLL_PORT changes the port for the server and CLI.
Check and run exit 0 for a pass, 1 for a verified break, and 2 otherwise.`;

const aliases: Record<string, string> = {
  break: "removed",
  pass: "handled",
  slow: "delayed",
};

const printJson = (value: unknown) =>
  console.log(JSON.stringify(value, null, 2));

function exitFor(status: string) {
  return status === "No break" ? 0 : status === "Break verified" ? 1 : 2;
}

async function runtime<T>(
  path: string,
  method = "GET",
  content?: unknown,
): Promise<T> {
  const port = Number(process.env.REDPOLL_PORT ?? 4173);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error("REDPOLL_PORT must be a valid TCP port.");
  let response: Response;
  try {
    response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      signal: AbortSignal.timeout(
        path.endsWith("/publish")
          ? 35000
          : path === "/api/review"
            ? 100000
            : path === "/api/watch/index"
              ? 300000
              : 6000,
      ),
      redirect: "error",
      ...(method === "POST"
        ? {
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(content ?? {}),
          }
        : {}),
    });
  } catch {
    throw new Error(
      `Runtime unavailable at 127.0.0.1:${port}. Start it with pnpm demo.`,
    );
  }
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
  return data as T;
}

function showRun(run: Run, verbose: boolean) {
  const result = (passed?: boolean) =>
    passed === undefined ? "—" : passed ? "PASS" : "FAIL";
  console.log(`${run.status} · ${run.scenario} · ${run.id}`);
  if (run.changes) {
    console.log(
      `Removed: ${run.changes.removed.join(", ") || "—"} · Added: ${run.changes.added.join(", ") || "—"}`,
    );
  }
  for (const probe of run.probes) {
    console.log(
      `  ${result(probe.before?.passed)} → ${result(probe.after?.passed)}  ${probe.name}`,
    );
    if (verbose) console.log(`    ${probe.source}`);
  }
  if (run.issue)
    console.log(
      `Issue ${run.issue.id}${run.issue.reused ? " (existing)" : ""} · ${run.issue.title}`,
    );
  if (run.delivery)
    console.log(
      run.delivery.state === "delivered"
        ? run.delivery.url
        : run.delivery.detail,
    );
  if (verbose) {
    for (const event of run.events)
      console.log(`${event.at}  ${event.message}`);
  }
}

function showCheck(
  report: Awaited<ReturnType<typeof checkProfile>>,
  json: boolean,
  line = false,
) {
  if (json) {
    if (line) console.log(JSON.stringify(report));
    else printJson(report);
    return;
  }
  console.log(`${report.status} · ${report.name} · GET ${report.operation}`);
  console.log(
    `Removed: ${report.changes.removed.join(", ") || "—"} · Added: ${report.changes.added.join(", ") || "—"}`,
  );
  for (const check of report.checks) {
    console.log(
      `  ${check.before ? "PASS" : "FAIL"} → ${check.after ? "PASS" : "FAIL"}  ${check.name}${check.confirmed ? " · confirmed" : ""}`,
    );
  }
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
      every: { type: "string" },
      apply: { type: "boolean" },
      dry: { type: "boolean" },
      checkout: { type: "string" },
      consumers: { type: "string" },
    },
  });
  const [command, argument, extra] = positionals;
  if (values.help || !command || command === "help") {
    console.log(help);
    return 0;
  }
  if (
    extra ||
    (values.every !== undefined && command !== "watch") ||
    (values.apply && command !== "publish") ||
    (values.dry && command !== "review") ||
    (values.checkout !== undefined && command !== "repo") ||
    (values.consumers !== undefined && command !== "repo")
  )
    throw new Error("Unexpected argument. See --help.");
  if (command === "fixture") {
    if (argument || values.json) throw new Error("fixture takes no arguments.");
    const port = Number(process.env.REDPOLL_FIXTURE_PORT ?? 4180);
    if (!Number.isInteger(port) || port < 1 || port > 65535)
      throw new Error("REDPOLL_FIXTURE_PORT must be a valid TCP port.");
    const provider = createProvider();
    await new Promise<void>((ready, fail) =>
      provider.once("error", fail).listen(port, "127.0.0.1", ready),
    );
    console.log(`Redpoll fixture http://127.0.0.1:${port}`);
    return 0;
  }
  if (command === "scenarios" || command === "runs") {
    if (argument) throw new Error(`${command} takes no positional arguments.`);
    if (command === "scenarios") {
      if (values.json) printJson(scenarios);
      else {
        for (const [id, label] of Object.entries(scenarios))
          console.log(`${id.padEnd(13)}${label}`);
        console.log("Shortcuts: break, pass, slow.");
      }
    } else {
      const runs = await runtime<Run[]>("/api/runs");
      if (values.json) printJson(runs);
      else if (!runs.length)
        console.log("No runs yet. Start one with pnpm redpoll run.");
      else
        for (const run of runs)
          console.log(`${run.id}  ${run.status.padEnd(15)}${run.scenario}`);
    }
    return 0;
  }
  if (command === "run") {
    const scenario =
      argument && Object.hasOwn(aliases, argument)
        ? aliases[argument]
        : (argument ?? "removed");
    if (!isScenario(scenario))
      throw new Error(
        `Unknown scenario: ${scenario}. See pnpm redpoll scenarios.`,
      );
    let run = await runtime<Run>("/api/provider/release", "POST", { scenario });
    const end = Date.now() + 60_000;
    while ((run.status === "Running" || run.publishing) && Date.now() < end) {
      await sleep(100);
      run = await runtime<Run>(`/api/runs/${run.id}`);
    }
    if (values.json) printJson(run);
    else showRun(run, false);
    return exitFor(run.status);
  }
  if (command === "inspect" || command === "stop" || command === "publish") {
    let id: string | undefined = argument;
    if (!id && command !== "publish") {
      const runs = await runtime<Run[]>("/api/runs");
      id =
        command === "inspect"
          ? runs[0]?.id
          : runs.find((run) => run.status === "Running")?.id;
      if (!id)
        throw new Error(
          command === "inspect"
            ? "No runs yet. Start one with pnpm redpoll run."
            : "No active run to stop.",
        );
    }
    if (!id || !/^[0-9a-f-]{36}$/.test(id))
      throw new Error(
        `${command} requires a valid run ID from pnpm redpoll runs.`,
      );
    if (command === "publish") {
      if (!values.apply) {
        const draft = await runtime<{
          repo: string;
          title: string;
          body: string;
        }>(`/api/runs/${id}/github-draft`);
        if (values.json) printJson(draft);
        else console.log(`GitHub draft for ${draft.repo}\n\n${draft.body}`);
        return 0;
      }
      const result = await runtime<DeliveryResult>(
        `/api/runs/${id}/publish`,
        "POST",
      );
      if (values.json) printJson(result);
      else
        console.log(result.state === "delivered" ? result.url : result.detail);
      return result.state === "delivered" ? 0 : 2;
    }
    if (command === "stop") {
      await runtime(`/api/runs/${id}/stop`, "POST");
      if (values.json) printJson({ id, requested: true });
      else console.log(`Cancellation requested for ${id}.`);
    } else {
      const run = await runtime<Run>(`/api/runs/${id}`);
      if (values.json) printJson(run);
      else showRun(run, true);
    }
    return 0;
  }
  if (command === "mcp") {
    if (argument) throw new Error("mcp takes no positional arguments.");
    const { serve } = await import("../mcp/server.ts");
    await serve(process.stdin, process.stdout);
    return 0;
  }
  if (command === "repo") {
    type Watch = {
      repo: string | null;
      consumers: string[];
      checkout: string | null;
      checkoutPresent: boolean;
      nodes: number;
      edges: number;
      graphPath: string;
      graphPresent: boolean;
      graphify: boolean;
    };
    const state = argument
      ? await runtime<Watch>("/api/watch", "POST", {
          repo: argument,
          checkout: values.checkout,
          consumers: values.consumers
            ?.split(",")
            .map((entry) => entry.trim())
            .filter(Boolean),
        })
      : await runtime<Watch>("/api/watch");
    if (values.json) printJson(state);
    else if (!state.repo) console.log("No repository under watch.");
    else {
      console.log(`Watching ${state.repo} · ${state.checkout}`);
      console.log(
        `  consumers: ${state.consumers.join(", ") || "none"} · graph: ${state.graphPresent ? `${state.nodes} nodes, ${state.edges} edges` : "not indexed"}${state.graphify ? "" : " · graphify not installed"}`,
      );
    }
    return 0;
  }
  if (command === "review") {
    if (!argument) throw new Error("Provide a github.com pull request URL.");
    const result = await runtime<
      | {
          state: "commented" | "updated";
          url: string;
          commentUrl: string;
          verdict: string;
        }
      | { state: "skipped"; reason: string }
      | {
          pull: { title: string; files: number; headSha: string };
          touched: Array<{ file: string; hops: number; via: string }>;
          affected: Array<{ file: string; hops: number }>;
        }
    >("/api/review", "POST", { url: argument, dry: values.dry });
    if (values.json) printJson(result);
    else if ("verdict" in result)
      console.log(
        `${result.verdict} · ${result.url}\n${result.state} comment · ${result.commentUrl}`,
      );
    else if ("reason" in result) console.log(`Skipped · ${result.reason}`);
    else {
      console.log(`${result.pull.title} · ${result.pull.files} files`);
      for (const entry of result.touched)
        console.log(
          `  consumer ${entry.file} · ${entry.hops} hops · ${entry.via}`,
        );
      for (const entry of result.affected)
        console.log(`  affected ${entry.file} · ${entry.hops} hops`);
      if (!result.touched.length)
        console.log("  no registered consumer touched");
    }
    return "verdict" in result && result.verdict === "Break verified" ? 1 : 0;
  }
  if (command !== "plan" && command !== "check" && command !== "watch")
    throw new Error(`Unknown command: ${command}. See --help.`);
  if (!argument) throw new Error(`${command} requires a profile JSON file.`);
  const profile = await loadProfile(argument);
  if (command === "plan") {
    if (values.json) printJson(profile);
    else {
      console.log(`${profile.name} · GET ${profile.operation}`);
      for (const [label, target] of [
        ["Previous", profile.previous],
        ["Current", profile.current],
      ] as const) {
        console.log(
          `  ${label} spec: ${target.spec}\n  ${label} request: ${target.request}`,
        );
      }
      for (const check of profile.checks)
        console.log(
          `  Check: ${check.name} · first present of [${check.fields.join(", ")}] · expect ${JSON.stringify(check.equals)}`,
        );
    }
    return 0;
  }
  if (command === "check") {
    const report = await checkProfile(profile, AbortSignal.timeout(9000));
    showCheck(report, Boolean(values.json));
    return exitFor(report.status);
  }
  const interval = Number(values.every ?? 30);
  if (!Number.isInteger(interval) || interval < 10 || interval > 3600)
    throw new Error("--every must be an integer from 10 to 3600 seconds.");
  const controller = new AbortController();
  process.once("SIGINT", () => controller.abort());
  process.once("SIGTERM", () => controller.abort());
  let last: string | undefined;
  while (!controller.signal.aborted) {
    try {
      const snapshot = await compareProfile(profile, controller.signal);
      if (snapshot.signature !== last) {
        const report = await checkProfile(profile, controller.signal, snapshot);
        showCheck(report, Boolean(values.json), true);
        last = snapshot.signature;
      }
    } catch (error) {
      if (!controller.signal.aborted)
        console.error(`redpoll watch: ${(error as Error).message}`);
    }
    await sleep(interval * 1000, undefined, {
      signal: controller.signal,
    }).catch(() => {});
  }
  return 0;
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(`redpoll: ${(error as Error).message}`);
  process.exitCode = 2;
}
