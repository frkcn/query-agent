# QueryAgent

A multi-tenant conversational data agent. Users belong to organizations, chat with an agent in a web app, and the agent answers mostly by running SQL against their organization's warehouse. Answers stream in live, with tables and charts.

The agent itself is a deterministic mock (`apps/agent-mock`). This repo is about everything around the model: running the agent as a durable job, streaming and resuming, failover, tenant isolation, and guarded SQL execution with approvals.

## Highlights

- **Runs are server-owned jobs, not HTTP requests.** Sending a message enqueues a run (BullMQ). Closing the browser never stops it; only Stop does.
- **Resumable streaming.** Every event has a per-run `seq`. The browser reads over SSE, reconnects with `Last-Event-ID`, and drops duplicates.
- **Failover with fencing.** A worker holds a lease on each run. If it dies, the reaper re-enqueues the run and another worker takes it over as `attempt + 1`. Writes from the stale worker are rejected.
- **Redis is the live buffer, Postgres is the truth.** Token deltas go to a Redis Stream per run. Lifecycle events and the final message go to Postgres, so a finished run stays fully readable after its stream expires.
- **Tenant isolation in the database.** Postgres Row-Level Security (`FORCE`d, non-owner app role, transaction-local `app.org_id`), and per-tenant ClickHouse users with row policies.
- **Tool Gateway for SQL.** The agent can only *request* a query. The gateway checks that it's a single read-only `SELECT` on allowed tables, enforces limits, asks for approval on PII or expensive queries, and can kill a running query.
- **Human-in-the-loop approvals.** Approve or deny from the chat. A denial goes back to the agent, which decides what to do next.

## Architecture

![Architecture: web SPA, API, worker, agent service, tool gateway, Postgres, Redis and ClickHouse, with the tenant and auth boundaries](assets/architecture.png)

| Path | What it is |
| --- | --- |
| `apps/web` | Vite + React 19 SPA (TanStack Router/Query, Tailwind v4, Base UI). Markdown, code, mermaid charts and math via streamdown |
| `apps/api` | Express 5: REST, SSE, commands (send, cancel, approve), auth (better-auth with organizations) |
| `apps/worker` | BullMQ worker: owns a run, calls the agent, runs tool calls through the gateway, writes events, reaps stale runs |
| `apps/agent-mock` | Scripted, deterministic stand-in for an LLM agent service. No real LLM calls |
| `libs/contracts` | zod schemas for API bodies, SSE events and the agent protocol |
| `libs/db` | Drizzle schema, migrations, RLS, `withTenant` helper |
| `libs/events` | Redis Stream writer/reader, seq handling, SSE serialization |
| `libs/tool-gateway` | SQL guardrails, approvals policy, ClickHouse execution and cancel |
| `libs/obs` | Logging (pino), tracing (OpenTelemetry), env loading |
| `tests/integration` | API + worker + agent-mock in-process against real Postgres, Redis and ClickHouse |

## Getting started

Requirements: Node 22, pnpm 10, Docker.

```sh
pnpm install
cp .env.example .env     # dev-only values
pnpm infra:up            # Postgres, Redis, ClickHouse (seeds ~10M sample events), Jaeger
pnpm db:migrate
pnpm db:seed
pnpm dev                 # web :5173, api :3000, agent-mock :3100, worker
```

Open http://localhost:5173 and sign in with one of the seeded users. The password is `SEED_PASSWORD` from `.env` (`queryagent-demo` by default).

| User | Org | Role |
| --- | --- | --- |
| `alice@acme.test` | Acme | owner |
| `dave@acme.test` | Acme | member |
| `carol@acme.test` | Acme | viewer (read-only) |
| `bob@globex.test` | Globex | owner |

Host ports are chosen to avoid clashing with local services: Postgres `55432`, Redis `56379`, ClickHouse `58123` (HTTP) and `59000` (native), Jaeger UI `16686`.

## Trying the scenarios

The mock agent picks a scenario from the message text, so the same prompt always behaves the same way.

| Type | Scenario |
| --- | --- |
| anything else, or `#happy` | Planner, schema scout, SQL analyst and chart builder sub-agents; answer with a table and a chart |
| "emails", "contacts", or `#approval` | Query touches PII columns and waits for approval |
| "all events", or `#cost` | Estimated cost above the threshold, needs approval |
| "full scan", or `#slow` | Long-running query; press Stop to kill it in ClickHouse |
| "drop", or `#forbidden` | Agent tries to drop a table, then read an external URL; both are blocked |
| `#tenant` | Agent runs a query with no tenant filter; row policies still return only your org's rows |
| "explain", or `#long` | Long streamed answer |
| `#crash`, `#malformed`, `#timeout` | Agent dies mid-stream (the retry finishes the answer), sends a malformed event, or stops responding |

Failover demo:

```sh
pnpm dev:worker2                # start a second worker
pnpm demo:kill-worker [runId]   # kill -9 the worker holding a run (default: newest running run)
```

The second worker picks the run up and the UI continues from the new attempt. `pnpm demo:reset` wipes chats and runs but keeps users and data sources.

## Development

```sh
pnpm test                       # vitest: unit + integration (needs `pnpm infra:up`)
pnpm --filter @qa/<pkg> test    # one package
pnpm e2e                        # Playwright against the dev stack
pnpm check                      # Biome lint/format + tsc for every package
```

## License

[MIT](LICENSE)
