const evidence: Record<string, [label: string, icon: string, detail: string]> =
  {
    run_summary: [
      "Run summary",
      "M3 12h10M3 8h10M3 4h6",
      "Verdict and replay overview",
    ],
    field_changes: [
      "Field changes",
      "M2 4h5m-2.5-2.5v5M9 12h5",
      "Added and removed response fields",
    ],
    list_checks: [
      "Consumer checks",
      "m2 4 1 1 2-2m2 1h7M2 9l1 1 2-2m2 1h7m-7 4h7",
      "Registered checks and outcomes",
    ],
    check_detail: [
      "Check details",
      "M3 2h10v12H3zM5 8l2 2 4-4",
      "Baseline and current assertions",
    ],
    payload_field: [
      "Payload field",
      "M5 2H3v4L1 8l2 2v4h2m6-12h2v4l2 2-2 2v4h-2M7 8h2",
      "Value from a replay response",
    ],
    plan_detail: [
      "Replay plan",
      "M3 13V3h9m-3-2 3 2-3 2M3 8h9m-3-2 3 2-3 2",
      "Check order and selection rationale",
    ],
    search_events: [
      "Trace search",
      "M2 3h8M2 6h5M2 9h3m8 3 2 2m-1-5a3 3 0 1 0-6 0 3 3 0 0 0 6 0Z",
      "Matching run events",
    ],
    issue_draft: [
      "Issue evidence",
      "M5 2h6l2 2v10H3V2zm3 3v4m0 2v1",
      "Draft or recorded issue receipt",
    ],
    project_overview: [
      "Project overview",
      "M2 2h5v5H2zm7 0h5v5H9zM2 9h5v5H2zm7 0h5v5H9z",
      "Watched project and code graph",
    ],
    recent_runs: [
      "Recent runs",
      "M2 7a6 6 0 1 1 1 5M2 2v5h5m1-3v4l3 2",
      "Recent replay verdicts",
    ],
    watched_repos: [
      "Watched repositories",
      "M3 2h10v12H3zm2 8h6M5 2v5l2-1 2 1V2",
      "Repositories under watch",
    ],
    declared_checks: [
      "Declared checks",
      "M3 2h10v12H3zM6 5h4M6 8h4m-4 3h2",
      "Assertions in the repository profile",
    ],
    read_repo_file: [
      "Source file",
      "M3 2h6l4 4v8H3zm6 0v4h4M7 8l-2 2 2 2m2-4 2 2-2 2",
      "Lines from a watched checkout",
    ],
    list_repo_files: [
      "Directory listing",
      "M2 4h5l2 2h5v7H2zm0 4h12",
      "Files in a watched directory",
    ],
    search_repo: [
      "Code search",
      "M11 11l3 3M12 7a5 5 0 1 0-10 0 5 5 0 0 0 10 0ZM6 5 4 7l2 2m2-4 2 2-2 2",
      "Matching source lines",
    ],
  };

export function ChatTools({ calls }: { calls: string[] }) {
  const counts = new Map<string, number>();
  for (const name of calls) counts.set(name, (counts.get(name) ?? 0) + 1);

  return (
    <ul className="chat-tools" aria-label="Tools used">
      {[...counts].map(([name, count]) => {
        const [label, icon, detail] = Object.hasOwn(evidence, name)
          ? evidence[name]
          : ["Evidence lookup", "M8 2v12M2 8h12", "Analyst evidence tool"];
        return (
          <li key={name}>
            <svg
              aria-hidden="true"
              width="16"
              height="16"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
            >
              <path d={icon} />
            </svg>
            <div>
              <strong>
                {label}
                {count > 1 && (
                  <span className="chat-tool-count"> ×{count}</span>
                )}
              </strong>
              <small>{detail}</small>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
