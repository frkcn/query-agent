# QueryAgent

Multi-tenant conversational data agent: users (in organizations) chat with an agent that mostly runs SQL against the org's warehouse. **The design must be explainable**: every component has a clear responsibility, and failure handling is real, not hand-waved.

- **Implementation plan (architecture, milestones, schema, protocols, scenarios): `docs/plan.md` (local only, gitignored).** Its "Decisions log" at the top overrides the rest of the plan.

## Stack

| Concern                    | Choice                                                                                                                                          |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Language                   | TypeScript 6.0 (strict), Node 22, ESM. Not TS 7 yet (tooling compatibility)                                                                     |
| Monorepo                   | pnpm workspaces (no Nx). Libs are consumed as TS source (`exports: ./src/index.ts`); apps run with `tsx`                                        |
| Contracts                  | zod schemas in `libs/contracts` (API bodies, SSE events, agent-service protocol)                                                                |
| Web                        | Vite + React 19, TanStack Router + TanStack Query, Tailwind CSS v4, Base UI (`@base-ui/react`), lucide-react                                    |
| Markdown, charts, diagrams | streamdown + `@streamdown/code` (Shiki), `@streamdown/mermaid` (charts via `xychart-beta`/`pie`), `@streamdown/math` (KaTeX), `@streamdown/cjk` |
| API                        | Express 5                                                                                                                                       |
| Auth                       | better-auth with organization plugin (Drizzle/Postgres adapter)                                                                                 |
| Main DB                    | PostgreSQL 17, Drizzle ORM + drizzle-kit migrations, node-postgres pool                                                                         |
| Queue                      | BullMQ on Redis                                                                                                                                 |
| Live event log             | Redis Streams, one stream per run                                                                                                               |
| SQL tool target            | ClickHouse with a seeded sample dataset (`@clickhouse/client`)                                                                                  |
| Agent service              | `apps/agent-mock`: scripted, deterministic fake of the other team's LLM/Agent service. **No real LLM calls.**                                   |
| Logging/tracing            | pino + OpenTelemetry                                                                                                                            |
| Tests                      | Vitest (unit/integration), Playwright (e2e)                                                                                                     |
| Lint/format                | Biome                                                                                                                                           |
| Local infra                | Docker Compose: postgres, redis, clickhouse                                                                                                     |

Do not add MongoDB, Kafka, WebSockets/Socket.IO, Next.js, Workflow SDK, a chart library, or a real LLM SDK without asking.

**Never hand-draw SVG** (charts, diagrams, illustrations). Charts are mermaid blocks in the agent's markdown, rendered by streamdown. Icons come from lucide-react.

## Layout (target)

```
apps/
  web/          React SPA (src/ui: Tailwind + Base UI primitives; src/features: sidebar, chat, run, search, connectors)
  api/          Express: REST, SSE, commands (cancel, approve), auth
  worker/       BullMQ worker: owns a run, calls agent-mock, runs Tool Gateway, writes events
  agent-mock/   Fake agent service: SSE stream of agent events, requests tool calls, scenarios
libs/
  contracts/    zod schemas + inferred types, shared by every app
  db/           Drizzle schema, migrations, tenant-scoped transaction helper
  events/       Redis Stream writer/reader, seq handling, SSE serialization
  tool-gateway/ SQL guardrails, ClickHouse execution, cancel, result storage
  obs/          logger, env loading
tests/
  integration/  api + worker + agent-mock in-process against real Postgres/Redis/ClickHouse
docker-compose.yml
```

## Commands

Fill these in as they come to exist; keep this section accurate.

```
pnpm install
cp .env.example .env          # dev-only secrets; host ports avoid local 5432/6379
pnpm infra:up                 # postgres :55432, redis :56379, clickhouse :58123 http / :59000 native (seeds ~10M events), jaeger :16686
pnpm db:migrate               # drizzle migrations as qa_owner
pnpm db:migrate:test          # same for queryagent_test (tests also migrate it in globalSetup)
pnpm db:seed                  # orgs acme/globex, users alice/dave/carol@acme.test, bob@globex.test (password: SEED_PASSWORD)
pnpm dev                      # api :3000, worker (health :3200), agent-mock :3100, web :5173
pnpm dev:worker2              # a second worker, for the failover demo
pnpm test                     # vitest: unit + integration (needs infra up)
pnpm --filter @qa/<pkg> test  # one package
pnpm e2e                      # playwright against the dev stack (starts it if not running)
pnpm check                    # biome lint + format check, tsc per package
pnpm demo:kill-worker [runId] # kill -9 the worker holding a run; no id = newest running run
pnpm demo:reset               # wipe chats/runs/streams, keep users and data sources
```

## Architecture invariants (do not break)

1. **A run is a server-owned job, not an HTTP request.** `POST /conversations/:id/messages` writes user message + assistant placeholder + run in one transaction, enqueues a BullMQ job, returns `202 {runId, streamUrl}`. Closing the browser never stops a run; only `POST /runs/:id/cancel` does.
2. **One writer per run.** The worker holding the lease is the only process that appends events. `attempt` is a fencing token: every state transition is `UPDATE runs SET … WHERE id=$1 AND status=$2 AND attempt=$3 RETURNING *`; zero rows = lost the lease, stop writing.
3. **Every event has a per-run monotonically increasing `seq`.** SSE `id:` is `runId:seq`. Clients drop `seq <= lastSeq`, resume with `Last-Event-ID`, and ignore unknown event types. Envelope and event types are defined once in `libs/contracts`.
4. **Redis is the live buffer; Postgres is the truth.** Deltas go to the Redis Stream only. Lifecycle events (started, tool call started/result, approval, completed/failed/cancelled) and the final compacted message go to Postgres. A terminal run must be fully readable from Postgres after its Redis stream expires.
5. **At most one active run per conversation**, enforced by a partial unique index on `runs(conversation_id) WHERE status IN ('queued','running','awaiting_approval','cancelling')`. Second send → `409 {activeRunId}`.
6. **Commands are idempotent.** Send uses `clientMessageId` (unique per conversation). Cancel and approve are safe to repeat and return the current state. Approval decide is `pending → decided` compare-and-set.
7. **Terminal states are immutable** (`completed`, `failed`, `cancelled`, `timed_out`).
8. **The agent never touches the warehouse directly.** The agent only _requests_ a tool call; the worker runs it through the Tool Gateway (`libs/tool-gateway`), which validates SQL, enforces read-only, limits, approvals, and owns warehouse cancel (`KILL QUERY` by `query_id`). The agent has no network path to the gateway.
9. **Approval is gateway policy, not agent choice.** Rejecting an approval does not end the run: the agent receives a `rejected` tool result in its next step and decides what to do. Only Stop and approval timeout end a run.

## Multi-tenancy (Postgres)

- Every tenant table has `org_id uuid not null`, and `org_id` leads its main indexes.
- **Row-Level Security on every tenant table**, with `ENABLE` and `FORCE ROW LEVEL SECURITY`, policy `org_id = current_setting('app.org_id')::uuid`.
- The app connects as a non-owner, non-superuser role (`app_user`); migrations run as the owner role. Owners and superusers bypass RLS, so never run app queries as them.
- All tenant queries go through `withTenant(orgId, userId, fn)` in `libs/db`: opens a transaction and runs `select set_config('app.org_id', $1, true)` (transaction-local, safe with pooling). Never use session-level `SET` on pooled connections.
- `orgId` comes from the authenticated session's active organization, never from the request body or URL.
- Cross-tenant tests are required: a user of org A must get 404 (not 403) for org B's resources, and RLS must hold even if a query forgets a `where org_id`.

## Auth

- Browser: better-auth session cookie (HttpOnly, SameSite=Lax), active organization in session. Roles: owner, admin, member, viewer.
- SSE uses the same cookie (fetch-based client, not `EventSource`), so no tokens in URLs.
- Worker → agent hop uses a short-lived signed service JWT (`jose`, `aud: agent`) carrying `orgId`, `runId`, `attempt`; agent-mock rejects mismatches and stale attempts (409). There is no agent → backend callback.

## SQL guardrails (Tool Gateway)

- Database level first: ClickHouse user with `readonly=1`, `max_execution_time`, `max_result_rows`, `max_bytes_to_read`, per-org database/row policy. Parser checks (single statement, SELECT-only, table allowlist) are a second layer, never the only one.
- Every execution has a `query_id` = toolCallId so it can be cancelled and audited.
- Store `≤100` preview rows (masked columns stay masked) in Postgres; never embed full result sets in messages.
- Approval required for: masked/PII columns, estimated cost above threshold, tables outside the allowlist. On approve, re-validate before executing.

## agent-mock

- Protocol (plan §4.2): worker `POST /v1/runs/:runId/steps` with the transcript + `toolResults`; agent streams SSE `agent.*` events, and each step ends with exactly one of `agent.tool_call`, `agent.done`, `agent.error`. Stateless between steps; resume position = number of tool results.
- Answers are markdown; charts are ` ```mermaid ` `xychart-beta` blocks built from the tool result rows.
- Scenario-driven and deterministic (pick by keyword in the prompt or a header): happy path with sub-agents (planner, schema scout, SQL analyst, chart builder), needs approval, slow query, agent crash mid-stream, malformed event, timeout. Used heavily by tests and the live demo.
- Supports cancel and is safe to call again for a retried attempt.

## Frontend conventions

- Match the existing screens. Tokens come from the Tailwind `@theme` in `apps/web/src/app.css` (canvas `#0A0A0A`, surface `#111111`, raised `#161616`, hover `#1A1A1A`, bubble `#1F1F1F`, fg `#EDEDED`/`#A1A1A1`/`#858585`, accent `#E8A857`, ok `#6FCF97`). Use token classes (`bg-surface`, `text-fg-2`), never raw hex in components.
- Near-black neutrals only, no blue tints. Amber only for live/needs-approval and the composer's send/stop button (always amber; 40% when there is nothing to send). Flat outline icons (lucide, 16px, stroke 1.5). Hairline 1px borders. Keep screens quiet: no extra badges, panels or metadata unless asked.
- Base UI primitives are unstyled; style them with Tailwind data-attribute variants (`data-checked:`, `data-highlighted:`, `data-popup-open:`).
- Live run state is a reducer keyed by `seq`; server state (conversations, history) lives in TanStack Query.
- Screens: new chat (centered composer + greeting), live run (sub-agent step timeline, approval card, stop), completed (collapsed "Worked for Ns" trace), search dialog (⌘K), connectors.
- Assistant text renders with `Streamdown` and the code/mermaid/math/cjk plugins; style its output to the dark tokens.

## Code conventions

- zod at every boundary (HTTP in, agent events in, env vars). Types are inferred from schemas, not duplicated.
- IDs: UUIDv7 (time-sortable). Timestamps: `timestamptz`. Keyset pagination on `(updated_at, id)`, never offset.
- Errors: typed error codes in `libs/contracts`; API returns `{error: {code, message}}`.
- No secrets in code or logs; config from env validated at startup. Log `orgId`, `runId`, `seq`, `traceId` on every run-related line.
- Write the failure test with the feature: reload mid-stream resumes without duplicate text; worker killed mid-run is picked up (attempt+1, UI discards partial); double cancel; approval timeout; cross-tenant access.
- Migrations: drizzle runs all pending migrations in one transaction, so a new enum value (`ALTER TYPE … ADD VALUE`) cannot be used (index predicate, default, insert) in the same batch. Add the value in one migration and use it in a later one.
- Prefer small, boring code. No abstractions "for later".
- Commits: Conventional Commits.
