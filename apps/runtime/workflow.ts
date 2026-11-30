import { Mastra } from "@mastra/core/mastra";
import { createStep, createWorkflow } from "@mastra/core/workflows";
import { z } from "zod";
import { isScenario, type Scenario } from "../../fixtures/scenarios.ts";
import type { createReplay, Run } from "./replay.ts";

/**
 * Unattended trigger.
 *
 * A Mastra workflow owns the schedule. The same workflow is callable directly,
 * so a manual run, an HTTP release event and a cron fire all reach the replay
 * engine through one codepath. Declaring `schedule` on the workflow registers
 * it with Mastra's in-process scheduler; `startWorkers()` starts the tick loop
 * on this long-lived process.
 */

const scenarioSchema = z.enum([
  "removed",
  "handled",
  "delayed",
  "baseline",
  "unavailable",
]);

function settled(replay: ReturnType<typeof createReplay>, id: string) {
  return new Promise<Run>((resolve, reject) => {
    let unsubscribe = () => {};
    const check = (run: Run) => {
      if (run.status !== "Running" && !run.publishing) {
        unsubscribe();
        resolve(run);
      }
    };
    unsubscribe = replay.subscribe(id, check);
    const current = replay.get(id);
    if (!current) {
      unsubscribe();
      reject(new Error(`Replay ${id} disappeared.`));
      return;
    }
    check(current);
  });
}

export function replayWorkflow(
  replay: ReturnType<typeof createReplay>,
  schedule?: { cron: string; scenario: Scenario },
  paused: () => boolean = () => false,
) {
  const step = createStep({
    id: "replay-provider-release",
    inputSchema: z.object({
      scenario: scenarioSchema,
      origin: z.enum(["event", "schedule", "manual"]).default("manual"),
    }),
    outputSchema: z.object({
      runId: z.string().optional(),
      status: z.string(),
      issueId: z.string().optional(),
    }),
    execute: async ({ inputData, abortSignal }) => {
      if (paused()) return { status: "Paused" };
      if (!isScenario(inputData.scenario))
        throw new Error("Unknown provider scenario.");
      const started = replay.start(
        inputData.scenario,
        undefined,
        inputData.origin,
      );
      if (!started) throw new Error("Replay capacity exceeded.");
      const stopOnAbort = () => replay.stop(started.id);
      abortSignal?.addEventListener("abort", stopOnAbort, { once: true });
      try {
        const finished = await settled(replay, started.id);
        return {
          runId: finished.id,
          status: finished.status,
          issueId: finished.issue?.id,
        };
      } finally {
        abortSignal?.removeEventListener("abort", stopOnAbort);
      }
    },
  });

  return createWorkflow({
    id: "redpoll-provider-watch",
    inputSchema: z.object({
      scenario: scenarioSchema,
      origin: z.enum(["event", "schedule", "manual"]).default("manual"),
    }),
    outputSchema: z.object({
      runId: z.string().optional(),
      status: z.string(),
      issueId: z.string().optional(),
    }),
    ...(schedule
      ? {
          schedule: {
            cron: schedule.cron,
            inputData: {
              scenario: schedule.scenario,
              origin: "schedule" as const,
            },
          },
        }
      : {}),
  })
    .then(step)
    .commit();
}

export function cronSchedule(env: NodeJS.ProcessEnv) {
  const cron = env.REDPOLL_SCHEDULE_CRON?.trim();
  if (!cron) return;
  if (cron.split(/\s+/).length < 5 || cron.split(/\s+/).length > 7)
    throw new Error(
      "REDPOLL_SCHEDULE_CRON must be a 5-, 6- or 7-part cron expression.",
    );
  const scenario = env.REDPOLL_SCHEDULE_SCENARIO?.trim() || "removed";
  if (!isScenario(scenario))
    throw new Error(
      "REDPOLL_SCHEDULE_SCENARIO must be one of removed, handled, delayed, baseline or unavailable.",
    );
  return { cron, scenario };
}

export async function startTriggers(
  replay: ReturnType<typeof createReplay>,
  schedule?: { cron: string; scenario: Scenario },
  paused?: () => boolean,
) {
  const workflow = replayWorkflow(replay, schedule, paused);
  const mastra = new Mastra({ workflows: { providerWatch: workflow } });
  await mastra.startWorkers();
  return {
    workflow,
    async close() {
      await mastra.stopWorkers();
    },
  };
}
