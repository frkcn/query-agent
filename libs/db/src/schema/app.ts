import type { MessagePart, ResultColumn, RunError, Usage } from '@qa/contracts'
import { sql } from 'drizzle-orm'
import {
  bigint,
  boolean,
  check,
  customType,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'
import { organization, user } from './auth.ts'

/**
 * Tenant tables. Every one has `org_id` (leading its main indexes) and RLS ENABLE + FORCE with
 * policy `org_id = app_current_org()`; see migrations/0001_security.sql. Ids are app-generated
 * UUIDv7, so there are no id defaults here.
 */

const tsz = (name: string) => timestamp(name, { withTimezone: true })
const createdAt = () => tsz('created_at').notNull().defaultNow()
const updatedAt = () => tsz('updated_at').notNull().defaultNow()
const orgId = () =>
  uuid('org_id')
    .notNull()
    .references(() => organization.id, { onDelete: 'cascade' })

const tsvector = customType<{ data: string }>({ dataType: () => 'tsvector' })

export const runStatus = pgEnum('run_status', [
  'waiting',
  'queued',
  'running',
  'awaiting_approval',
  'cancelling',
  'completed',
  'failed',
  'cancelled',
  'timed_out',
])
export const messageStatus = pgEnum('message_status', [
  'pending',
  'streaming',
  'complete',
  'cancelled',
  'error',
])
export const toolCallStatus = pgEnum('tool_call_status', [
  'requested',
  'awaiting_approval',
  'running',
  'succeeded',
  'failed',
  'cancelled',
  'rejected',
])
export const approvalStatus = pgEnum('approval_status', [
  'pending',
  'approved',
  'rejected',
  'expired',
])

export const ACTIVE_RUN_SQL = sql`status in ('queued','running','awaiting_approval','cancelling')`

export const dataSources = pgTable(
  'data_sources',
  {
    id: uuid('id').primaryKey(),
    orgId: orgId(),
    name: text('name').notNull(),
    kind: text('kind').notNull().default('clickhouse'),
    /** `{ database, user, secretEnv }`; the password itself lives in the env var named here. */
    config: jsonb('config')
      .$type<{ database: string; user: string; secretEnv: string }>()
      .notNull(),
    tableAllowlist: text('table_allowlist').array().notNull().default(sql`'{}'`),
    /** `table.column` entries that are masked in previews and need approval to select. */
    maskedColumns: text('masked_columns').array().notNull().default(sql`'{}'`),
    approvalRowThreshold: bigint('approval_row_threshold', { mode: 'number' })
      .notNull()
      .default(10_000_000),
    status: text('status').notNull().default('active'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('data_sources_org_name_uniq').on(t.orgId, t.name),
    check('data_sources_kind_chk', sql`${t.kind} = 'clickhouse'`),
  ],
)

/** A folder of conversations in the sidebar. Private to its owner, like conversations. */
export const projects = pgTable(
  'projects',
  {
    id: uuid('id').primaryKey(),
    orgId: orgId(),
    ownerUserId: uuid('owner_user_id')
      .notNull()
      .references(() => user.id),
    name: text('name').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: tsz('deleted_at'),
  },
  (t) => [
    index('projects_owner_idx')
      .on(t.orgId, t.ownerUserId, t.createdAt)
      .where(sql`${t.deletedAt} is null`),
  ],
)

export const conversations = pgTable(
  'conversations',
  {
    id: uuid('id').primaryKey(),
    orgId: orgId(),
    ownerUserId: uuid('owner_user_id')
      .notNull()
      .references(() => user.id),
    dataSourceId: uuid('data_source_id').references(() => dataSources.id),
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'set null' }),
    title: text('title').notNull().default('New chat'),
    titleSource: text('title_source').notNull().default('auto'),
    /** private: creator only; org: every member can read. */
    visibility: text('visibility').notNull().default('private'),
    /** No FK, to avoid a cycle with messages; validated in code. */
    activeLeafMessageId: uuid('active_leaf_message_id'),
    lastMessageAt: tsz('last_message_at'),
    pinned: boolean('pinned').notNull().default(false),
    version: integer('version').notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: tsz('deleted_at'),
  },
  (t) => [
    index('conversations_owner_keyset_idx')
      .on(t.orgId, t.ownerUserId, t.updatedAt.desc(), t.id.desc())
      .where(sql`${t.deletedAt} is null`),
    index('conversations_org_visible_idx')
      .on(t.orgId, t.updatedAt.desc(), t.id.desc())
      .where(sql`${t.deletedAt} is null and ${t.visibility} = 'org'`),
    check('conversations_visibility_chk', sql`${t.visibility} in ('private','org')`),
  ],
)

export const messages = pgTable(
  'messages',
  {
    id: uuid('id').primaryKey(),
    orgId: orgId(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    parentMessageId: uuid('parent_message_id'),
    role: text('role').notNull(),
    parts: jsonb('parts').$type<MessagePart[]>().notNull().default(sql`'[]'::jsonb`),
    textContent: text('text_content').notNull().default(''),
    searchTsv: tsvector('search_tsv').generatedAlwaysAs(sql`to_tsvector('simple', text_content)`),
    status: messageStatus('status').notNull(),
    /** No FK, to avoid a cycle with runs. */
    runId: uuid('run_id'),
    clientMessageId: uuid('client_message_id'),
    bodyHash: text('body_hash'),
    snapshotSeq: integer('snapshot_seq').notNull().default(0),
    snapshotAttempt: integer('snapshot_attempt').notNull().default(0),
    durationMs: integer('duration_ms'),
    version: integer('version').notNull().default(1),
    createdByUserId: uuid('created_by_user_id').references(() => user.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: tsz('deleted_at'),
  },
  (t) => [
    uniqueIndex('messages_client_message_uniq')
      .on(t.conversationId, t.clientMessageId)
      .where(sql`${t.clientMessageId} is not null`),
    index('messages_conversation_idx').on(t.orgId, t.conversationId, t.createdAt, t.id),
    index('messages_parent_idx').on(t.conversationId, t.parentMessageId),
    index('messages_search_idx').using('gin', t.searchTsv),
    check('messages_role_chk', sql`${t.role} in ('user','assistant')`),
  ],
)

export const runs = pgTable(
  'runs',
  {
    id: uuid('id').primaryKey(),
    orgId: orgId(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    userMessageId: uuid('user_message_id')
      .notNull()
      .references(() => messages.id),
    assistantMessageId: uuid('assistant_message_id')
      .notNull()
      .unique()
      .references(() => messages.id),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => user.id),
    status: runStatus('status').notNull().default('queued'),
    /** Fencing token: bumped on every acquire; every write checks it. */
    attempt: integer('attempt').notNull().default(0),
    workerId: text('worker_id'),
    leaseUntil: tsz('lease_until'),
    /** Last durable seq written to run_events. */
    lastSeq: integer('last_seq').notNull().default(0),
    cancelRequestedAt: tsz('cancel_requested_at'),
    cancelRequestedBy: uuid('cancel_requested_by'),
    error: jsonb('error').$type<RunError>(),
    usage: jsonb('usage').$type<Usage>(),
    traceId: text('trace_id'),
    createdAt: createdAt(),
    startedAt: tsz('started_at'),
    finishedAt: tsz('finished_at'),
    updatedAt: updatedAt(),
  },
  (t) => [
    /** At most one active run per conversation (invariant 5). A second send gets 23505 -> 409. */
    uniqueIndex('runs_one_active_per_conversation').on(t.conversationId).where(ACTIVE_RUN_SQL),
    index('runs_conversation_idx').on(t.orgId, t.conversationId, t.createdAt.desc()),
    index('runs_lease_idx')
      .on(t.status, t.leaseUntil)
      .where(sql`${t.status} in ('running','cancelling')`),
    index('runs_queued_idx').on(t.status, t.updatedAt).where(sql`${t.status} = 'queued'`),
    index('runs_waiting_idx').on(t.conversationId, t.createdAt).where(sql`${t.status} = 'waiting'`),
    check(
      'runs_finished_iff_terminal',
      sql`(${t.status} in ('completed','failed','cancelled','timed_out')) = (${t.finishedAt} is not null)`,
    ),
  ],
)

/** Durable lifecycle events only; deltas and progress live in Redis and are compacted away. */
export const runEvents = pgTable(
  'run_events',
  {
    orgId: orgId(),
    runId: uuid('run_id')
      .notNull()
      .references(() => runs.id, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
    attempt: integer('attempt').notNull(),
    type: text('type').notNull(),
    data: jsonb('data').notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.runId, t.seq] })],
)

export interface ToolResultSummary {
  status: 'succeeded' | 'failed' | 'rejected'
  columns?: ResultColumn[]
  rows?: (string | number | boolean | null)[][]
  rowCount?: number
  error?: { code: string; message: string }
  reason?: string
}

export const toolCalls = pgTable(
  'tool_calls',
  {
    /** Also the ClickHouse query_id, so a running query can be killed and audited. */
    id: uuid('id').primaryKey(),
    orgId: orgId(),
    runId: uuid('run_id')
      .notNull()
      .references(() => runs.id, { onDelete: 'cascade' }),
    messageId: uuid('message_id')
      .notNull()
      .references(() => messages.id, { onDelete: 'cascade' }),
    attempt: integer('attempt').notNull(),
    agentCallId: text('agent_call_id').notNull(),
    name: text('name').notNull(),
    args: jsonb('args').notNull(),
    sql: text('sql'),
    sqlHash: text('sql_hash'),
    status: toolCallStatus('status').notNull(),
    policy: jsonb('policy'),
    /** What the agent receives in its next step (≤20 masked rows). */
    result: jsonb('result').$type<ToolResultSummary>(),
    error: jsonb('error'),
    startedAt: tsz('started_at'),
    finishedAt: tsz('finished_at'),
    createdAt: createdAt(),
  },
  (t) => [
    index('tool_calls_run_idx').on(t.orgId, t.runId, t.createdAt),
    index('tool_calls_reuse_idx').on(t.runId, t.agentCallId, t.sqlHash),
  ],
)

export const approvals = pgTable(
  'approvals',
  {
    id: uuid('id').primaryKey(),
    orgId: orgId(),
    runId: uuid('run_id')
      .notNull()
      .references(() => runs.id, { onDelete: 'cascade' }),
    toolCallId: uuid('tool_call_id')
      .notNull()
      .unique()
      .references(() => toolCalls.id, { onDelete: 'cascade' }),
    requestedForUserId: uuid('requested_for_user_id')
      .notNull()
      .references(() => user.id),
    sql: text('sql').notNull(),
    sqlHash: text('sql_hash').notNull(),
    reasons: text('reasons').array().notNull(),
    estimate: jsonb('estimate').notNull(),
    status: approvalStatus('status').notNull().default('pending'),
    decidedBy: uuid('decided_by'),
    decidedAt: tsz('decided_at'),
    decisionReason: text('decision_reason'),
    expiresAt: tsz('expires_at').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('approvals_one_pending_per_run').on(t.runId).where(sql`${t.status} = 'pending'`),
    index('approvals_run_idx').on(t.orgId, t.runId),
  ],
)

export const queryResults = pgTable(
  'query_results',
  {
    id: uuid('id').primaryKey(),
    orgId: orgId(),
    toolCallId: uuid('tool_call_id')
      .notNull()
      .unique()
      .references(() => toolCalls.id, { onDelete: 'cascade' }),
    dataSourceId: uuid('data_source_id')
      .notNull()
      .references(() => dataSources.id),
    sqlText: text('sql_text').notNull(),
    sqlHash: text('sql_hash').notNull(),
    executedAs: text('executed_as').notNull(),
    columns: jsonb('columns').$type<ResultColumn[]>().notNull(),
    /** At most 100 rows, masked. Full result sets are never stored. */
    preview: jsonb('preview').notNull(),
    rowCount: bigint('row_count', { mode: 'number' }).notNull(),
    truncated: boolean('truncated').notNull(),
    bytesRead: bigint('bytes_read', { mode: 'number' }).notNull().default(0),
    elapsedMs: integer('elapsed_ms').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('query_results_org_idx').on(t.orgId, t.createdAt)],
)

/** Append-only (app_user has INSERT and SELECT only). */
export const auditLog = pgTable(
  'audit_log',
  {
    id: uuid('id').primaryKey(),
    orgId: orgId(),
    actorType: text('actor_type').notNull(),
    actorId: text('actor_id').notNull(),
    action: text('action').notNull(),
    targetType: text('target_type').notNull(),
    targetId: text('target_id').notNull(),
    metadata: jsonb('metadata').notNull().default(sql`'{}'::jsonb`),
    createdAt: createdAt(),
  },
  (t) => [index('audit_log_org_idx').on(t.orgId, t.createdAt.desc())],
)

export const TENANT_TABLES = [
  'data_sources',
  'projects',
  'conversations',
  'messages',
  'runs',
  'run_events',
  'tool_calls',
  'approvals',
  'query_results',
  'audit_log',
] as const
