/**
 * Reloadable development runner.
 *
 * One esbuild watcher rebuilds the browser bundle; browser rebuilds and
 * runtime-source changes restart the runtime on the same port. The browser
 * page reconnects to the development reload stream, which only exists on a
 * loopback runtime, and reloads after the rebuilt runtime is listening.
 */
import { spawn } from "node:child_process";
import { watch } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { context } from "esbuild";

const port = Number(process.env.REDPOLL_DEV_PORT ?? 4188);
const data = process.env.REDPOLL_DEV_DATA ?? ".redpoll-ui-review";
const origin = `http://127.0.0.1:${port}`;
let child;
let generation = Date.now();
let restartTimer;
let restarting = false;
let stopping = false;
let booted = false;

async function ready(timeout = 15_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${origin}/healthz`);
      if (response.ok) return;
    } catch {
      /* runtime is still starting */
    }
    await delay(100);
  }
  throw new Error(`Runtime did not answer on ${origin}.`);
}

function startRuntime() {
  child = spawn(
    process.execPath,
    ["--env-file-if-exists=.env", "apps/runtime/server.ts"],
    {
      env: {
        ...process.env,
        REDPOLL_PORT: String(port),
        REDPOLL_DATA_DIR: data,
        REDPOLL_DEV_RELOAD: "1",
        REDPOLL_DEV_GENERATION: String(generation),
        REDPOLL_PUBLIC_ORIGIN: "",
      },
      stdio: ["ignore", "pipe", "inherit"],
      windowsHide: true,
    },
  );
  child.stdout?.on("data", (chunk) => process.stdout.write(chunk));
}

async function stopRuntime() {
  if (!child || child.exitCode !== null) return;
  const closed = new Promise((resolve) => child.once("close", resolve));
  child.kill();
  const exited = await Promise.race([
    closed.then(() => true),
    delay(2000).then(() => false),
  ]);
  if (!exited) child.kill("SIGKILL");
  await closed;
  child = undefined;
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      await fetch(`${origin}/healthz`, { signal: AbortSignal.timeout(200) });
    } catch {
      return;
    }
    await delay(100);
  }
  throw new Error("Previous runtime still holds the development port.");
}

async function restart() {
  if (restarting || stopping) return;
  restarting = true;
  try {
    booted = false;
    await stopRuntime();
    generation = Date.now();
    startRuntime();
    await ready();
    booted = true;
    console.log(`redpoll dev: rebuilt, runtime ready at ${origin}`);
  } finally {
    restarting = false;
  }
}

function scheduleRestart() {
  if (stopping || !booted) return;
  if (restartTimer) clearTimeout(restartTimer);
  restartTimer = setTimeout(() => {
    restartTimer = undefined;
    void restart().catch((error) => {
      console.error(`redpoll dev: ${error.message}`);
    });
  }, 180);
}

const watcher = await context({
  entryPoints: ["apps/web/runtime.tsx"],
  bundle: true,
  format: "iife",
  jsx: "automatic",
  minify: true,
  outfile: "apps/web/dist/runtime.js",
  logLevel: "warning",
  plugins: [
    {
      name: "redpoll-restart",
      setup(build) {
        build.onEnd((result) => {
          if (!result.errors.length) scheduleRestart();
        });
      },
    },
  ],
});

await watcher.rebuild();
await watcher.watch();

for (const directory of ["apps/runtime", "packages", "fixtures"]) {
  watch(directory, { recursive: true }, (_event, file) => {
    if (file && !/\.(?:ts|tsx|json)$/.test(String(file))) return;
    scheduleRestart();
  });
}
// The runtime reads these into memory at boot; esbuild does not rebuild them.
for (const file of [
  "apps/web/index.html",
  "apps/web/console.css",
  "apps/web/favicon.svg",
])
  watch(file, () => scheduleRestart());

startRuntime();
await ready();
booted = true;
console.log(`redpoll dev: watching browser and runtime sources`);
console.log(`redpoll dev: open ${origin}`);

async function shutdown() {
  if (stopping) return;
  stopping = true;
  clearTimeout(restartTimer);
  await watcher.dispose();
  await stopRuntime();
  process.exit(0);
}

process.once("SIGINT", () => void shutdown());
process.once("SIGTERM", () => void shutdown());
