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
 * Streaming redaction: hold back a tail long enough to contain a split secret,
 * emit only fully-redacted text, and flush on end.
 */
export function createRedactor(window = 48) {
  let pending = "";
  return {
    push(chunk: string): string {
      pending += chunk;
      if (pending.length <= window) return "";
      const cut = pending.length - window;
      const emit = redact(pending.slice(0, cut));
      pending = pending.slice(cut);
      return emit;
    },
    flush(): string {
      const rest = redact(pending);
      pending = "";
      return rest;
    },
  };
}
