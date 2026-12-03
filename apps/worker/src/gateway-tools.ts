import { newId, type ResultColumn } from '@qa/contracts'
import {
  approvals,
  auditLog,
  casRun,
  conversations,
  type Db,
  dataSources,
  member,
  messages,
  queryResults,
  type ToolResultSummary,
  toolCalls,
  withTenant,
} from '@qa/db'
import { type ApprovalTimeoutQueue, enqueueApprovalTimeout, LeaseLostError } from '@qa/events'
import {
  type GatewayDataSource,
  GatewayError,
  type QueryOutcome,
  sqlHash,
  type ToolGateway,
} from '@qa/tool-gateway'
import { and, asc, desc, eq, inArray, lt, sql } from 'drizzle-orm'
import {
  ToolAccessError,
  type ToolCallRequest,
  type ToolContext,
  type ToolOutcome,
  type ToolRunner,
} from './tools.ts'

/** Rows the agent sees in its next step, and rows inlined in the stream. */
const AGENT_ROWS = 20

async function loadDataSource(
  db: Db,
  ctx: ToolContext,
  secrets: Record<string, string | undefined>,
): Promise<GatewayDataSource> {
  const ds = await withTenant(db, ctx, async (tx) => {
    const [conv] = await tx
      .select({ dataSourceId: conversations.dataSourceId })
      .from(conversations)
      .where(eq(conversations.id, ctx.conversationId))
    const rows = await tx
      .select()
      .from(dataSources)
      .where(
        and(
          eq(dataSources.status, 'active'),
          conv?.dataSourceId ? eq(dataSources.id, conv.dataSourceId) : undefined,
        ),
      )
      .orderBy(asc(dataSources.createdAt))
      .limit(1)
    return rows[0]
  })
  if (!ds) throw new GatewayError('query_failed', 'no active data source for this organization')
  const password = secrets[ds.config.secretEnv]
  if (!password)
    throw new GatewayError('query_failed', `secret ${ds.config.secretEnv} is not configured`)
  return {
    id: ds.id,
    user: ds.config.user,
    password,
    database: ds.config.database,
    tableAllowlist: ds.tableAllowlist,
    maskedColumns: ds.maskedColumns,
    approvalRowThreshold: ds.approvalRowThreshold,
  }
}

export interface GatewayToolsOptions {
  gateway: ToolGateway
  db: Db
  secrets: Record<string, string | undefined>
  approvalQueue: ApprovalTimeoutQueue
  approvalTtlMs: number
}

const result = (r: ToolOutcome & { kind: 'result' }) => r

/**
 * Runs SQL tool calls through the Tool Gateway (invariant 8). Every call gets a tool_calls row
 * whose id is also the ClickHouse query_id; results land in query_results (≤100 masked rows) and
 * the audit log. Approval is gateway policy (invariant 9): a call that needs one pauses the run.
 * After a failover, a call already answered for this run is reused instead of hitting the
 * warehouse again, and an approved call runs without asking twice.
 */
export function createGatewayTools(opts: GatewayToolsOptions): ToolRunner {
  const { gateway: gw, db, secrets } = opts
  return {
    async run(ctx: ToolContext, call: ToolCallRequest): Promise<ToolOutcome> {
      const { writer } = ctx
      const hash = sqlHash(call.sql)
      const started = {
        name: 'run_sql' as const,
        sql: call.sql,
        purpose: call.purpose,
        ...(call.stepId ? { stepId: call.stepId } : {}),
      }

      const [m] = await db
        .select({ id: member.id })
        .from(member)
        .where(and(eq(member.organizationId, ctx.orgId), eq(member.userId, ctx.userId)))
      if (!m) throw new ToolAccessError('run creator is no longer a member of the organization')

      const prior = await withTenant(db, ctx, async (tx) => {
        const done = await tx
          .select({ tc: toolCalls, qr: queryResults })
          .from(toolCalls)
          .innerJoin(queryResults, eq(queryResults.toolCallId, toolCalls.id))
          .where(
            and(
              eq(toolCalls.runId, ctx.runId),
              eq(toolCalls.agentCallId, call.callId),
              eq(toolCalls.sqlHash, hash),
              eq(toolCalls.status, 'succeeded'),
            ),
          )
          .limit(1)
        const [open] = await tx
          .select()
          .from(toolCalls)
          .where(
            and(
              eq(toolCalls.runId, ctx.runId),
              eq(toolCalls.agentCallId, call.callId),
              eq(toolCalls.sqlHash, hash),
              inArray(toolCalls.status, ['requested', 'awaiting_approval']),
            ),
          )
          .orderBy(desc(toolCalls.createdAt))
          .limit(1)
        const [approved] = await tx
          .select({ id: approvals.id })
          .from(approvals)
          .where(
            and(
              eq(approvals.runId, ctx.runId),
              eq(approvals.sqlHash, hash),
              eq(approvals.status, 'approved'),
            ),
          )
          .limit(1)
        return { done: done[0], open, approved: approved !== undefined }
      })

      if (prior.done?.tc.result) {
        const { tc, qr } = prior.done
        await writer.emit('tool_call.started', { toolCallId: tc.id, ...started })
        await writer.emit('tool_call.result', {
          toolCallId: tc.id,
          status: 'succeeded',
          queryResultId: qr.id,
          columns: qr.columns,
          preview: ((qr.preview as ToolResultSummary['rows']) ?? []).slice(0, AGENT_ROWS),
          rowCount: qr.rowCount,
          truncated: qr.truncated,
        })
        return {
          kind: 'result',
          result: { callId: call.callId, name: 'run_sql', ...(tc.result as ToolResultSummary) },
        }
      }

      // A call that paused for approval comes back under the same id.
      const toolCallId = prior.open?.id ?? newId()
      if (!prior.open) {
        // A query a dead attempt left running in the warehouse is killed, not adopted.
        const zombies = await withTenant(db, ctx, (tx) =>
          tx
            .update(toolCalls)
            .set({ status: 'cancelled', finishedAt: sql`now()` })
            .where(
              and(
                eq(toolCalls.runId, ctx.runId),
                eq(toolCalls.status, 'running'),
                lt(toolCalls.attempt, ctx.attempt),
              ),
            )
            .returning({ id: toolCalls.id }),
        )
        for (const z of zombies) await gw.killQuery(z.id)
        await withTenant(db, ctx, (tx) =>
          tx.insert(toolCalls).values({
            id: toolCallId,
            orgId: ctx.orgId,
            runId: ctx.runId,
            messageId: ctx.messageId,
            attempt: ctx.attempt,
            agentCallId: call.callId,
            name: 'run_sql',
            args: {
              sql: call.sql,
              purpose: call.purpose,
              ...(call.stepId ? { stepId: call.stepId } : {}),
            },
            sql: call.sql,
            sqlHash: hash,
            status: 'requested',
          }),
        )
      }
      await writer.emit('tool_call.started', { toolCallId, ...started })

      const finish = async (
        status: 'failed' | 'cancelled',
        error: { code: string; message: string },
      ): Promise<ToolOutcome> => {
        const summary: ToolResultSummary = { status: 'failed', error }
        await withTenant(db, ctx, (tx) =>
          tx
            .update(toolCalls)
            .set({ status, error, result: summary, finishedAt: sql`now()` })
            .where(eq(toolCalls.id, toolCallId)),
        )
        await writer.emit('tool_call.result', { toolCallId, status, error })
        return result({
          kind: 'result',
          result: { callId: call.callId, name: 'run_sql', ...summary },
        })
      }
      const fromGatewayError = (e: GatewayError) =>
        finish(e.code === 'query_cancelled' ? 'cancelled' : 'failed', {
          code: e.code,
          message: e.message,
        })

      let ds: GatewayDataSource
      try {
        ds = await loadDataSource(db, ctx, secrets)
        await writer.emit('tool_call.progress', { toolCallId, phase: 'validating', elapsedMs: 0 })
        // Re-validated on every attempt, including after an approval.
        const prep = await gw.prepare(ds, call.sql)
        await withTenant(db, ctx, (tx) =>
          tx.update(toolCalls).set({ policy: prep }).where(eq(toolCalls.id, toolCallId)),
        )
        if (prep.action === 'reject') {
          return await finish('failed', { code: 'sql_rejected', message: prep.reasons.join('; ') })
        }
        if (prep.action === 'approve' && !prior.approved) {
          await requestApproval(opts, ctx, {
            toolCallId,
            sql: call.sql,
            sqlHash: hash,
            reasons: prep.reasons,
            estimate: prep.estimate,
          })
          return { kind: 'paused' }
        }
      } catch (e) {
        if (e instanceof GatewayError) return fromGatewayError(e)
        throw e
      }

      await withTenant(db, ctx, (tx) =>
        tx
          .update(toolCalls)
          .set({ status: 'running', startedAt: sql`now()` })
          .where(eq(toolCalls.id, toolCallId)),
      )
      await writer.emit('tool_call.progress', { toolCallId, phase: 'running', elapsedMs: 0 })

      // Stop or a lost lease aborts the signal; the warehouse query is killed, not just abandoned.
      const onAbort = () => void gw.cancel(toolCallId)
      if (ctx.signal.aborted) onAbort()
      ctx.signal.addEventListener('abort', onAbort, { once: true })
      let out: QueryOutcome
      try {
        out = await gw.execute(ds, {
          sql: call.sql,
          toolCallId,
          signal: ctx.signal,
          onProgress: (elapsedMs) =>
            void writer
              .emit('tool_call.progress', { toolCallId, phase: 'running', elapsedMs })
              .catch(() => undefined),
        })
      } catch (e) {
        if (e instanceof GatewayError) return fromGatewayError(e)
        throw e
      } finally {
        ctx.signal.removeEventListener('abort', onAbort)
      }

      const queryResultId = newId()
      const summary: ToolResultSummary = {
        status: 'succeeded',
        columns: out.columns,
        rows: out.preview.slice(0, AGENT_ROWS),
        rowCount: out.rowCount,
      }
      await withTenant(db, ctx, async (tx) => {
        await tx.insert(queryResults).values({
          id: queryResultId,
          orgId: ctx.orgId,
          toolCallId,
          dataSourceId: ds.id,
          sqlText: call.sql,
          sqlHash: hash,
          executedAs: out.executedAs,
          columns: out.columns as ResultColumn[],
          preview: out.preview,
          rowCount: out.rowCount,
          truncated: out.truncated,
          bytesRead: out.bytesRead,
          elapsedMs: out.elapsedMs,
        })
        await tx
          .update(toolCalls)
          .set({ status: 'succeeded', result: summary, finishedAt: sql`now()` })
          .where(eq(toolCalls.id, toolCallId))
        await tx.insert(auditLog).values({
          id: newId(),
          orgId: ctx.orgId,
          actorType: 'worker',
          actorId: ctx.userId,
          action: 'sql.executed',
          targetType: 'tool_call',
          targetId: toolCallId,
          metadata: {
            runId: ctx.runId,
            sqlHash: hash,
            sql: call.sql,
            executedAs: out.executedAs,
            rowCount: out.rowCount,
            bytesRead: out.bytesRead,
            approved: prior.approved,
          },
        })
      })
      await writer.emit('tool_call.result', {
        toolCallId,
        status: 'succeeded',
        queryResultId,
        columns: out.columns,
        preview: out.preview.slice(0, AGENT_ROWS),
        rowCount: out.rowCount,
        truncated: out.truncated,
      })
      return { kind: 'result', result: { callId: call.callId, name: 'run_sql', ...summary } }
    },
  }
}

/**
 * One fenced transaction: approval row, tool call awaiting, run running -> awaiting_approval
 * with the lease released (the worker slot is freed), message snapshot saved. Then the timeout
 * job is scheduled.
 */
async function requestApproval(
  opts: GatewayToolsOptions,
  ctx: ToolContext,
  a: {
    toolCallId: string
    sql: string
    sqlHash: string
    reasons: ('pii_columns' | 'cost' | 'table_outside_allowlist')[]
    estimate: { rows: number; tables: string[] }
  },
) {
  const approvalId = newId()
  const expiresAt = new Date(Date.now() + opts.approvalTtlMs)
  await ctx.writer.transition(
    [
      {
        type: 'approval.requested',
        data: {
          approvalId,
          toolCallId: a.toolCallId,
          sql: a.sql,
          reasons: a.reasons,
          estimate: a.estimate,
          expiresAt: expiresAt.toISOString(),
        },
      },
      { type: 'run.status', data: { status: 'awaiting_approval' } },
    ],
    async (tx, after) => {
      const row = await casRun(
        tx,
        { runId: ctx.runId, from: ['running'], attempt: ctx.attempt },
        { status: 'awaiting_approval', workerId: null, leaseUntil: null },
      )
      if (!row) throw new LeaseLostError('fenced while requesting approval')
      await tx.insert(approvals).values({
        id: approvalId,
        orgId: ctx.orgId,
        runId: ctx.runId,
        toolCallId: a.toolCallId,
        requestedForUserId: ctx.userId,
        sql: a.sql,
        sqlHash: a.sqlHash,
        reasons: a.reasons,
        estimate: a.estimate,
        expiresAt,
      })
      await tx
        .update(toolCalls)
        .set({ status: 'awaiting_approval' })
        .where(eq(toolCalls.id, a.toolCallId))
      await tx
        .update(messages)
        .set({
          parts: after.parts,
          snapshotSeq: after.lastSeq,
          snapshotAttempt: ctx.attempt,
          updatedAt: sql`now()`,
        })
        .where(eq(messages.id, ctx.messageId))
    },
  )
  await enqueueApprovalTimeout(
    opts.approvalQueue,
    { approvalId, runId: ctx.runId, orgId: ctx.orgId },
    opts.approvalTtlMs,
  )
}
