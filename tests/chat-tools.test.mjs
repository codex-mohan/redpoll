import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createReplay } from "../apps/runtime/replay.ts";
import { createChatTools } from "../packages/planner/chat.ts";
import { createRepoReader } from "../packages/planner/repo.ts";

const run = JSON.parse(readFileSync("traces/breaking.json", "utf8"));

function project(root) {
  return {
    mode: "mastra",
    models: ["openrouter/anthropic/claude-haiku-5.5"],
    schedule: null,
    runs: [
      {
        id: run.id,
        scenario: "removed",
        status: "Break verified",
        at: "2026-11-30T09:00:00.000Z",
        issueId: "0f0f0f0f0f0f0f0f",
      },
      {
        id: "second",
        scenario: "handled",
        status: "No break",
        at: "2026-11-30T09:05:00.000Z",
      },
    ],
    repos: [
      {
        repo: "acme/checkout",
        checkout: root,
        checkoutPresent: true,
        consumers: ["src/consumer.ts"],
        profile: "redpoll.profile.json",
        profilePresent: true,
        nodes: 12,
        edges: 20,
        checks: [
          { name: "legacy reader", fields: ["state"], equals: "in_transit" },
        ],
      },
    ],
  };
}

function checkout() {
  const root = mkdtempSync(join(tmpdir(), "redpoll-chat-"));
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(
    join(root, "src", "consumer.ts"),
    "const reads = payload.state;\n",
  );
  return root;
}

test("project tools report the watch and the run history", async () => {
  const root = checkout();
  const tools = createChatTools(
    run,
    project(root),
    createRepoReader(() => [{ repo: "acme/checkout", root }]),
  );

  const overview = await tools.tools.project_overview.execute({});
  assert.equal(overview.mode, "mastra");
  assert.equal(overview.repositories, 1);
  assert.deepEqual(overview.byStatus, { "Break verified": 1, "No break": 1 });

  const recent = await tools.tools.recent_runs.execute({ limit: 1 });
  assert.equal(recent.runs.length, 1);
  assert.equal(recent.runs[0].id, run.id);

  const repos = await tools.tools.watched_repos.execute({});
  assert.equal(repos.repos[0].repo, "acme/checkout");
  assert.equal(repos.repos[0].profilePresent, true);

  const declared = await tools.tools.declared_checks.execute({
    repo: "acme/checkout",
  });
  assert.equal(declared.declared, true);
  assert.deepEqual(declared.checks[0].fields, ["state"]);

  const read = await tools.tools.read_repo_file.execute({
    repo: "acme/checkout",
    path: "src/consumer.ts",
  });
  assert.match(read.text, /payload\.state/);

  const listed = await tools.tools.list_repo_files.execute({
    repo: "acme/checkout",
  });
  assert.deepEqual(
    listed.entries.map(({ name }) => name),
    ["src"],
  );

  const found = await tools.tools.search_repo.execute({
    repo: "acme/checkout",
    query: "payload",
  });
  assert.equal(found.matches.length, 1);

  assert.deepEqual(
    tools.takeCalls().map(({ name }) => name),
    [
      "project_overview",
      "recent_runs",
      "watched_repos",
      "declared_checks",
      "read_repo_file",
      "list_repo_files",
      "search_repo",
    ],
  );
});

test("the tool budget stops runaway calls", async () => {
  const root = checkout();
  const tools = createChatTools(
    run,
    project(root),
    createRepoReader(() => [{ repo: "acme/checkout", root }]),
  );
  for (let index = 0; index < 14; index++)
    await tools.tools.project_overview.execute({});
  await assert.rejects(
    () => tools.tools.project_overview.execute({}),
    /budget exhausted/i,
  );
});

test("chat messages persist per run and stay bounded", () => {
  const db = new DatabaseSync(":memory:");
  const replay = createReplay(db, "http://127.0.0.1:1");
  replay.appendChat(run.id, "user", { text: "why did it fail?" });
  replay.appendChat(run.id, "analyst", {
    answer: { answer: "state was removed", mode: "model", durationMs: 12 },
    toolCalls: ["check_detail"],
  });
  const messages = replay.chat(run.id);
  assert.equal(messages.length, 2);
  assert.equal(messages[0].text, "why did it fail?");
  assert.equal(messages[1].answer.answer, "state was removed");
  assert.deepEqual(messages[1].toolCalls, ["check_detail"]);
  assert.deepEqual(replay.chat("other-run"), []);

  for (let index = 0; index < 45; index++)
    replay.appendChat(run.id, "user", { text: `question ${index}` });
  const bounded = replay.chat(run.id);
  assert.equal(bounded.length, 40);
  assert.equal(bounded.at(-1).text, "question 44");
});
