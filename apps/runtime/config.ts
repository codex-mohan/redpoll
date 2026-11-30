import { isScenario, type Scenario } from "../../fixtures/scenarios.ts";

/**
 * Hosted mode refuses credentials unless the operator opts in explicitly, so a
 * public endpoint cannot quietly spend model credits or write to a repository.
 */
export function credentialConflict(env: NodeJS.ProcessEnv, hosted: boolean) {
  if (!hosted) return;
  const allow = env.REDPOLL_ALLOW_CREDENTIALS?.trim() === "1";
  if (allow) return;
  return [
    "REDPOLL_GITHUB_TOKEN",
    "REDPOLL_GITHUB_REPO",
    "REDPOLL_REVIEW_TOKEN",
    "REDPOLL_WEBHOOK_SECRET",
    "REDPOLL_APP_ID",
    "REDPOLL_APP_PRIVATE_KEY",
    "REDPOLL_APP_PRIVATE_KEY_PATH",
    "REDPOLL_REVIEW_SCENARIO",
    "REDPOLL_MODELS",
    "REDPOLL_CHAT_MODELS",
    "REDPOLL_MODEL_URL",
    "REDPOLL_MODEL",
    "REDPOLL_MODEL_TOKEN",
  ].find((key) => env[key]?.trim());
}

/**
 * Pull request review spends a repository token and starts replays, so it is a
 * credentialed mode: refused on the public fixture like every other credential.
 */
export function reviewConfig(
  env: NodeJS.ProcessEnv,
  hosted: boolean,
  app = false,
): { token?: string; scenario: Scenario } | undefined {
  const token =
    env.REDPOLL_REVIEW_TOKEN?.trim() || env.REDPOLL_GITHUB_TOKEN?.trim();
  if ((!token && !app) || hosted) return;
  const scenario = env.REDPOLL_REVIEW_SCENARIO?.trim() || "removed";
  if (!isScenario(scenario))
    throw new Error("REDPOLL_REVIEW_SCENARIO must name a bundled scenario.");
  return { token: token || undefined, scenario };
}
