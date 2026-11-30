import type { DatabaseSync } from "node:sqlite";
import type {
  WriteIntent,
  WriteOutcome,
  WriteSupervisor,
} from "./supervisor.ts";

export type Issue = { id: string; title: string; draft: string };
export type DeliveryResult =
  | { state: "delivered"; url: string; number: number; reused: boolean }
  | { state: "pending"; detail: string };

export type GitHubTarget = {
  repo: string;
  mode: "manual" | "auto";
};

export function githubConfig(
  env: NodeJS.ProcessEnv,
  appToken?: () => Promise<string>,
):
  | (GitHubTarget & { token: string })
  | (GitHubTarget & { appToken: () => Promise<string> })
  | undefined {
  // Blank values are common in .env and compose files; treat them as unset.
  const repo = env.REDPOLL_GITHUB_REPO?.trim() || undefined;
  const mode = env.REDPOLL_GITHUB_MODE?.trim() || "manual";
  const token = env.REDPOLL_GITHUB_TOKEN?.trim() || undefined;
  if (mode !== "manual" && mode !== "auto")
    throw new Error("GitHub mode must be manual or auto.");
  if (!repo && !token && !appToken && mode === "manual") return;
  if (
    !repo ||
    !/^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9_.-]+$/.test(repo) ||
    /\/(?:\.|\.\.)$/.test(repo) ||
    (!token && !appToken)
  ) {
    throw new Error(
      "Set REDPOLL_GITHUB_REPO to owner/repo with a token or a GitHub App.",
    );
  }
  if (appToken) return { repo: repo.toLowerCase(), mode, appToken };
  return { repo: repo.toLowerCase(), token: token as string, mode };
}

export function createGitHubDelivery(
  database: DatabaseSync,
  settings: NonNullable<ReturnType<typeof githubConfig>>,
  request: typeof fetch = fetch,
  supervisor?: WriteSupervisor,
) {
  const { repo } = settings;
  const resolveToken = async (): Promise<string> =>
    "token" in settings ? settings.token : settings.appToken();
  const headers = async (): Promise<Record<string, string>> => ({
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${await resolveToken()}`,
    "Content-Type": "application/json",
    "User-Agent": "redpoll",
    "X-GitHub-Api-Version": "2022-11-28",
  });
  database.exec(`
    CREATE TABLE IF NOT EXISTS github_deliveries (
      repo TEXT NOT NULL, issue TEXT NOT NULL, url TEXT, number INTEGER,
      PRIMARY KEY (repo, issue)
    );
  `);
  const select = database.prepare(
    "SELECT url, number FROM github_deliveries WHERE repo = ? AND issue = ?",
  );
  const reserve = database.prepare(
    "INSERT OR IGNORE INTO github_deliveries (repo, issue) VALUES (?, ?)",
  );
  const save = database.prepare(
    "UPDATE github_deliveries SET url = ?, number = ? WHERE repo = ? AND issue = ?",
  );
  const release = database.prepare(
    "DELETE FROM github_deliveries WHERE repo = ? AND issue = ? AND url IS NULL",
  );
  const queued = new Map<string, Promise<DeliveryResult>>();
  const endpoint = `https://api.github.com/repos/${repo}/issues`;
  const pending = (): DeliveryResult => ({
    state: "pending",
    detail:
      "GitHub may have accepted the issue. Run publish again to reconcile without a second create.",
  });
  const marker = (id: string) => `<!-- redpoll:${id} -->`;
  const draft = (issue: Issue) => ({
    repo,
    title: issue.title,
    body: `${issue.draft}\n\n${marker(issue.id)}`,
  });

  function receipt(value: unknown) {
    const entry = value as {
      number?: unknown;
      html_url?: unknown;
      pull_request?: unknown;
    };
    if (
      !entry ||
      entry.pull_request ||
      typeof entry.number !== "number" ||
      !Number.isSafeInteger(entry.number) ||
      entry.number <= 0 ||
      typeof entry.html_url !== "string" ||
      entry.html_url.toLowerCase() !==
        `https://github.com/${repo}/issues/${entry.number}`
    )
      return;
    return { url: entry.html_url, number: entry.number };
  }

  async function find(id: string, signal?: AbortSignal) {
    for (let page = 1; page <= 5; page++) {
      signal?.throwIfAborted();
      const auth = await headers();
      signal?.throwIfAborted();
      const timeout = AbortSignal.timeout(5000);
      const response = await request(
        `${endpoint}?state=all&per_page=100&page=${page}`,
        {
          headers: auth,
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
          redirect: "error",
        },
      );
      if (response.status !== 200)
        throw new Error(
          `GitHub issue lookup returned HTTP ${response.status}.`,
        );
      const entries: { body?: unknown }[] = await response.json();
      if (!Array.isArray(entries))
        throw new Error("GitHub returned an unexpected issue list.");
      for (const entry of entries) {
        if (
          entry &&
          typeof entry.body === "string" &&
          entry.body.includes(marker(id))
        ) {
          const matched = receipt(entry);
          if (matched) return matched;
        }
      }
      if (
        entries.length < 100 ||
        !/rel="next"/.test(response.headers.get("link") ?? "")
      )
        return;
    }
    throw new Error("GitHub issue lookup reached its 500-issue scan limit.");
  }

  async function deliver(issue: Issue): Promise<DeliveryResult> {
    const saved = select.get(repo, issue.id);
    if (typeof saved?.url === "string" && typeof saved.number === "number") {
      return {
        state: "delivered",
        url: saved.url,
        number: saved.number,
        reused: true,
      };
    }
    const existing = await find(issue.id);
    if (existing) {
      reserve.run(repo, issue.id);
      save.run(existing.url, existing.number, repo, issue.id);
      return { state: "delivered", ...existing, reused: true };
    }
    if (saved || reserve.run(repo, issue.id).changes === 0) return pending();

    let response: Response;
    try {
      const { title, body } = draft(issue);
      response = await request(endpoint, {
        method: "POST",
        headers: await headers(),
        body: JSON.stringify({ title, body }),
        signal: AbortSignal.timeout(8000),
        redirect: "error",
      });
    } catch {
      return pending();
    }
    if ([401, 403, 404, 410, 422, 429].includes(response.status)) {
      release.run(repo, issue.id);
      throw new Error(
        `GitHub rejected issue creation with HTTP ${response.status}.`,
      );
    }
    if (response.status !== 201) return pending();
    const created = receipt(await response.json().catch(() => null));
    if (!created) return pending();
    save.run(created.url, created.number, repo, issue.id);
    return { state: "delivered", ...created, reused: false };
  }

  async function deliverSupervised(
    issue: Issue,
    signal: AbortSignal,
  ): Promise<WriteOutcome> {
    const saved = select.get(repo, issue.id);
    if (typeof saved?.url === "string" && typeof saved.number === "number")
      return {
        outcome: "done",
        value: {
          url: saved.url,
          number: saved.number,
          reused: true,
        },
      };
    const existing = await find(issue.id, signal);
    if (existing) {
      reserve.run(repo, issue.id);
      save.run(existing.url, existing.number, repo, issue.id);
      return { outcome: "done", value: { ...existing, reused: true } };
    }
    // The marker lookup above is the reconciliation point. An empty page of
    // results means the earlier attempt never reached GitHub, so this attempt
    // posts again instead of waiting forever on its own reservation. An
    // accepted-but-unconfirmed write is found by its marker and reused.
    const auth = await headers();
    signal.throwIfAborted();
    reserve.run(repo, issue.id);
    let response: Response;
    try {
      const { title, body } = draft(issue);
      response = await request(endpoint, {
        method: "POST",
        headers: auth,
        body: JSON.stringify({ title, body }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
        redirect: "error",
      });
    } catch (error) {
      return {
        outcome: "retry",
        detail:
          error instanceof Error
            ? error.message
            : "Issue creation ended without a response.",
      };
    }
    if ([401, 403, 404, 410, 422, 429].includes(response.status)) {
      release.run(repo, issue.id);
      return {
        outcome: "terminal",
        detail: `GitHub rejected issue creation with HTTP ${response.status}.`,
      };
    }
    if (response.status !== 201)
      return {
        outcome: "retry",
        detail: `GitHub issue creation returned HTTP ${response.status}.`,
      };
    const created = receipt(await response.json().catch(() => null));
    if (!created)
      return {
        outcome: "retry",
        detail: "GitHub accepted issue creation but returned no receipt.",
      };
    save.run(created.url, created.number, repo, issue.id);
    return { outcome: "done", value: { ...created, reused: false } };
  }

  supervisor?.register("issue", ({ payload, signal }) =>
    deliverSupervised(payload as unknown as Issue, signal),
  );

  const intent = (issue: Issue): WriteIntent => ({
    kind: "issue",
    fingerprint: `issue:${repo}:${issue.id}`,
    repo,
    target: issue.id,
    payload: issue,
  });

  return {
    draft,
    intent,
    publish(issue: Issue) {
      if (supervisor) {
        return supervisor
          .enqueue({ ...intent(issue), force: true })
          .then((result) => {
            if (result.state === "done") {
              const value = result.value as
                | { url: string; number: number; reused: boolean }
                | undefined;
              if (!value?.url) return pending();
              return {
                state: "delivered" as const,
                url: value.url,
                number: value.number,
                reused: value.reused,
              };
            }
            if (result.state === "terminal")
              throw new Error(result.detail ?? "GitHub delivery failed.");
            return pending();
          });
      }
      const inFlight = queued.get(issue.id);
      if (inFlight) return inFlight;
      const result = deliver(issue).finally(() => queued.delete(issue.id));
      queued.set(issue.id, result);
      return result;
    },
  };
}
