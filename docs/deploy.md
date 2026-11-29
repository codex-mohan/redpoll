# Deploy and run

Two supported paths. Both are single-process, need no database server and no external account. Pick one.

| Path               | Command                                       | What a judge sees                                                                                    | Live integrations |
| ------------------ | --------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ----------------- |
| Node, loopback     | `pnpm install --frozen-lockfile && pnpm demo` | Full console on `http://127.0.0.1:4173`, model planner and GitHub delivery available if keys are set | Yes               |
| Container, fixture | `docker compose up --build`                   | Same console on `http://127.0.0.1:4173`, session-scoped fixture, run budgets                         | No, by design     |

Requirements: Node.js 24 or newer and pnpm 10 for the first path; Docker for the second. First run downloads dependencies, so budget two to four minutes on a normal connection and far less than the fifteen-minute limit.

## Path 1: Node on loopback (what the demo video uses)

```sh
git clone <repo> redpoll && cd redpoll
pnpm install --frozen-lockfile
pnpm demo
```

`pnpm demo` builds the browser bundle, then starts the runtime. Open [127.0.0.1:4173](http://127.0.0.1:4173). No environment file is required; `.env` is optional and gitignored.

State lives in `.redpoll/redpoll.sqlite` and survives restarts. Delete the directory to start from an empty history.

Optional, in `.env`:

```dotenv
# Model planner (Mastra). One key is enough; the list is fallback order.
REDPOLL_MODELS=openrouter/anthropic/claude-haiku-5.5,openrouter/openai/gpt-6.2-sol
OPENROUTER_API_KEY=…

# GitHub delivery. Manual mode posts only when you press publish.
REDPOLL_GITHUB_REPO=owner/redpoll-demo
REDPOLL_GITHUB_TOKEN=github_pat_…
REDPOLL_GITHUB_MODE=manual

# Unattended trigger (optional). Fires while the process is up.
REDPOLL_SCHEDULE_CRON=*/30 * * * *
REDPOLL_SCHEDULE_SCENARIO=removed
```

Restart after editing `.env`; configuration is read once at startup and validated there.

## Path 2: Container

```sh
docker compose up --build
```

Open [127.0.0.1:4173](http://127.0.0.1:4173). Compose publishes the port on host loopback only, persists SQLite on the `redpoll-data` volume and runs a `/healthz` check every fifteen seconds.

The image sets `REDPOLL_PUBLIC_ORIGIN=http://127.0.0.1:4173`, which starts the runtime in **hosted fixture mode**: the server binds all interfaces for the proxy, each browser session gets a private history and receipts, and external credentials are refused. That is deliberate — it is the mode a public judge deployment uses.

To run the container with live model or GitHub credentials, use the Node path instead. The hosted mode is a security boundary, not a limitation of the code.

## Public hosted demo (optional second entry point)

Point any container platform at the image and set one variable:

```dotenv
REDPOLL_PUBLIC_ORIGIN=https://redpoll.example.com
REDPOLL_PORT=4173
REDPOLL_DATA_DIR=/data
```

| Setting | Value                                                                                            |
| ------- | ------------------------------------------------------------------------------------------------ |
| Port    | Route the platform's port to `REDPOLL_PORT` (default 4173)                                       |
| Health  | `GET /healthz` → 200                                                                             |
| Storage | Mount a writable disk at `REDPOLL_DATA_DIR` (image default `/data`)                              |
| Proxy   | Preserve the public `Host` header, do not buffer `text/event-stream`, terminate TLS at the proxy |
| User    | The image runs as `node`; the data directory must be writable by it                              |

The process exits at startup if `REDPOLL_PUBLIC_ORIGIN` is not an exact HTTPS origin, if the origin carries credentials or a path, or if GitHub or model credentials are present. That is the guardrail that keeps a public endpoint from reaching paid services.

Hosted limits: 12 runs per hour per browser session, 30 runs per minute across the instance, four concurrent runs, run records expire after 24 hours. See `apps/runtime/demo-session.ts`.

## One-command deploys (long-lived hosts)

This app needs a process that stays up: SQLite, SSE and the Mastra cron all assume it. These repositories ship the config each host reads, so a deploy is one authenticated command.

| Host    | Command                                | Config read    | Notes                                                                                   |
| ------- | -------------------------------------- | -------------- | --------------------------------------------------------------------------------------- |
| Render  | `render deploy --service redpoll`      | `render.yaml`  | Docker runtime, `/healthz` check, 1 GB disk at `/data`; disks need a paid instance type |
| Railway | `railway up`                           | `railway.json` | Dockerfile build; create the volume at `/data` in the dashboard                         |
| Fly     | `fly launch --no-deploy && fly deploy` | `fly.toml`     | `fly volumes create redpoll_data --size 1` first                                        |

Set `REDPOLL_PUBLIC_ORIGIN` to the final HTTPS origin on all three, or the runtime starts in loopback mode and rejects the proxy's `Host`. Nothing else is required: no database server, no object storage, no worker.

## Start a public demo in two minutes

For a live link during judging, without a hosting account:

```sh
# 1. Public tunnel to a spare local port
docker run -d --name redpoll-tunnel \
  --add-host host.docker.internal:host-gateway \
  cloudflare/cloudflared:latest tunnel --url http://host.docker.internal:4174

# 2. Read the printed https://<random>.trycloudflare.com URL
docker logs redpoll-tunnel 2>&1 | grep -o 'https://[a-z0-9-]*\.trycloudflare\.com'

# 3. Start the runtime in hosted mode on that origin
REDPOLL_PORT=4174 REDPOLL_DATA_DIR=.redpoll-live \
REDPOLL_PUBLIC_ORIGIN=https://<random>.trycloudflare.com \
  node apps/runtime/server.ts
```

The tunnel URL is ephemeral: it lives while the container runs. Recreate the pair if either stops, and set `REDPOLL_PUBLIC_ORIGIN` to the new URL before starting the runtime. Hosted mode rejects credentials, so this link can be shared safely.

## Verify a deployment

```sh
curl -s http://127.0.0.1:4173/healthz          # {"status":"ok"}
curl -s http://127.0.0.1:4173/api/runtime      # mode, models, schedule, hosted
pnpm --silent redpoll runs --json              # CLI against the running runtime
pnpm verify                                    # Biome, strict TS, node tests, Chromium
```

## What runs where

```mermaid
flowchart LR
    J["Judge browser"] -->|"HTTPS or loopback"| S["Redpoll runtime<br/>node apps/runtime/server.ts"]
    S -->|"reads"| F["Fixture provider<br/>in-process HTTP, ephemeral port"]
    S -->|"writes"| D[("SQLite<br/>runs + issues")]
    S -->|"SSE"| J
    S -.->|"optional, loopback only"| M["Mastra → model provider"]
    S -.->|"optional, loopback only"| G["GitHub Issues API"]
    S -->|"serves"| A["index.html, console.css,<br/>dist/runtime.js"]
```

The fixture provider is a real HTTP server on an ephemeral loopback port inside the same process. The browser only talks to the runtime origin; it never receives provider or model credentials.

## Troubleshooting

| Symptom                                         | Cause                                                | Fix                                                                                             |
| ----------------------------------------------- | ---------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `EADDRINUSE` on start                           | Another process holds 4173                           | `REDPOLL_PORT=4180 pnpm demo` (and open that port)                                              |
| `Use the displayed Redpoll URL.`                | `Host`/`Origin` mismatch                             | Open the exact origin printed at startup; do not use `localhost` when the origin is `127.0.0.1` |
| Console renders unstyled or blank after an edit | The runtime caches static assets at startup          | `pnpm build:web`, then restart                                                                  |
| Container starts then exits                     | Credentials present with `REDPOLL_PUBLIC_ORIGIN` set | Remove `REDPOLL_MODELS` / `REDPOLL_GITHUB_*`, or unset the public origin                        |
| Model route says "No model credentials"         | `REDPOLL_MODELS` unset or the key missing            | Add both, restart, then use **Settings → Test model route**                                     |
