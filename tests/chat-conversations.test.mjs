import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { createReplay } from "../apps/runtime/replay.ts";

const run = JSON.parse(readFileSync("traces/breaking.json", "utf8"));
const other = "11111111-2222-3333-4444-555555555555";

function replayOf(db = new DatabaseSync(":memory:")) {
  return { db, replay: createReplay(db, "http://127.0.0.1:1") };
}

test("conversations belong to a run and count their messages", () => {
  const { replay } = replayOf();
  const conversation = replay.createConversation(run.id, "  Receipts  ");
  assert.equal(conversation.title, "Receipts");
  assert.equal(conversation.messages, 0);

  replay.appendMessage(conversation.id, "user", { text: "why?" });
  replay.appendMessage(conversation.id, "analyst", {
    answer: { answer: "state was removed", mode: "summary", durationMs: 1 },
    toolCalls: ["check_detail"],
  });

  const listed = replay.conversations(run.id);
  assert.equal(listed.length, 1);
  assert.equal(listed[0].id, conversation.id);
  assert.equal(listed[0].messages, 2);
  assert.deepEqual(replay.conversations(other), []);
  assert.equal(replay.conversationLatest(other), undefined);
});

test("messages stay scoped to their conversation", () => {
  const { replay } = replayOf();
  const first = replay.createConversation(run.id, "First");
  const second = replay.createConversation(run.id, "Second");
  replay.appendMessage(first.id, "user", { text: "first question" });
  replay.appendMessage(second.id, "user", { text: "second question" });

  assert.deepEqual(
    replay.messages(first.id).map(({ text }) => text),
    ["first question"],
  );
  assert.deepEqual(
    replay.messages(second.id).map(({ text }) => text),
    ["second question"],
  );
  assert.deepEqual(
    replay.chat(run.id).map(({ text }) => text),
    ["second question"],
  );
});

test("conversations order by the latest message", async () => {
  const { replay } = replayOf();
  const first = replay.createConversation(run.id, "First");
  const second = replay.createConversation(run.id, "Second");
  await sleep(10);
  replay.appendMessage(first.id, "user", { text: "bump" });
  assert.deepEqual(
    replay.conversations(run.id).map(({ id }) => id),
    [first.id, second.id],
  );
  assert.equal(replay.conversationLatest(run.id)?.id, first.id);
});

test("an untitled conversation takes the first question as its title", () => {
  const { replay } = replayOf();
  const conversation = replay.createConversation(run.id);
  const long =
    "Why did the legacy shipment check fail after the provider removed state from the payload?";
  replay.appendMessage(conversation.id, "user", { text: `  ${long}  ` });
  assert.equal(replay.conversation(conversation.id)?.title, long.slice(0, 60));

  replay.appendMessage(conversation.id, "user", { text: "a later question" });
  assert.equal(replay.conversation(conversation.id)?.title, long.slice(0, 60));
});

test("the legacy per-run table migrates into one conversation per run", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE chat_messages (
      run_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      role TEXT NOT NULL,
      body TEXT NOT NULL,
      at TEXT NOT NULL,
      PRIMARY KEY (run_id, seq)
    );
  `);
  const insert = db.prepare(
    "INSERT INTO chat_messages (run_id, seq, role, body, at) VALUES (?, ?, ?, ?, ?)",
  );
  insert.run(
    run.id,
    1,
    "user",
    JSON.stringify({ text: "why did it fail?" }),
    "2026-01-01T00:00:00.000Z",
  );
  insert.run(
    run.id,
    2,
    "analyst",
    JSON.stringify({
      answer: { answer: "state was removed", mode: "model", durationMs: 12 },
      toolCalls: ["check_detail"],
    }),
    "2026-01-01T00:00:01.000Z",
  );
  insert.run(
    other,
    1,
    "user",
    JSON.stringify({ text: "other run" }),
    "2026-01-02T00:00:00.000Z",
  );

  const replay = createReplay(db, "http://127.0.0.1:1");
  const conversations = replay.conversations(run.id);
  assert.equal(conversations.length, 1);
  assert.equal(conversations[0].title, `Run ${run.id.slice(0, 8)}`);
  assert.equal(conversations[0].messages, 2);
  assert.equal(conversations[0].createdAt, "2026-01-01T00:00:00.000Z");
  assert.equal(conversations[0].updatedAt, "2026-01-01T00:00:01.000Z");

  const messages = replay.chat(run.id);
  assert.equal(messages.length, 2);
  assert.equal(messages[0].text, "why did it fail?");
  assert.equal(messages[1].answer.answer, "state was removed");
  assert.deepEqual(messages[1].toolCalls, ["check_detail"]);

  assert.equal(replay.conversations(other).length, 1);
  assert.deepEqual(
    replay.chat(other).map(({ text }) => text),
    ["other run"],
  );

  const columns = db
    .prepare("PRAGMA table_info(chat_messages)")
    .all()
    .map(({ name }) => name);
  assert.ok(columns.includes("conversation_id"));
  assert.ok(!columns.includes("run_id"));
});
