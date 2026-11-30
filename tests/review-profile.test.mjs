import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createProvider } from "../fixtures/provider.ts";
import {
  checkProfile,
  parseDeclaredProfile,
  profileTargets,
} from "../packages/contracts/profile.ts";

const declared = parseDeclaredProfile(
  JSON.parse(readFileSync("redpoll.profile.json", "utf8")),
);

async function withProvider(run) {
  const provider = createProvider();
  await new Promise((ready) => provider.listen(0, "127.0.0.1", ready));
  try {
    return await run(`http://127.0.0.1:${provider.address().port}`);
  } finally {
    provider.close();
  }
}

test("the declared profile breaks on the removed release and holds on handled", () =>
  withProvider(async (base) => {
    const removed = await checkProfile(
      { ...declared, ...profileTargets(base, "removed") },
      AbortSignal.timeout(5000),
    );
    assert.equal(removed.status, "Break verified");
    assert.deepEqual(
      removed.checks.map(({ name, before, after, confirmed }) => ({
        name,
        before,
        after,
        confirmed,
      })),
      [
        {
          name: "legacy shipment reader",
          before: true,
          after: false,
          confirmed: true,
        },
        {
          name: "compatibility reader",
          before: true,
          after: true,
          confirmed: false,
        },
      ],
    );

    const handled = await checkProfile(
      { ...declared, ...profileTargets(base, "handled") },
      AbortSignal.timeout(5000),
    );
    assert.equal(handled.status, "No break");

    const unavailable = await checkProfile(
      { ...declared, ...profileTargets(base, "unavailable") },
      AbortSignal.timeout(5000),
    ).catch((error) => error);
    assert.ok(unavailable instanceof Error, "a 503 provider is not a verdict");
  }));

test("a profile without checks is rejected before any request", () => {
  assert.throws(
    () => parseDeclaredProfile({ name: "x", operation: "/a" }),
    /checks/,
  );
  assert.throws(
    () =>
      parseDeclaredProfile({
        name: "x",
        operation: "/a",
        checks: [{ name: "a", fields: [], equals: 1 }],
      }),
    /Check 1/,
  );
  assert.throws(
    () =>
      parseDeclaredProfile({
        name: "x",
        operation: "/a",
        checks: [
          { name: "same", fields: ["a"], equals: 1 },
          { name: "same", fields: ["b"], equals: 2 },
        ],
      }),
    /unique/,
  );
});
