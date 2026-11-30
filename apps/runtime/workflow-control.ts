import type { DatabaseSync } from "node:sqlite";

export type WorkflowAction = "pause" | "resume" | "stop";

export function createWorkflowControl(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS workflow_control (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      paused INTEGER NOT NULL CHECK (paused IN (0, 1))
    );
    INSERT OR IGNORE INTO workflow_control VALUES (1, 0);
  `);
  const read = db.prepare("SELECT paused FROM workflow_control WHERE id = 1");
  const write = db.prepare(
    "UPDATE workflow_control SET paused = ? WHERE id = 1",
  );
  let controller = new AbortController();

  return {
    paused: () => read.get()?.paused === 1,
    signal: () => controller.signal,
    set(action: WorkflowAction) {
      const paused = action !== "resume";
      write.run(paused ? 1 : 0);
      if (action === "stop") {
        controller.abort(
          new DOMException("The workflow was stopped.", "AbortError"),
        );
        controller = new AbortController();
      }
      return { paused };
    },
  };
}
