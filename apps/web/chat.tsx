import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { useEffect, useRef, useState } from "react";
import type { Run } from "./types.ts";

/**
 * Run analyst.
 *
 * A question box bound to one run. The answer is generated from that run's
 * evidence only, and the tools the model used are shown as chips so the reader
 * can check it instead of trusting it. Nothing is persisted server-side.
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

const newId = () => crypto.randomUUID();

const storageKey = (id: string) => `redpoll.chat.${id}`;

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

function load(id: string): Message[] {
  try {
    const raw = sessionStorage.getItem(storageKey(id));
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? (parsed as Message[]) : [];
  } catch {
    return [];
  }
}

type Stored = {
  seq: number;
  role: "user" | "analyst";
  at: string;
  text?: string;
  answer?: Answer;
  toolCalls?: string[];
};

/** The server keeps the conversation, so it survives a restart and a new tab. */
async function history(id: string): Promise<Message[]> {
  try {
    const response = await fetch(`/api/runs/${id}/chat`);
    if (!response.ok) return load(id);
    const stored: unknown = await response.json();
    if (!Array.isArray(stored)) return load(id);
    return (stored as Stored[]).flatMap<Message>((entry) => {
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
  } catch {
    return load(id);
  }
}

export function ChatPanel({
  run,
  chatEnabled,
}: {
  run: Run;
  chatEnabled: boolean;
}) {
  const reduce = useReducedMotion();
  const [thread, setThread] = useState<Message[]>(() => load(run.id));
  const [streaming, setStreaming] = useState<string | undefined>(undefined);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [limit, setLimit] = useState(false);
  const abort = useRef<AbortController | undefined>(undefined);
  const scroller = useRef<HTMLDivElement | null>(null);
  const pinned = useRef(true);

  useEffect(() => {
    sessionStorage.setItem(storageKey(run.id), JSON.stringify(thread));
  }, [run.id, thread]);

  useEffect(() => {
    let live = true;
    void history(run.id).then((messages) => {
      if (live && messages.length) setThread(messages);
    });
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

  async function ask(question: string) {
    const text = question.trim();
    if (!text || pending) return;
    setError(undefined);
    setDraft("");
    setThread((current) => [...current, { id: newId(), role: "user", text }]);
    setPending(true);
    const controller = new AbortController();
    abort.current = controller;
    try {
      const response = await fetch(`/api/runs/${run.id}/ask/stream`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: text }),
        signal: controller.signal,
      });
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
                  <p>
                    {message.answer.answer}
                    {streaming === message.id && (
                      <span className="chat-caret" aria-hidden="true" />
                    )}
                  </p>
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
