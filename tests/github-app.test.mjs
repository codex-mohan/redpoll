import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import {
  createAppClient,
  readAppAuth,
  signAppJwt,
} from "../packages/github/app.ts";

const { privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs1", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});
const auth = { appId: "424242", installationId: 7, privateKey };

const decode = (segment) =>
  JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));

test("the app JWT is a signed RS256 token for the app id", () => {
  const jwt = signAppJwt(auth, Date.parse("2026-11-30T12:00:00Z"));
  const [header, payload, signature] = jwt.split(".");
  assert.equal(decode(header).alg, "RS256");
  assert.equal(decode(payload).iss, "424242");
  const lifetime = decode(payload).exp - decode(payload).iat;
  assert.ok(lifetime > 540 && lifetime < 660, `lifetime ${lifetime}`);
  assert.ok(signature.length > 200);
});

test("configuration is validated before any request", () => {
  assert.equal(readAppAuth({}), undefined);
  assert.throws(
    () => readAppAuth({ REDPOLL_APP_ID: "abc", REDPOLL_APP_PRIVATE_KEY: "x" }),
    /numeric/,
  );
  assert.throws(
    () => readAppAuth({ REDPOLL_APP_ID: "1" }),
    /REDPOLL_APP_PRIVATE_KEY/,
  );
  assert.throws(
    () =>
      readAppAuth({
        REDPOLL_APP_ID: "1",
        REDPOLL_APP_PRIVATE_KEY: "not-a-key",
      }),
    /PRIVATE KEY/,
  );
  const parsed = readAppAuth({
    REDPOLL_APP_ID: "1",
    REDPOLL_APP_INSTALLATION_ID: "9",
    REDPOLL_APP_PRIVATE_KEY: privateKey,
  });
  assert.equal(parsed.appId, "1");
  assert.equal(parsed.installationId, 9);
  assert.match(parsed.privateKey, /^-----BEGIN RSA PRIVATE KEY-----/);
  assert.match(parsed.privateKey, /-----END RSA PRIVATE KEY-----$/);
});

test("an installation token is minted once and reused until it nears expiry", async () => {
  const calls = [];
  const request = async (url, init = {}) => {
    calls.push(`${init.method ?? "GET"} ${new URL(url).pathname}`);
    if (url.endsWith("/access_tokens"))
      return new Response(
        JSON.stringify({
          token: "ghs_test",
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
        }),
        { status: 201 },
      );
    if (url.endsWith("/installation/repositories"))
      return new Response(
        JSON.stringify({
          repositories: [{ full_name: "codex-mohan/redpoll" }],
        }),
        { status: 200 },
      );
    return new Response("{}", { status: 404 });
  };
  const client = createAppClient(auth, request);
  const first = await client.tokenForRepo("codex-mohan", "redpoll");
  assert.equal(first.token, "ghs_test");
  assert.deepEqual(first.repositories, ["codex-mohan/redpoll"]);
  const second = await client.tokenForRepo("codex-mohan", "redpoll");
  assert.equal(second.token, "ghs_test");
  assert.equal(
    calls.filter((call) => call.endsWith("/access_tokens")).length,
    1,
    "the token is cached",
  );
});

test("a repository outside the installation is refused before use", async () => {
  const request = async (url) => {
    if (url.endsWith("/access_tokens"))
      return new Response(
        JSON.stringify({
          token: "ghs_test",
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
        }),
        { status: 201 },
      );
    return new Response(
      JSON.stringify({ repositories: [{ full_name: "codex-mohan/redpoll" }] }),
      { status: 200 },
    );
  };
  const client = createAppClient(auth, request);
  await assert.rejects(
    () => client.tokenForRepo("someone", "else"),
    /does not include someone\/else/,
  );
});

test("a repository without the app installed is reported, not guessed", async () => {
  const client = createAppClient(
    { ...auth, installationId: undefined },
    async () =>
      new Response(JSON.stringify({ message: "Not Found" }), { status: 404 }),
  );
  await assert.rejects(
    () => client.tokenForRepo("codex-mohan", "redpoll"),
    /not installed/,
  );
});
