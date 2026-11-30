import { createSign } from "node:crypto";
import { readFileSync } from "node:fs";

/**
 * GitHub App authentication.
 *
 * No long-lived token in a config file: the app proves itself with a short
 * RS256 JWT (10 minutes), exchanges it for an installation token (one hour),
 * and caches that token until shortly before it expires. Installation tokens
 * are scoped to the repositories the operator selected when installing, so the
 * blast radius is what the org admin approved in the UI.
 */

export type AppAuth = {
  appId: string;
  installationId?: number;
  privateKey: string;
};

export type InstallationToken = {
  token: string;
  expiresAt: number;
  repositories: string[];
};

const api = "https://api.github.com";
const jwtLifetime = 9 * 60;
const refreshBefore = 5 * 60;

export function readAppAuth(env: NodeJS.ProcessEnv): AppAuth | undefined {
  const appId = env.REDPOLL_APP_ID?.trim();
  if (!appId) return;
  if (!/^\d+$/.test(appId))
    throw new Error("REDPOLL_APP_ID must be the numeric app id.");
  const inline = env.REDPOLL_APP_PRIVATE_KEY?.trim();
  const path = env.REDPOLL_APP_PRIVATE_KEY_PATH?.trim();
  const privateKey = inline
    ? inline.replaceAll("\\n", "\n")
    : path
      ? readFileSync(path, "utf8")
      : undefined;
  if (!privateKey?.includes("PRIVATE KEY-----"))
    throw new Error(
      "Set REDPOLL_APP_PRIVATE_KEY (inline, \\n escaped) or REDPOLL_APP_PRIVATE_KEY_PATH; the value must contain a PRIVATE KEY PEM block.",
    );
  const raw = env.REDPOLL_APP_INSTALLATION_ID?.trim();
  if (raw && !/^\d+$/.test(raw))
    throw new Error("REDPOLL_APP_INSTALLATION_ID must be numeric.");
  return {
    appId,
    installationId: raw ? Number(raw) : undefined,
    privateKey,
  };
}

function base64url(value: string | Buffer): string {
  return Buffer.from(value)
    .toString("base64")
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

export function signAppJwt(auth: AppAuth, now = Date.now()): string {
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64url(
    JSON.stringify({
      iat: Math.floor(now / 1000) - 60,
      exp: Math.floor(now / 1000) + jwtLifetime,
      iss: auth.appId,
    }),
  );
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${payload}`);
  signer.end();
  const signature = signer.sign(auth.privateKey);
  return `${header}.${payload}.${base64url(signature)}`;
}

export function createAppClient(auth: AppAuth, request: typeof fetch = fetch) {
  let cached: (InstallationToken & { installationId: number }) | undefined;
  const headers = (value: string) => ({
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${value}`,
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "redpoll",
    "Content-Type": "application/json",
  });

  async function app<T>(path: string, init: RequestInit = {}): Promise<T> {
    const response = await request(`${api}${path}`, {
      ...init,
      headers: headers(signAppJwt(auth)),
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
    if (response.status !== 200)
      throw new Error(
        `GitHub App request ${path} returned ${response.status}.`,
      );
    return (await response.json()) as T;
  }

  async function installationFor(owner: string, repo: string): Promise<number> {
    const listing = await app<
      Array<{ id: number; account?: { login?: string } }>
    >("/installation/repositories?per_page=1").catch(() => undefined);
    void listing;
    const found = await app<{ id: number; account?: { login?: string } }>(
      `/repos/${owner}/${repo}/installation`,
    ).catch(() => undefined);
    if (!found)
      throw new Error(`The app is not installed on ${owner}/${repo}.`);
    return found.id;
  }

  async function mint(installationId: number): Promise<InstallationToken> {
    const response = await request(
      `${api}/app/installations/${installationId}/access_tokens`,
      {
        method: "POST",
        headers: headers(signAppJwt(auth)),
        redirect: "error",
        signal: AbortSignal.timeout(8000),
      },
    );
    if (response.status !== 201)
      throw new Error(
        `GitHub refused an installation token with ${response.status}.`,
      );
    const body = (await response.json()) as {
      token?: unknown;
      expires_at?: unknown;
    };
    if (typeof body.token !== "string" || typeof body.expires_at !== "string")
      throw new Error("GitHub returned an unexpected installation token.");
    const repositories = await app<{
      repositories?: Array<{ full_name?: string }>;
    }>(`/installation/repositories`)
      .then((value: { repositories?: Array<{ full_name?: string }> }) =>
        (value.repositories ?? [])
          .map(({ full_name }) => full_name)
          .filter((name): name is string => typeof name === "string"),
      )
      .catch(() => [] as string[]);
    return {
      token: body.token,
      expiresAt: Date.parse(body.expires_at),
      repositories,
    };
  }

  /** Token for one installation, refreshed shortly before it expires. */
  async function tokenForInstallation(id: number): Promise<InstallationToken> {
    if (
      cached &&
      cached.installationId === id &&
      cached.expiresAt - Date.now() > refreshBefore * 1000
    )
      return cached;
    const fresh = await mint(id);
    cached = { ...fresh, installationId: id };
    return fresh;
  }

  async function tokenForRepo(
    owner: string,
    repo: string,
  ): Promise<InstallationToken> {
    const id = auth.installationId ?? (await installationFor(owner, repo));
    const token = await tokenForInstallation(id);
    if (
      token.repositories.length &&
      !token.repositories.some(
        (name) => name.toLowerCase() === `${owner}/${repo}`.toLowerCase(),
      )
    )
      throw new Error(`The installation does not include ${owner}/${repo}.`);
    return token;
  }

  return {
    appId: auth.appId,
    tokenForRepo,
    tokenForInstallation,
    async repositories(): Promise<string[]> {
      if (!auth.installationId) return [];
      return (await tokenForInstallation(auth.installationId)).repositories;
    },
  };
}
