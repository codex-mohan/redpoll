import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { redact } from "../contracts/redact.ts";
import {
  affectedFiles,
  type CodeGraph,
  consumersTouched,
} from "../review/graph.ts";

/**
 * Pull request review: map the files a PR touches onto registered consumer
 * checks through the code graph, replay the affected operation, and keep one
 * comment per pull request updated in place.
 *
 * Everything is bounded: a known GitHub origin, a validated owner/repository,
 * at most three pages of files, five pages of comment scanning, per-request
 * timeouts and redirects refused.
 */

export type PullRef = { owner: string; repo: string; number: number };

export type PullFile = {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
};

export type Pull = {
  ref: PullRef;
  title: string;
  author: string;
  headSha: string;
  htmlUrl: string;
  files: PullFile[];
};

/**
 * The verdict comes from the repository's own declared checks
 * (`redpoll.profile.json`), replayed against the provider's previous and
 * current payloads. Redpoll supplies the provider and the transport; the
 * assertion belongs to the watched repository.
 */
export type ReviewEvidence = {
  profile: string;
  operation: string;
  status: string;
  changes: { removed: string[]; added: string[] };
  checks: Array<{
    name: string;
    previousField: string | null;
    currentField: string | null;
    before: boolean;
    after: boolean;
    confirmed: boolean;
  }>;
};

export type Issue = { id: string; title: string; draft: string };

export type ReviewOutcome =
  | {
      state: "commented" | "updated";
      url: string;
      commentUrl: string;
      checkUrl?: string;
      issueUrl?: string;
      verdict: string;
    }
  | { state: "skipped"; reason: string };

export type ReviewSettings = {
  token?: string;
  appToken?: (ref: PullRef) => Promise<string>;
};

export type ReviewMap = {
  pull: {
    ref: PullRef;
    title: string;
    author: string;
    headSha: string;
    files: number;
    changed: string[];
  };
  touched: Array<{
    file: string;
    hops: number;
    via: string;
    confidence: string;
  }>;
  affected: Array<{
    file: string;
    hops: number;
    via: string;
    confidence: string;
  }>;
};

const ownerPattern = /^[A-Za-z0-9][A-Za-z0-9-]*$/;
const repoPattern = /^[A-Za-z0-9_.-]+$/;

export function parsePullUrl(input: string): PullRef {
  const trimmed = input.trim();
  const url = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)\/?$/.exec(
    trimmed,
  );
  const shorthand = /^([^/]+)\/([^/#\s]+)#(\d+)$/.exec(trimmed);
  const match = url ?? shorthand;
  if (!match) throw new Error("Expected a github.com pull request URL.");
  const [, owner, rawRepo, rawNumber] = match;
  const repo = rawRepo.replace(/\.git$/, "");
  if (
    !ownerPattern.test(owner) ||
    !repoPattern.test(repo) ||
    /^\..*$/.test(repo)
  )
    throw new Error("The pull request is outside a valid repository path.");
  const number = Number(rawNumber);
  if (!Number.isSafeInteger(number) || number <= 0)
    throw new Error("The pull request number is invalid.");
  return { owner, repo, number };
}

export function reviewToken(env: NodeJS.ProcessEnv): string | undefined {
  return (
    env.REDPOLL_REVIEW_TOKEN?.trim() ||
    env.REDPOLL_GITHUB_TOKEN?.trim() ||
    undefined
  );
}

function parsePullFromUrl(url: string): PullRef {
  const match = /repos\/([^/]+)\/([^/]+)\//.exec(url);
  return {
    owner: match?.[1] ?? "",
    repo: match?.[2] ?? "",
    number: 0,
  };
}

const marker = (ref: PullRef) =>
  `<!-- redpoll:review:${ref.owner.toLowerCase()}/${ref.repo.toLowerCase()}#${ref.number} -->`;

const escapePipes = (value: string) => value.replaceAll("|", "\\|");

export function renderReview(
  pull: Pull,
  touched: Array<{
    file: string;
    hops: number;
    via: string;
    confidence: string;
  }>,
  evidence: ReviewEvidence,
): string {
  const verdict =
    evidence.status === "Break verified"
      ? "Break verified"
      : evidence.status === "No break"
        ? "No break"
        : evidence.status;
  const lines = [
    marker(pull.ref),
    `**Redpoll — ${verdict}** for \`${pull.ref.owner}/${pull.ref.repo}#${pull.ref.number}\` at \`${pull.headSha.slice(0, 7)}\`.`,
    "",
    `This pull request touches ${touched.length === 1 ? "a consumer check" : `${touched.length} consumer checks`}; Redpoll replayed ${evidence.checks.length === 1 ? "it" : "them"} against the previous and current provider.`,
    "",
    "| Consumer file | Relation | Confidence |",
    "| --- | --- | --- |",
    ...touched.map(
      ({ file, hops, via, confidence }) =>
        `| \`${escapePipes(file)}\` | ${hops === 0 ? "changed file" : `${hops} hop${hops === 1 ? "" : "s"}, \`${escapePipes(via)}\``} | ${confidence} |`,
    ),
  ];
  if (evidence.changes) {
    const { removed, added } = evidence.changes;
    if (removed.length || added.length)
      lines.push(
        "",
        `Provider change: ${removed.length ? `removed \`${removed.join("`, `")}\`` : "nothing removed"}${added.length ? `, added \`${added.join("`, `")}\`` : ""}.`,
      );
  }
  lines.push(
    "",
    "| Check | Reads | Previous provider | Current provider | Result |",
    "| --- | --- | --- | --- | --- |",
    ...evidence.checks.map(
      ({ name, previousField, currentField, before, after, confirmed }) =>
        `| ${escapePipes(name)} | \`${escapePipes(previousField ?? currentField ?? "none")}\` | ${before ? "pass" : "fail"} | ${after ? "pass" : "fail"} | ${confirmed ? "regression" : before && after ? "holds" : after ? "recovered" : "already failing"} |`,
    ),
  );
  lines.push(
    "",
    verdict === "Break verified"
      ? "A declared reader passed against the previous provider and fails against the current one. The evidence is reproducible from the profile."
      : "No declared reader regressed against the current provider payloads.",
    "",
    `<sub>Checks are declared by \`${escapePipes(evidence.profile)}\` for \`${escapePipes(evidence.operation)}\`. Redpoll replays them against the previous and current provider payloads; it does not review the diff for style.</sub>`,
  );
  const body = redact(lines.join("\n"));
  if (body.length <= 60_000) return body;
  const cut = body.lastIndexOf("\n", 59_800);
  return `${body.slice(0, cut > 0 ? cut : 59_800)}\n…truncated`;
}

export function renderIssue(
  pull: Pull,
  touched: Array<{
    file: string;
    hops: number;
    via: string;
    confidence: string;
  }>,
  evidence: ReviewEvidence,
): Issue {
  const regressed = evidence.checks.filter(({ confirmed }) => confirmed);
  const fields = regressed
    .map(({ previousField }) => previousField)
    .filter((field): field is string => Boolean(field));
  const title = `Restore ${fields.join(", ") || "the provider field"} read by ${evidence.profile}`;
  const draft = redact(
    [
      title,
      `Repository: ${pull.ref.owner}/${pull.ref.repo}`,
      `Pull request: ${pull.htmlUrl}`,
      `Operation: ${evidence.operation}`,
      `Declared profile: ${evidence.profile}`,
      `Head: ${pull.headSha}`,
      `Provider change: removed ${evidence.changes.removed.join(", ") || "nothing"}; added ${evidence.changes.added.join(", ") || "nothing"}`,
      ...evidence.checks.map(
        ({ name, previousField, currentField, before, after, confirmed }) =>
          `Check ${name}: reads ${previousField ?? currentField ?? "none"} · previous ${before ? "pass" : "fail"} · current ${after ? "pass" : "fail"}${confirmed ? " · CONFIRMED regression" : ""}`,
      ),
      `Mapping: ${touched.map(({ file, hops }) => `${file} (${hops} hop${hops === 1 ? "" : "s"})`).join(", ")}`,
      `Suggested migration: read ${evidence.changes.added[0] ?? "the replacement field"} with ${fields[0] ?? "the old field"} as a compatibility fallback.`,
    ].join("\n"),
  );
  const id = createHash("sha256")
    .update(
      JSON.stringify({
        repo: `${pull.ref.owner}/${pull.ref.repo}`,
        profile: evidence.profile,
        fields,
        head: pull.headSha,
        status: evidence.status,
      }),
    )
    .digest("hex")
    .slice(0, 16);
  return { id, title, draft };
}

export function createPullReviewer(options: {
  token?: string;
  appToken?: (ref: PullRef) => Promise<string>;
  database: DatabaseSync;
  request?: typeof fetch;
  graph?: CodeGraph | ((ref: PullRef) => CodeGraph | undefined);
  consumers: readonly string[] | ((ref: PullRef) => readonly string[]);
  scope?: (ref: PullRef) => boolean;
  replay: (ref: PullRef, signal: AbortSignal) => Promise<ReviewEvidence>;
  publishIssue?: (issue: Issue) => Promise<{
    state: "delivered" | "pending";
    url?: string;
    number?: number;
    reused?: boolean;
  }>;
  scenario: string;
}) {
  const request = options.request ?? fetch;
  const { database } = options;
  const resolveToken = async (ref: PullRef): Promise<string | undefined> =>
    options.token ?? (options.appToken ? options.appToken(ref) : undefined);
  const hasToken = () => Boolean(options.token || options.appToken);
  database.exec(`
    CREATE TABLE IF NOT EXISTS review_comments (
      repo TEXT NOT NULL,
      number INTEGER NOT NULL,
      comment_id INTEGER NOT NULL,
      url TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      PRIMARY KEY (repo, number)
    );
  `);
  const saved = database.prepare(
    "SELECT comment_id, url, fingerprint FROM review_comments WHERE repo = ? AND number = ?",
  );
  const record = database.prepare(
    "INSERT INTO review_comments (repo, number, comment_id, url, fingerprint) VALUES (?, ?, ?, ?, ?) ON CONFLICT (repo, number) DO UPDATE SET comment_id = excluded.comment_id, url = excluded.url, fingerprint = excluded.fingerprint",
  );
  const forget = database.prepare(
    "DELETE FROM review_comments WHERE repo = ? AND number = ?",
  );
  const inFlight = new Map<string, Promise<ReviewOutcome>>();
  const checkName = "redpoll/replay";
  const graphOf = (ref: PullRef) =>
    typeof options.graph === "function" ? options.graph(ref) : options.graph;
  const consumerList = (ref: PullRef) =>
    typeof options.consumers === "function"
      ? options.consumers(ref)
      : options.consumers;
  function guard(ref: PullRef) {
    if (!options.scope) return;
    if (!options.scope(ref))
      throw new Error(
        `This runtime does not watch ${ref.owner}/${ref.repo}. Add it on the Watched repositories panel.`,
      );
  }

  const headers = async (ref: PullRef): Promise<Record<string, string>> => {
    const token = await resolveToken(ref);
    return {
      Accept: "application/vnd.github+json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "redpoll",
      "Content-Type": "application/json",
    };
  };
  const api = (ref: PullRef, suffix: string) =>
    `https://api.github.com/repos/${ref.owner}/${ref.repo}${suffix}`;
  const call = async (url: string, init: RequestInit = {}, ref?: PullRef) =>
    request(url, {
      ...init,
      headers: {
        ...(await headers(ref ?? parsePullFromUrl(url))),
        ...(init.headers ?? {}),
      },
      redirect: "error",
      signal: init.signal ?? AbortSignal.timeout(8000),
    });

  async function getJSON<T>(url: string): Promise<T> {
    const response = await call(url);
    if (response.status !== 200)
      throw new Error(`GitHub returned HTTP ${response.status} for ${url}.`);
    return (await response.json()) as T;
  }

  async function fetchPull(ref: PullRef): Promise<Pull> {
    const pull = await getJSON<{
      title?: unknown;
      html_url?: unknown;
      head?: { sha?: unknown };
      user?: { login?: unknown };
      repository_url?: unknown;
    }>(api(ref, `/pulls/${ref.number}`));
    const expectedHtml = `https://github.com/${ref.owner}/${ref.repo}/pull/${ref.number}`;
    if (
      typeof pull.html_url !== "string" ||
      pull.html_url.toLowerCase() !== expectedHtml.toLowerCase() ||
      typeof pull.head?.sha !== "string" ||
      !/^[a-f\d]{40}$/i.test(pull.head.sha)
    )
      throw new Error("GitHub returned an unexpected pull request.");
    const files: PullFile[] = [];
    for (let page = 1; page <= 3; page++) {
      const entries = await getJSON<
        Array<{
          filename?: unknown;
          status?: unknown;
          additions?: unknown;
          deletions?: unknown;
        }>
      >(api(ref, `/pulls/${ref.number}/files?per_page=100&page=${page}`));
      if (!Array.isArray(entries))
        throw new Error("GitHub returned an unexpected file list.");
      for (const entry of entries) {
        if (typeof entry.filename !== "string") continue;
        if (files.length >= 300)
          throw new Error("This pull request changes more than 300 files.");
        files.push({
          filename: entry.filename,
          status: typeof entry.status === "string" ? entry.status : "modified",
          additions: typeof entry.additions === "number" ? entry.additions : 0,
          deletions: typeof entry.deletions === "number" ? entry.deletions : 0,
        });
      }
      if (entries.length < 100) break;
    }
    return {
      ref,
      title:
        typeof pull.title === "string"
          ? pull.title
          : `Pull request ${ref.number}`,
      author:
        typeof pull.user?.login === "string" ? pull.user.login : "unknown",
      headSha: pull.head.sha,
      htmlUrl: pull.html_url,
      files,
    };
  }

  async function findComment(ref: PullRef) {
    const wanted = marker(ref);
    for (let page = 1; page <= 5; page++) {
      const entries = await getJSON<
        Array<{ id?: unknown; body?: unknown; html_url?: unknown }>
      >(api(ref, `/issues/${ref.number}/comments?per_page=100&page=${page}`));
      if (!Array.isArray(entries))
        throw new Error("GitHub returned an unexpected comment list.");
      for (const entry of entries)
        if (
          typeof entry.id === "number" &&
          typeof entry.body === "string" &&
          entry.body.includes(wanted) &&
          typeof entry.html_url === "string"
        )
          return { id: entry.id, url: entry.html_url };
      if (entries.length < 100) return;
    }
    throw new Error("The review comment scan reached its limit.");
  }

  /** A completed check run on the head SHA, updated in place when one exists. */
  async function publishCheck(
    ref: PullRef,
    headSha: string,
    evidence: ReviewEvidence,
    body: string,
  ): Promise<string | undefined> {
    const conclusion =
      evidence.status === "Break verified"
        ? "failure"
        : evidence.status === "No break"
          ? "success"
          : "neutral";
    const output = {
      title:
        evidence.status === "Break verified"
          ? `${evidence.profile}: a declared reader regressed`
          : `${evidence.profile}: ${evidence.status.toLowerCase()}`,
      summary: body.replace(marker(ref), "").trim().slice(0, 60_000),
    };
    const existing = await call(
      api(
        ref,
        `/commits/${headSha}/check-runs?check_name=${encodeURIComponent(checkName)}&per_page=10`,
      ),
    ).catch(() => undefined);
    if (existing?.status === 200) {
      const listed = (await existing.json().catch(() => null)) as {
        check_runs?: Array<{ id?: unknown; html_url?: unknown }>;
      } | null;
      const found = listed?.check_runs?.find(
        (entry) => typeof entry.id === "number",
      );
      if (found && typeof found.id === "number") {
        const patched = await call(
          `https://api.github.com/repos/${ref.owner}/${ref.repo}/check-runs/${found.id}`,
          {
            method: "PATCH",
            body: JSON.stringify({ conclusion, output, status: "completed" }),
          },
        );
        if (patched.status === 200) {
          const updated = (await patched.json().catch(() => null)) as {
            html_url?: unknown;
          } | null;
          return typeof updated?.html_url === "string"
            ? updated.html_url
            : undefined;
        }
      }
    }
    const created = await call(api(ref, `/check-runs`), {
      method: "POST",
      body: JSON.stringify({
        name: checkName,
        head_sha: headSha,
        status: "completed",
        conclusion,
        output,
      }),
    });
    if (created.status !== 201) return;
    const receipt = (await created.json().catch(() => null)) as {
      html_url?: unknown;
    } | null;
    return typeof receipt?.html_url === "string" ? receipt.html_url : undefined;
  }

  async function upsertComment(
    ref: PullRef,
    body: string,
    fingerprint: string,
  ) {
    const existing = saved.get(
      `${ref.owner}/${ref.repo}`.toLowerCase(),
      ref.number,
    ) as { comment_id: number; url: string; fingerprint: string } | undefined;
    if (existing && existing.fingerprint === fingerprint)
      return {
        state: "updated" as const,
        url: `https://github.com/${ref.owner}/${ref.repo}/pull/${ref.number}`,
        commentUrl: existing.url,
      };
    const remote = existing ?? (await findComment(ref));
    if (remote) {
      const response = await call(
        `https://api.github.com/repos/${ref.owner}/${ref.repo}/issues/comments/${"id" in remote ? remote.id : remote.comment_id}`,
        { method: "PATCH", body: JSON.stringify({ body }) },
      );
      if (response.status !== 200)
        throw new Error(
          `GitHub rejected the review update with HTTP ${response.status}.`,
        );
      record.run(
        `${ref.owner}/${ref.repo}`.toLowerCase(),
        ref.number,
        "id" in remote ? remote.id : remote.comment_id,
        remote.url,
        fingerprint,
      );
      return {
        state: "updated" as const,
        url: `https://github.com/${ref.owner}/${ref.repo}/pull/${ref.number}`,
        commentUrl: remote.url,
      };
    }
    const response = await call(api(ref, `/issues/${ref.number}/comments`), {
      method: "POST",
      body: JSON.stringify({ body }),
    });
    if (response.status !== 201) {
      forget.run(`${ref.owner}/${ref.repo}`.toLowerCase(), ref.number);
      throw new Error(
        `GitHub rejected the review comment with HTTP ${response.status}.`,
      );
    }
    const created = (await response.json()) as {
      id?: unknown;
      html_url?: unknown;
    };
    if (
      typeof created.id !== "number" ||
      typeof created.html_url !== "string"
    ) {
      forget.run(`${ref.owner}/${ref.repo}`.toLowerCase(), ref.number);
      throw new Error("GitHub returned an unexpected comment receipt.");
    }
    record.run(
      `${ref.owner}/${ref.repo}`.toLowerCase(),
      ref.number,
      created.id,
      created.html_url,
      fingerprint,
    );
    return {
      state: "commented" as const,
      url: `https://github.com/${ref.owner}/${ref.repo}/pull/${ref.number}`,
      commentUrl: created.html_url,
    };
  }

  function mapPull(pull: Pull): ReviewMap {
    const changed = pull.files.map(({ filename }) => filename);
    const touched = consumersTouched(
      graphOf(pull.ref),
      changed,
      consumerList(pull.ref),
    ).map(({ file, hops, via, confidence }) => ({
      file,
      hops,
      via,
      confidence,
    }));
    const affected = affectedFiles(graphOf(pull.ref), changed)
      .filter(({ file }) => !touched.some((entry) => entry.file === file))
      .map(({ file, hops, via, confidence }) => ({
        file,
        hops,
        via,
        confidence,
      }));
    return {
      pull: {
        ref: pull.ref,
        title: pull.title,
        author: pull.author,
        headSha: pull.headSha,
        files: pull.files.length,
        changed,
      },
      touched,
      affected,
    };
  }

  async function map(ref: PullRef): Promise<ReviewMap> {
    guard(ref);
    return mapPull(await fetchPull(ref));
  }

  async function review(ref: PullRef): Promise<ReviewOutcome> {
    guard(ref);
    if (!hasToken())
      throw new Error(
        "REDPOLL_REVIEW_TOKEN or a GitHub App is required to comment.",
      );
    const pull = await fetchPull(ref);
    const { touched, affected } = mapPull(pull);
    if (!touched.length)
      return {
        state: "skipped",
        reason: affected.length
          ? `No registered consumer is affected; ${affected.length} dependent files changed.`
          : "No registered consumer or dependent file changed.",
      };
    const evidence = await options.replay(ref, AbortSignal.timeout(45_000));
    const body = renderReview(pull, touched, evidence);
    const fingerprint = createHash("sha256")
      .update(JSON.stringify({ headSha: pull.headSha, evidence, touched }))
      .digest("hex");
    const result = await upsertComment(ref, body, fingerprint);
    const checkUrl = await publishCheck(
      ref,
      pull.headSha,
      evidence,
      body,
    ).catch(() => undefined);
    let issueUrl: string | undefined;
    if (evidence.status === "Break verified" && options.publishIssue) {
      const issue = renderIssue(pull, touched, evidence);
      const delivery = await options.publishIssue(issue).catch((error) => {
        console.warn(
          `redpoll: issue delivery failed: ${error instanceof Error ? error.message : String(error)}`,
        );
        return undefined;
      });
      issueUrl = delivery?.url;
    }
    return { ...result, verdict: evidence.status, checkUrl, issueUrl };
  }

  return {
    fetchPull,
    map,
    review(ref: PullRef) {
      const key = `${ref.owner}/${ref.repo}#${ref.number}`.toLowerCase();
      const inFlightReview = inFlight.get(key);
      if (inFlightReview) return inFlightReview;
      const pending = review(ref).finally(() => inFlight.delete(key));
      inFlight.set(key, pending);
      return pending;
    },
    scenario: options.scenario,
  };
}
