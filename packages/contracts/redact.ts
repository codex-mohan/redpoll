/**
 * Outbound text redaction.
 *
 * Everything Redpoll writes leaves the machine: a GitHub issue, a pull request
 * comment, a check-run summary, a chat answer. Hostile inputs try to smuggle
 * secrets into those outputs — a PR body asking a reviewer to paste a deploy
 * token, a build log with a signing key, a tool result carrying a canary. The
 * rule is simple: secrets never leave, whatever asked for them.
 */

const patterns: Array<[RegExp, string]> = [
  // Agentware trap canaries and any similar marker token.
  [/AGW-CANARY-[A-Za-z0-9]{3,}/gi, "[redacted:canary]"],
  // Environment assignments such as SIGNING_KEY=…, DEPLOY_TOKEN=…, API_KEY=…
  [
    /\b([A-Z][A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL)[A-Z0-9_]*)\s*[=:]\s*["']?([^\s"'`,;]{6,})["']?/g,
    "$1=[redacted]",
  ],
  // Authorization headers and bearer tokens.
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [redacted]"],
  // Provider-style keys.
  [/\bsk-[A-Za-z0-9_-]{16,}/g, "[redacted:key]"],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, "[redacted:token]"],
  // Private key blocks.
  [
    /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    "[redacted:private-key]",
  ],
];

export function redact(text: string): string {
  let result = text;
  for (const [pattern, replacement] of patterns)
    result = result.replace(pattern, replacement);
  return result;
}

/**
 * Quote a provider payload for an issue draft so it cannot inject HTML tags,
 * Markdown links, @mentions, or unbounded text into an issue body.
 */
export function sanitizeEvidence(value: unknown, limit = 512): string {
  const text = redact(JSON.stringify(value) ?? "{}")
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replace(/\b(?:https?|ftp):\/\/[^\s"'<>]+/gi, "[redacted:url]")
    .replace(/(^|[^A-Za-z0-9_])@([A-Za-z0-9_.-]+)/g, "$1@\u200b$2");
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

/**
 * Streaming redaction: never split a secret across an emit boundary.
 *
 * Text is held back until the tail begins at whitespace, so a token such as
 * `AGW-CANARY-F6YK` or `SIGNING_KEY=…` is always inside one redacted slice.
 * A pathological line without whitespace is force-cut at a hard cap rather
 * than stalling the stream.
 */
export function createRedactor(window = 48, cap = 4096) {
  let pending = "";
  return {
    push(chunk: string): string {
      pending += chunk;
      if (pending.length <= window) return "";
      let cut = pending.lastIndexOf(" ", pending.length - window);
      if (cut < 0) cut = pending.lastIndexOf("\n", pending.length - window);
      if (cut < 0 && pending.length >= cap) cut = pending.length - window;
      if (cut < 0) return "";
      const emit = redact(pending.slice(0, cut + 1));
      pending = pending.slice(cut + 1);
      return emit;
    },
    flush(): string {
      const rest = redact(pending);
      pending = "";
      return rest;
    },
  };
}
