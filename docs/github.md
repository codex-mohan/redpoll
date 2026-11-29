# GitHub issue delivery

Use a dedicated repository with Issues enabled. Create a fine-grained GitHub token restricted to that repository with **Issues: read and write**. Set these variables in `.env` or the process environment before launching `pnpm demo`.

| Variable               | Purpose                                                                   |
| ---------------------- | ------------------------------------------------------------------------- |
| `REDPOLL_GITHUB_REPO`  | Destination as `owner/repo`                                               |
| `REDPOLL_GITHUB_TOKEN` | Repository-scoped token. Keep it outside source control.                  |
| `REDPOLL_GITHUB_MODE`  | Defaults to `manual`. Set `auto` to send from every verified fixture run. |

## Preview and publish

Select a verified run ID from `pnpm redpoll runs`.

```sh
pnpm redpoll publish <run-id>
pnpm redpoll publish <run-id> --apply
```

The first command prints the draft and destination without contacting GitHub. The second creates or reconciles an issue, then prints its URL. A run detail and downloaded evidence include the remote receipt once it is available. In automatic mode the console streams the delivery state and issue link. After manual delivery, reload the console to read the updated receipt.

## Retry behavior

Redpoll records a durable reservation keyed by the destination repository and local issue fingerprint. Each issue carries that fingerprint in a marker. If the API accepts a create but the response is lost, another `publish --apply` searches for the marker and persists the matching receipt. When the first result stays ambiguous, Redpoll holds the reservation. An explicit GitHub rejection such as HTTP 403 releases the reservation.

The lookup covers open and closed issues and stops after a bounded scan of at most 500 entries. Use a dedicated test repository for judging. A pass, cancellation or inconclusive result cannot create a GitHub issue.
