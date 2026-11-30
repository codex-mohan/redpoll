import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import type { FullConfig } from "@playwright/test";

export default async function setup(config: FullConfig) {
  const origin = new URL(config.projects[0].use.baseURL ?? "");
  const workDir = resolve(".redpoll");
  mkdirSync(workDir, { recursive: true });
  const data = mkdtempSync(join(workDir, "browser-"));
  const child = spawn(process.execPath, ["apps/runtime/server.ts"], {
    env: {
      ...process.env,
      REDPOLL_PORT: origin.port,
      REDPOLL_PUBLIC_ORIGIN: origin.origin,
      REDPOLL_DATA_DIR: data,
      REDPOLL_GITHUB_REPO: "",
      REDPOLL_GITHUB_TOKEN: "",
      REDPOLL_MODELS: "",
      REDPOLL_MODEL: "",
      REDPOLL_MODEL_URL: "",
      REDPOLL_MODEL_TOKEN: "",
      REDPOLL_SCHEDULE_CRON: "",
      REDPOLL_SCHEDULE_SCENARIO: "",
      REDPOLL_TOOLS: "",
      REDPOLL_CHAT: "",
      REDPOLL_CHAT_MODELS: "",
    },
    stdio: ["ignore", "pipe", "inherit"],
    windowsHide: true,
  });
  const closed = once(child, "close");
  const cleanup = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed.catch(() => {});
    rmSync(data, { force: true, recursive: true, maxRetries: 3 });
  };
  try {
    const [message] = await Promise.race([
      once(child.stdout, "data", { signal: AbortSignal.timeout(10_000) }),
      closed.then(([code]) => {
        throw new Error(`Redpoll runtime exited with status ${code}.`);
      }),
    ]);
    if (!String(message).includes(origin.origin)) {
      throw new Error("Redpoll runtime did not report the expected origin.");
    }
  } catch (error) {
    await cleanup();
    throw error;
  }
  return cleanup;
}
