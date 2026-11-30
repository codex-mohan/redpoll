import { code } from "@streamdown/code";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { useEffect, useRef, useState } from "react";
import { Streamdown } from "streamdown";
import "streamdown/styles.css";
import type { Run } from "./types.ts";

/**
 * Run analyst.
 *
 * A question box bound to one run. The answer is generated from that run's
 * evidence only, and the tools the model used are shown as chips so the reader
 * can check it instead of trusting it. Conversations and their messages live
 * on the server, so they survive a reload and a new tab.
 */

type Answer = {
  answer: string;
  mode: "model" | "fallback" | "summary";
  model?: string;
  toolCalls?: Cite[];
  usage?: { input: number; output: number };
  durationMs: number;
  reason?: string;
};

type Cite = { name: string; id: string };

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
            toolCalls: (entry.toolCalls ?? []).map((name, index) => ({
              name,
              id: `${name}-${index}`,
            })),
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

async function createConversation(runId: string): Promise<Conversation> {
  const response = await fetch(`/api/runs/${runId}/conversations`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  if (!response.ok) throw new Error("Could not start a conversation.");
  return (await response.json()) as Conversation;
}

export function ChatPanel({
  run,
  chatEnabled,
}: {
  run: Run;
  chatEnabled: boolean;
}) {
  const reduce = useReducedMotion();
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [active, setActive] = useState<string>();
  const [thread, setThread] = useState<Message[]>([]);
  const [streaming, setStreaming] = useState<string | undefined>(undefined);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [limit, setLimit] = useState(false);
  const abort = useRef<AbortController | undefined>(undefined);
  const scroller = useRef<HTMLDivElement | null>(null);
  const pinned = useRef(true);
  const load = useRef(0);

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
    } catch {
      setError(
        "Could not start a conversation. Check the runtime, then retry.",
      );
    }
  }

  async function ask(question: string) {
    const text = question.trim();
    if (!text || pending) return;
    setError(undefined);
    setDraft("");
    setPending(true);
    load.current++;
    const controller = new AbortController();
    abort.current = controller;
    try {
      let conversationId = active;
      if (!conversationId) {
        const created = await createConversation(run.id);
        setConversations((current) => [created, ...current]);
        setActive(created.id);
        conversationId = created.id;
      }
      setThread((current) => [...current, { id: newId(), role: "user", text }]);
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
      let done: Answer | undefined;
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
              | { type: "done"; answer: Answer }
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
      const parsed = done as Answer & { toolCalls?: { name: string }[] };
      const answer: Answer = {
        ...parsed,
        answer: parsed.answer || live,
        toolCalls: parsed.toolCalls?.map((call, index) => ({
          name: call.name,
          id: `${call.name}-${index}`,
        })),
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
      if (failure instanceof DOMException && failure.name === "AbortError") {
        setThread((current) => [
          ...current,
          {
            id: newId(),
            role: "analyst",
            answer: { answer: "", mode: "fallback", durationMs: 0 },
            failed: "Cancelled.",
          },
        ]);
      } else {
        setError("The analyst is unreachable. Check the runtime, then retry.");
      }
    } finally {
      abort.current = undefined;
      setStreaming(undefined);
      setPending(false);
    }
  }

  const mode =
    thread.length === 0
      ? chatEnabled
        ? "Analyst · model"
        : "Recorded summary"
      : undefined;

  return (
    <section className="panel chat" aria-labelledby="chat-title">
      <header className="panel-heading">
        <div>
          <h2 id="chat-title">Ask about this run</h2>
          <p>Answers come from this run's evidence, nothing else.</p>
        </div>
        {mode && <span className="chart-window">{mode}</span>}
      </header>
      <nav className="chat-rail" aria-label="Conversations">
        <button
          type="button"
          className="chat-new"
          onClick={() => void startConversation()}
          disabled={pending}
        >
          New conversation
        </button>
        <ul>
          {conversations.map((conversation) => (
            <li key={conversation.id}>
              <button
                type="button"
                className="chat-conversation"
                aria-current={conversation.id === active ? "true" : undefined}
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
      </nav>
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
            <p className="muted">
              {chatEnabled
                ? "Ask about this run, the watched repositories, or read a file from a checkout."
                : "No model is configured, so answers are the recorded facts."}
            </p>
            <ul className="chat-suggestions">
              {suggestions(run).map((question) => (
                <li key={question}>
                  <button type="button" onClick={() => void ask(question)}>
                    {question}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        <AnimatePresence initial={false}>
          {thread.map((message) => (
            <motion.div
              key={message.id}
              className={`chat-message ${message.role}`}
              initial={reduce ? false : { opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.22, ease: "easeOut" }}
            >
              {message.role === "user" ? (
                <p>{message.text}</p>
              ) : message.failed ? (
                <p className="chat-failed">{message.failed}</p>
              ) : (
                <>
                  <Streamdown
                    className="chat-markdown"
                    mode={streaming === message.id ? "streaming" : "static"}
                    isAnimating={streaming === message.id}
                    plugins={plugins}
                  >
                    {message.answer.answer}
                  </Streamdown>
                  {streaming === message.id && (
                    <span className="chat-caret" aria-hidden="true" />
                  )}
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
                  {message.answer.toolCalls?.length ? (
                    <p className="chat-cites">
                      <span>Based on</span>
                      {message.answer.toolCalls.map((call) => (
                        <button
                          key={call.id}
                          type="button"
                          onClick={() => {
                            const trace = document.getElementById("trace");
                            if (trace instanceof HTMLDetailsElement)
                              trace.open = true;
                            trace?.scrollIntoView({ block: "nearest" });
                            trace?.classList.add("flash");
                            setTimeout(
                              () => trace?.classList.remove("flash"),
                              700,
                            );
                          }}
                        >
                          {call.name}
                        </button>
                      ))}
                    </p>
                  ) : null}
                </>
              )}
            </motion.div>
          ))}
        </AnimatePresence>
        {pending && (
          <div className="chat-message analyst chat-pending" aria-hidden="true">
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
        <textarea
          id="chat-question"
          value={draft}
          rows={2}
          maxLength={300}
          placeholder={
            limit
              ? "Question limit reached for this run."
              : "Ask about this run…"
          }
          disabled={pending || limit || run.status === "Running"}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              void ask(draft);
            } else if (event.key === "Escape") {
              abort.current?.abort();
            }
          }}
        />
        {pending ? (
          <button type="button" onClick={() => abort.current?.abort()}>
            Stop
          </button>
        ) : (
          <button
            type="submit"
            className="primary"
            disabled={!draft.trim() || limit || run.status === "Running"}
          >
            Ask
          </button>
        )}
      </form>
      {error && <p className="chat-error">{error}</p>}
      {run.status === "Running" && (
        <p className="chat-note muted">
          The analyst answers once the verdict is recorded.
        </p>
      )}
    </section>
  );
}
