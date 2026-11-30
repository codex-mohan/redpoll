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
    "REDPOLL_MODELS",
    "REDPOLL_CHAT_MODELS",
    "REDPOLL_MODEL_URL",
    "REDPOLL_MODEL",
    "REDPOLL_MODEL_TOKEN",
  ].find((key) => env[key]?.trim());
}
