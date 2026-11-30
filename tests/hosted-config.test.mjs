import assert from "node:assert/strict";
import { test } from "node:test";
import { credentialConflict } from "../apps/runtime/config.ts";

test("hosted mode refuses credentials unless explicitly allowed", () => {
  assert.equal(
    credentialConflict({ REDPOLL_MODELS: "openai/x" }, false),
    undefined,
  );
  assert.equal(
    credentialConflict({ REDPOLL_MODELS: "openai/x" }, true),
    "REDPOLL_MODELS",
  );
  assert.equal(
    credentialConflict({ REDPOLL_CHAT_MODELS: "openai/x" }, true),
    "REDPOLL_CHAT_MODELS",
  );
  assert.equal(
    credentialConflict(
      { REDPOLL_GITHUB_TOKEN: "t", REDPOLL_MODELS: "x/y" },
      true,
    ),
    "REDPOLL_GITHUB_TOKEN",
  );
  assert.equal(
    credentialConflict(
      { REDPOLL_MODELS: "openai/x", REDPOLL_ALLOW_CREDENTIALS: "1" },
      true,
    ),
    undefined,
  );
  assert.equal(
    credentialConflict(
      { REDPOLL_MODELS: "   ", REDPOLL_CHAT_MODELS: "" },
      true,
    ),
    undefined,
  );
});
