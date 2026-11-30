import { code } from "@streamdown/code";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { useEffect, useRef, useState } from "react";
import { Streamdown } from "streamdown";
import "streamdown/styles.css";
import { ChatTools } from "./chat-tools.tsx";
import { repositoryOf, runScope } from "./metrics.ts";
import type { Run } from "./types.ts";

/**
 * Run analyst.
 *
 * A question box bound to one run. The answer is generated from that run's
 * evidence and the watched project. Conversations and their messages live
 * on the server, so they survive a reload and a new tab.
 */

type Answer = {
  answer: string;
  mode: "model" | "fallback" | "summary";
  model?: string;
  toolCalls?: string[];
  usage?: { input: number; output: number };
  durationMs: number;
  reason?: string;
};

type StreamAnswer = Omit<Answer, "toolCalls"> & {
  toolCalls?: { name: string }[];
};

type Message =
  | { id: string; role: "user"; text: string }
  | { id: string; role: "analyst"; answer: Answer; failed?: string };

type Conversation = {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messages: number;
};

const newId = () => crypto.randomUUID();

const plugins = { code };

// Streamdown's stylesheet is extracted by the bundle into runtime.css.
const streamdownStyles = document.createElement("link");
streamdownStyles.rel = "stylesheet";
streamdownStyles.href = "/runtime.css";
document.head.append(streamdownStyles);

function suggestions(run: Run): string[] {
  const failing = run.probes.find(
    (probe) => probe.after && !probe.after.passed,
  );
  const list = [
    failing
      ? `Why did the ${failing.name.toLowerCase()} fail?`
      : "What did this run prove?",
    "What changed between the two API versions?",
    run.issue?.reused
      ? "Why was the receipt reused?"
      : run.issue
        ? "What does the receipt say?"
        : "Why was no issue filed?",
  ];
  return list.slice(0, 3);
}

type Stored = {
  seq: number;
  role: "user" | "analyst";
  at: string;
  text?: string;
  answer?: Answer;
  toolCalls?: string[];
};

function toMessages(stored: Stored[]): Message[] {
  return stored.flatMap<Message>((entry) => {
    if (entry.role === "user" && typeof entry.text === "string")
      return [{ id: `s${entry.seq}`, role: "user", text: entry.text }];
    if (entry.role === "analyst" && entry.answer)
      return [
        {
          id: `s${entry.seq}`,
          role: "analyst",
          answer: {
            ...entry.answer,
            toolCalls: entry.toolCalls,
          },
        },
      ];
    return [];
  });
}

async function loadConversations(runId: string): Promise<Conversation[]> {
  try {
    const response = await fetch(`/api/runs/${runId}/conversations`);
    if (!response.ok) return [];
    const stored: unknown = await response.json();
    return Array.isArray(stored) ? (stored as Conversation[]) : [];
  } catch {
    return [];
  }
}

async function loadMessages(conversationId: string): Promise<Message[]> {
  try {
    const response = await fetch(
      `/api/conversations/${conversationId}/messages`,
    );
    if (!response.ok) return [];
    const stored: unknown = await response.json();
    return Array.isArray(stored) ? toMessages(stored as Stored[]) : [];
  } catch {
    return [];
  }
}

async function createConversation(
  runId: string,
  signal?: AbortSignal,
): Promise<Conversation> {
  const response = await fetch(`/api/runs/${runId}/conversations`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
    signal,
  });
  if (!response.ok) throw new Error("Could not start a conversation.");
  return (await response.json()) as Conversation;
}

function CopyMessage({ text, label }: { text: string; label: string }) {
  const [feedback, setFeedback] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setFeedback("Copied");
    } catch {
      setFeedback("Copy failed. Select the message to copy it.");
    }
  }
  return (
    <>
      <button type="button" aria-label={label} onClick={() => void copy()}>
        <svg
          aria-hidden="true"
          width="14"
          height="14"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
        >
          <path d="M6 5h7v9H6zM4 11H3V2h7v1" />
        </svg>
        Copy
      </button>
      <span className="chat-copy-status" role="status">
        {feedback}
      </span>
    </>
  );
}

export function ChatPanel({
  run,
  chatEnabled,
  scenario,
  watchedRepos,
}: {
  run: Run;
  chatEnabled: boolean;
  scenario: string;
  watchedRepos: string[];
}) {
  const reduce = useReducedMotion();
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [showHistory, setShowHistory] = useState(false);
  const [active, setActive] = useState<string>();
  const [thread, setThread] = useState<Message[]>([]);
  const [streaming, setStreaming] = useState<string | undefined>(undefined);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [limit, setLimit] = useState(false);
  const abort = useRef<AbortController | undefined>(undefined);
  const composer = useRef<HTMLTextAreaElement>(null);
  const historyToggle = useRef<HTMLButtonElement>(null);
  const scroller = useRef<HTMLDivElement | null>(null);
  const pinned = useRef(true);
  const load = useRef(0);
  const blocked = pending || limit || run.status === "Running";

  useEffect(() => {
    let live = true;
    const ticket = ++load.current;
    setConversations([]);
    setActive(undefined);
    setThread([]);
    void (async () => {
      const list = await loadConversations(run.id);
      if (!live || ticket !== load.current) return;
      setConversations(list);
      const latest = list[0];
      if (!latest) return;
      setActive(latest.id);
      const messages = await loadMessages(latest.id);
      if (live && ticket === load.current) setThread(messages);
    })();
    return () => {
      live = false;
    };
  }, [run.id]);

  // Re-pin the view when the thread grows. The values themselves are not read
  // here, only their change matters.
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll on append
  useEffect(() => {
    if (pinned.current && scroller.current)
      scroller.current.scrollTop = scroller.current.scrollHeight;
  }, [thread, pending]);

  async function openConversation(id: string) {
    if (showHistory) historyToggle.current?.focus();
    setShowHistory(false);
    if (pending || id === active) return;
    setActive(id);
    setThread([]);
    const ticket = ++load.current;
    const messages = await loadMessages(id);
    if (ticket === load.current) setThread(messages);
  }

  async function startConversation() {
    if (pending) return;
    setError(undefined);
    try {
      const created = await createConversation(run.id);
      load.current++;
      setConversations((current) => [created, ...current]);
      setActive(created.id);
      setThread([]);
      setShowHistory(false);
    } catch {
      setError(
        "Could not start a conversation. Check the runtime, then retry.",
      );
    }
  }

  async function ask(question: string) {
    const text = question.trim();
    if (!text || blocked) return;
    setError(undefined);
    setDraft("");
    setPending(true);
    pinned.current = true;
    load.current++;
    const controller = new AbortController();
    abort.current = controller;
    let questionSent = false;
    let replyId: string | undefined;
    try {
      let conversationId = active;
      if (!conversationId) {
        const created = await createConversation(run.id, controller.signal);
        setConversations((current) => [created, ...current]);
        setActive(created.id);
        conversationId = created.id;
      }
      setThread((current) => [...current, { id: newId(), role: "user", text }]);
      questionSent = true;
      const response = await fetch(
        `/api/conversations/${conversationId}/ask/stream`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ question: text }),
          signal: controller.signal,
        },
      );
      if (!response.ok || !response.body) {
        const body: unknown = await response.json().catch(() => null);
        const message =
          body && typeof body === "object" && "error" in body
            ? String(body.error)
            : "The analyst could not answer.";
        if (response.status === 429) setLimit(true);
        setThread((current) => [
          ...current,
          {
            id: newId(),
            role: "analyst",
            answer: { answer: "", mode: "fallback", durationMs: 0 },
            failed: message,
          },
        ]);
        return;
      }

      const id = newId();
      replyId = id;
      setStreaming(id);
      setThread((current) => [
        ...current,
        {
          id,
          role: "analyst",
          answer: { answer: "", mode: "model", durationMs: 0 },
        },
      ]);
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let live = "";
      let done: StreamAnswer | undefined;
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        buffer += decoder.decode(chunk.value, { stream: true });
        let boundary = buffer.indexOf("\n\n");
        while (boundary >= 0) {
          const frame = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          const payload = frame.startsWith("data: ") ? frame.slice(6) : frame;
          if (payload.trim()) {
            const event = JSON.parse(payload) as
              | { type: "text"; text: string }
              | { type: "done"; answer: StreamAnswer }
              | { type: "error"; message: string };
            if (event.type === "text") {
              live += event.text;
              setThread((current) =>
                current.map((message) =>
                  message.id === id && message.role === "analyst"
                    ? {
                        ...message,
                        answer: { ...message.answer, answer: live },
                      }
                    : message,
                ),
              );
            } else if (event.type === "done") {
              done = event.answer;
            } else {
              throw new Error(event.message);
            }
          }
          boundary = buffer.indexOf("\n\n");
        }
      }
      if (!done) throw new Error("The analyst stream ended early.");
      const answer: Answer = {
        ...done,
        answer: done.answer || live,
        toolCalls: done.toolCalls?.map(({ name }) => name),
      };
      setThread((current) =>
        current.map((message) =>
          message.id === id && message.role === "analyst"
            ? { ...message, answer }
            : message,
        ),
      );
      setConversations(await loadConversations(run.id));
    } catch (failure) {
      const failed =
        failure instanceof DOMException && failure.name === "AbortError"
          ? "Cancelled."
          : "The analyst could not finish the answer. Try again.";
      if (questionSent) {
        setThread((current) => [
          ...current.filter((message) => message.id !== replyId),
          {
            id: newId(),
            role: "analyst",
            answer: { answer: "", mode: "fallback", durationMs: 0 },
            failed,
          },
        ]);
      } else {
        setDraft(text);
        setError(failed);
      }
    } finally {
      abort.current = undefined;
      setStreaming(undefined);
      setPending(false);
    }
  }

  return (
    <section className="panel chat" aria-label="Ask about this run">
      <nav className="chat-rail" aria-label="Conversations">
        <div className="chat-rail-header">
          <h3>Conversations</h3>
          <button
            type="button"
            className="chat-history-toggle"
            ref={historyToggle}
            aria-expanded={showHistory}
            aria-controls="chat-history"
            onClick={() => setShowHistory(!showHistory)}
          >
            Conversations
          </button>
          <button
            type="button"
            className="chat-new"
            onClick={() => void startConversation()}
            disabled={pending}
          >
            <svg
              aria-hidden="true"
              width="14"
              height="14"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
            >
              <path d="M8 3v10M3 8h10" />
            </svg>
            New conversation
          </button>
        </div>
        <div id="chat-history" className="chat-history" data-open={showHistory}>
          {conversations.length ? (
            <ul>
              {conversations.map((conversation) => (
                <li key={conversation.id}>
                  <button
                    type="button"
                    className="chat-conversation"
                    aria-current={
                      conversation.id === active ? "true" : undefined
                    }
                    aria-label={`${conversation.title || "Untitled"}, ${conversation.messages} messages`}
                    onClick={() => void openConversation(conversation.id)}
                    disabled={pending}
                    title={conversation.title || "Untitled conversation"}
                  >
                    <span>{conversation.title || "Untitled"}</span>
                    <span className="chat-count">{conversation.messages}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p>No conversations for this run.</p>
          )}
        </div>
      </nav>
      <div className="chat-main">
        <div
          className="chat-thread"
          ref={scroller}
          role="log"
          aria-live="polite"
          aria-label="Conversation"
          onScroll={(event) => {
            const element = event.currentTarget;
            pinned.current =
              element.scrollHeight - element.scrollTop - element.clientHeight <
              24;
          }}
        >
          {thread.length === 0 && !pending && (
            <div className="chat-empty">
              {!chatEnabled && (
                <p className="muted">Answers use recorded replay evidence.</p>
              )}
              <ul className="chat-suggestions">
                {suggestions(run).map((question) => (
                  <li key={question}>
                    <button
                      type="button"
                      disabled={blocked}
                      onClick={() => void ask(question)}
                    >
                      {question}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <AnimatePresence initial={false}>
            {thread.map((message, index) => {
              const previous = thread[index - 1];
              const latestAnswer =
                message.role === "analyst" && index === thread.length - 1;
              const copyText =
                message.role === "user" ? message.text : message.answer.answer;
              const isStreaming = streaming === message.id;
              return (
                <motion.div
                  key={message.id}
                  className={`chat-message ${message.role}`}
                  initial={reduce ? false : { opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.22, ease: "easeOut" }}
                >
                  {message.role === "user" ? (
                    <p className="chat-prompt">{message.text}</p>
                  ) : message.failed ? (
                    <p className="chat-failed">{message.failed}</p>
                  ) : (
                    <>
                      <Streamdown
                        className="chat-markdown"
                        mode={isStreaming ? "streaming" : "static"}
                        isAnimating={isStreaming}
                        plugins={plugins}
                      >
                        {message.answer.answer}
                      </Streamdown>
                      {isStreaming && (
                        <span className="chat-caret" aria-hidden="true" />
                      )}
                      {!isStreaming && (
                        <p className="chat-meta">
                          {[
                            message.answer.mode === "model"
                              ? (message.answer.model ?? "model")
                              : message.answer.mode === "summary"
                                ? "recorded summary"
                                : "fallback",
                            `${message.answer.durationMs} ms`,
                            message.answer.usage
                              ? `${message.answer.usage.input} in / ${message.answer.usage.output} out`
                              : undefined,
                            message.answer.reason,
                          ]
                            .filter((entry): entry is string => Boolean(entry))
                            .join(" · ")}
                        </p>
                      )}
                      {message.answer.toolCalls?.length ? (
                        <ChatTools calls={message.answer.toolCalls} />
                      ) : null}
                    </>
                  )}
                  {!isStreaming && (copyText || latestAnswer) && (
                    <div className="chat-actions">
                      {copyText && (
                        <CopyMessage
                          text={copyText}
                          label={
                            message.role === "user"
                              ? "Copy question"
                              : "Copy answer"
                          }
                        />
                      )}
                      {message.role === "user" && (
                        <button
                          type="button"
                          disabled={blocked}
                          onClick={() => {
                            setDraft(message.text);
                            composer.current?.focus();
                          }}
                        >
                          Reuse question
                        </button>
                      )}
                      {latestAnswer && previous?.role === "user" && (
                        <button
                          type="button"
                          disabled={blocked}
                          onClick={() => void ask(previous.text)}
                        >
                          Ask again
                        </button>
                      )}
                    </div>
                  )}
                </motion.div>
              );
            })}
          </AnimatePresence>
          {pending && !streaming && (
            <div
              className="chat-message analyst chat-pending"
              aria-hidden="true"
            >
              <i />
              <i />
              <i />
            </div>
          )}
        </div>
        <form
          className="chat-input"
          onSubmit={(event) => {
            event.preventDefault();
            void ask(draft);
          }}
        >
          <label htmlFor="chat-question" className="sr-only">
            Question about this run
          </label>
          <span id="chat-shortcut" className="sr-only">
            Shift + Enter for a new line
          </span>
          <textarea
            ref={composer}
            id="chat-question"
            aria-describedby="chat-shortcut"
            value={draft}
            rows={2}
            maxLength={300}
            placeholder={
              limit
                ? "Question limit reached for this run."
                : "Ask about this run…"
            }
            disabled={blocked}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                !event.shiftKey &&
                !event.nativeEvent.isComposing
              ) {
                event.preventDefault();
                void ask(draft);
              } else if (event.key === "Escape") {
                abort.current?.abort();
              }
            }}
          />
          <div className="chat-compose-actions">
            <details className="chat-context">
              <summary
                title="Run details"
                aria-label={`${scenario} run details`}
              >
                {scenario}
              </summary>
              <div className="chat-run-card">
                <strong>{scenario}</strong>
                <dl>
                  <dt>Run ID</dt>
                  <dd>{run.id}</dd>
                  <dt>Verdict</dt>
                  <dd>{run.status}</dd>
                  <dt>{repositoryOf(run) ? "Repository" : "Source"}</dt>
                  <dd>{runScope(run)}</dd>
                  {watchedRepos.length > 0 && (
                    <>
                      <dt>Watching</dt>
                      <dd>{watchedRepos.join(", ")}</dd>
                    </>
                  )}
                </dl>
              </div>
            </details>
            {pending ? (
              <button
                className="chat-send chat-stop"
                type="button"
                onClick={() => abort.current?.abort()}
              >
                Stop
              </button>
            ) : (
              <button
                type="submit"
                className="primary chat-send"
                aria-label="Send question"
                disabled={!draft.trim() || blocked}
              >
                <svg
                  aria-hidden="true"
                  focusable="false"
                  viewBox="0 0 16 16"
                  width="16"
                  height="16"
                >
                  <path
                    d="M8 13.5V3M8 3 3.5 7.5M8 3l4.5 4.5"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="square"
                  />
                </svg>
                Send
              </button>
            )}
          </div>
        </form>
        {error && <p className="chat-error">{error}</p>}
        {run.status === "Running" && (
          <p className="chat-note muted">
            The analyst answers once the verdict is recorded.
          </p>
        )}
      </div>
    </section>
  );
}
