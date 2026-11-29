const entities: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

function escapeText(value: string) {
  return value.replace(/[&<>"']/g, (character) => entities[character]);
}

export function issueReceipt(id: string, title: string, draft: string) {
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Issue receipt · Redpoll</title>
<style>
  :root { color-scheme: dark; background: #101213; color: #e2ddd7; font: 16px/1.55 system-ui, sans-serif; }
  body { margin: 0; }
  main { max-width: 760px; margin: 3rem auto; padding: 0 1rem; }
  nav { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 1rem; padding: 0 0 1rem; border-bottom: 1px solid #414343; }
  a { color: #e2ddd7; text-underline-offset: 4px; }
  p { color: #b0b1ae; }
  h1 { line-height: 1.2; }
  pre { border: 1px solid #414343; background: #161819; padding: 1rem; line-height: 1.65; white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
<main>
  <nav aria-label="Issue actions">
    <a href="/">Back to console</a>
    <a href="/api/issues/${escapeText(id)}">View as JSON</a>
  </nav>
  <p>Redpoll / Local issue receipt</p>
  <h1>${escapeText(title)}</h1>
  <p>Issue ID <code>${escapeText(id)}</code></p>
  <pre>${escapeText(draft.split("\n").slice(1).join("\n"))}</pre>
</main>
</html>`;
}
