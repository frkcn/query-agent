import { context, propagation, ROOT_CONTEXT, SpanStatusCode, trace } from '@opentelemetry/api'
import {
  type AgentEvent,
  type AgentStepRequest,
  type AgentToolResult,
  initRunState,
  type MessagePart,
  type RunEventData,
  type RunJob,
  textContent,
} from '@qa/contracts'
import { signServiceToken } from '@qa/contracts/service-token'
import {
  casRun,
  messages,
  type PromotedRun,
  promoteNextWaiting,
  runs,
  type Tx,
  toolCalls,
  withTenant,
} from '@qa/db'
import { enqueueRun, LeaseLostError, RunEventWriter } from '@qa/events'
import { runLogger } from '@qa/obs'
import { and, asc, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm'
import {
  AgentHttpError,
  AgentStreamBrokenError,
  AgentTimeoutError,
  streamAgentStep,
} from './agent-client.ts'
import type { WorkerDeps } from './config.ts'
import { ToolAccessError } from './tools.ts'

interface AcquiredRun {
  id: string
  orgId: string
  attempt: number
  lastSeq: number
  conversationId: string
  userMessageId: string
  assistantMessageId: string
  createdByUserId: string
  startedAt: Date
  prevStatus: string
}

type Outcome =
  | { kind: 'done'; usage: { inputTokens: number; outputTokens: number } }
  | { kind: 'failed'; code: string; message: string; retryable: boolean }
  /** The agent stream dropped: retry on a new attempt. */
  | { kind: 'broken'; message: string }
  /** Someone else owns the run now; stop writing. */
  | { kind: 'lost' }
  /** Stop was requested: finalize as cancelled with the partial answer. */
  | { kind: 'cancelled' }
  /** A tool call needs approval; the run released its slot and waits for a decision. */
  | { kind: 'paused' }

/** Abort reason when the user pressed Stop. */
export class CancelRequestedError extends Error {
  override name = 'CancelRequestedError'
}

/**
 * Takes the run if it is queued, or running with an expired lease (failover). Bumps attempt,
 * which fences every write of the previous holder.
 */
async function acquireRun(tx: Tx, runId: string, workerId: string, leaseMs: number) {
  const traceId = trace.getActiveSpan()?.spanContext().traceId ?? null
  const res = await tx.execute<Record<string, unknown>>(sql`
    update runs r
    set status = 'running', attempt = r.attempt + 1, worker_id = ${workerId},
        trace_id = coalesce(${traceId}, r.trace_id),
        lease_until = now() + (${leaseMs} * interval '1 millisecond'),
        started_at = coalesce(r.started_at, now()), updated_at = now()
    from (select id, status as prev_status from runs where id = ${runId} for update) o
    where r.id = o.id
      and (r.status = 'queued' or (r.status = 'running' and r.lease_until < now()))
    returning r.id, r.org_id, r.attempt, r.last_seq, r.conversation_id, r.user_message_id,
              r.assistant_message_id, r.created_by_user_id, r.started_at, o.prev_status`)
  const r = res.rows[0]
  if (!r) return null
  return {
    id: String(r.id),
    orgId: String(r.org_id),
    attempt: Number(r.attempt),
    lastSeq: Number(r.last_seq),
    conversationId: String(r.conversation_id),
    userMessageId: String(r.user_message_id),
    assistantMessageId: String(r.assistant_message_id),
    createdByUserId: String(r.created_by_user_id),
    startedAt: new Date(String(r.started_at)),
    prevStatus: String(r.prev_status),
  } satisfies AcquiredRun
}

/** Text-only active path before the user's message, oldest first. */
async function loadHistory(tx: Tx, userMessageId: string) {
  const res = await tx.execute<{
    role: 'user' | 'assistant'
    text_content: string
    id: string
  }>(sql`
    with recursive path as (
      select id, parent_message_id, role, text_content, status, 0 as depth
      from messages where id = ${userMessageId}
      union all
      select m.id, m.parent_message_id, m.role, m.text_content, m.status, p.depth + 1
      from messages m join path p on m.id = p.parent_message_id
    )
    select id, role, text_content from path
    where status in ('complete', 'cancelled') and text_content <> ''
    order by depth desc`)
  const rows = res.rows
  const user = rows.find((r) => r.id === userMessageId)
  return {
    userText: user?.text_content ?? '',
    history: rows
      .filter((r) => r.id !== userMessageId)
      .map((r) => ({ role: r.role, text: r.text_content })),
  }
}

const tracer = trace.getTracer('qa-worker')

/** One span per run attempt, continuing the trace of whoever enqueued it (send, approve, reaper). */
export function processRun(deps: WorkerDeps, job: RunJob): Promise<void> {
  const parent = job.traceparent
    ? propagation.extract(ROOT_CONTEXT, { traceparent: job.traceparent })
    : ROOT_CONTEXT
  return context.with(parent, () =>
    tracer.startActiveSpan(
      'run',
      { attributes: { 'qa.run_id': job.runId, 'qa.reason': job.reason } },
      async (span) => {
        try {
          await processRunInner(deps, job)
        } catch (e) {
          span.recordException(e as Error)
          span.setStatus({ code: SpanStatusCode.ERROR })
          throw e
        } finally {
          span.end()
        }
      },
    ),
  )
}

async function processRunInner(deps: WorkerDeps, job: RunJob): Promise<void> {
  const { db, store, config } = deps
  const acquired = await withTenant(db, { orgId: job.orgId }, (tx) =>
    acquireRun(tx, job.runId, config.workerId, config.leaseMs),
  )
  if (!acquired) {
    deps.log.debug(
      { runId: job.runId, reason: job.reason },
      'run not acquirable (duplicate or taken)',
    )
    return
  }
  const run = acquired
  const log = runLogger(deps.log, { orgId: run.orgId, runId: run.id, attempt: run.attempt })
  const tenant = { orgId: run.orgId, userId: run.createdByUserId }

  if ((await store.beginAttempt(run.id, run.attempt, run.lastSeq)) !== run.attempt) {
    log.warn('fenced in redis before starting')
    return
  }

  const ctx = await withTenant(db, tenant, async (tx) => {
    const h = await loadHistory(tx, run.userMessageId)
    const [assistant] = await tx
      .select({ parts: messages.parts })
      .from(messages)
      .where(eq(messages.id, run.assistantMessageId))
    const done = await tx
      .select({ agentCallId: toolCalls.agentCallId, result: toolCalls.result })
      .from(toolCalls)
      .where(and(eq(toolCalls.runId, run.id), isNotNull(toolCalls.result)))
      .orderBy(asc(toolCalls.createdAt))
    // A call that paused for approval and was approved: resume runs it before the agent.
    const [pending] = await tx
      .select({ agentCallId: toolCalls.agentCallId, args: toolCalls.args })
      .from(toolCalls)
      .where(
        and(
          eq(toolCalls.runId, run.id),
          eq(toolCalls.status, 'requested'),
          isNull(toolCalls.result),
        ),
      )
      .orderBy(desc(toolCalls.createdAt))
      .limit(1)
    return { ...h, parts: (assistant?.parts ?? []) as MessagePart[], done, pending }
  })

  const kind =
    run.attempt === 1
      ? 'start'
      : run.prevStatus === 'running'
        ? 'failover'
        : job.reason === 'resume'
          ? 'resume'
          : 'retry'
  const resume = kind === 'resume'
  const writer = new RunEventWriter(
    { store, db },
    {
      ...tenant,
      runId: run.id,
      conversationId: run.conversationId,
      messageId: run.assistantMessageId,
      attempt: run.attempt,
    },
    resume
      ? initRunState({ runId: run.id, attempt: 0, lastSeq: 0, parts: ctx.parts })
      : initRunState(),
  )
  // A resumed run continues the transcript; a retry or failover replays it from the start.
  const toolResults: AgentToolResult[] = resume
    ? ctx.done.flatMap((d) =>
        d.result ? [{ callId: d.agentCallId, name: 'run_sql' as const, ...d.result }] : [],
      )
    : []

  const ac = new AbortController()
  const timers: ReturnType<typeof setInterval>[] = []
  const stopTimers = () => {
    for (const t of timers) clearInterval(t)
  }

  const unsubscribe = deps.cancelBus.on(run.id, () => ac.abort(new CancelRequestedError()))
  let outcome: Outcome
  try {
    if (kind === 'start') {
      await writer.emit('run.started', {
        userMessageId: run.userMessageId,
        assistantMessageId: run.assistantMessageId,
      })
    } else {
      await writer.emit('run.attempt_started', { reason: kind, resetParts: !resume })
    }
    log.info({ kind, toolResults: toolResults.length }, 'run acquired')

    timers.push(
      setInterval(
        () => {
          withTenant(db, tenant, (tx) =>
            tx.execute(sql`
            update runs set lease_until = now() + (${config.leaseMs} * interval '1 millisecond')
            where id = ${run.id} and attempt = ${run.attempt} and status in ('running', 'cancelling')
            returning status`),
          )
            .then((r) => {
              const status = (r.rows[0] as { status?: string } | undefined)?.status
              if (!status) ac.abort(new LeaseLostError('lease renew matched nothing'))
              // Backstop for a missed pub/sub message.
              else if (status === 'cancelling' && !ac.signal.aborted)
                ac.abort(new CancelRequestedError())
            })
            .catch((e) => log.warn({ err: e }, 'lease renew failed'))
        },
        Math.max(100, Math.floor(config.leaseMs / 3)),
      ),
      setInterval(() => {
        writer
          .checkpoint()
          .then((ok) => {
            if (!ok) ac.abort(new LeaseLostError('checkpoint fenced'))
          })
          .catch(() => undefined)
      }, config.checkpointMs),
    )

    outcome =
      run.attempt > config.maxAttempts
        ? {
            kind: 'failed',
            code: 'max_attempts_exceeded',
            message: `gave up after ${config.maxAttempts} attempts`,
            retryable: false,
          }
        : await runAgentLoop(deps, {
            run,
            writer,
            ctx,
            toolResults,
            signal: ac.signal,
            log,
            pending: resume ? ctx.pending : undefined,
          })
    await writer.flush()
  } catch (e) {
    if (ac.signal.reason instanceof CancelRequestedError && !(e instanceof LeaseLostError)) {
      outcome = { kind: 'cancelled' }
    } else if (e instanceof LeaseLostError || ac.signal.aborted) outcome = { kind: 'lost' }
    else throw e
  } finally {
    stopTimers()
    unsubscribe()
    writer.close()
  }
  if (ac.signal.reason instanceof CancelRequestedError && outcome.kind !== 'lost') {
    outcome = outcome.kind === 'paused' ? outcome : { kind: 'cancelled' }
  }

  if (outcome.kind === 'paused') {
    log.info('paused for approval; worker slot released')
    return
  }
  if (outcome.kind === 'cancelled') {
    void cancelAgent(deps, run)
    await finalizeCancelled(deps, run, writer)
    log.info('run cancelled')
    return
  }

  if (outcome.kind === 'lost') {
    log.warn('lost the run; stopping without writing')
    return
  }
  if (outcome.kind === 'broken') {
    if (run.attempt < config.maxAttempts) {
      await selfFailover(deps, run)
      log.warn({ message: outcome.message }, 'agent stream broke; retrying on a new attempt')
      return
    }
    outcome = { kind: 'failed', code: 'agent_error', message: outcome.message, retryable: true }
  }
  await finalize(deps, run, writer, outcome)
  log.info({ outcome: outcome.kind }, 'run finished')
}

async function runAgentLoop(
  deps: WorkerDeps,
  a: {
    run: AcquiredRun
    writer: RunEventWriter
    ctx: { userText: string; history: { role: 'user' | 'assistant'; text: string }[] }
    toolResults: AgentToolResult[]
    signal: AbortSignal
    log: ReturnType<typeof runLogger>
    pending?: { agentCallId: string; args: unknown } | undefined
  },
): Promise<Outcome> {
  const { run, writer, signal } = a
  const { config } = deps
  let stepId: string | undefined

  const runTool = async (call: {
    callId: string
    sql: string
    purpose: string
    stepId?: string
  }): Promise<Outcome | null> => {
    await writer.flush()
    try {
      const out = await deps.tools.run(
        {
          writer,
          runId: run.id,
          conversationId: run.conversationId,
          orgId: run.orgId,
          userId: run.createdByUserId,
          messageId: run.assistantMessageId,
          attempt: run.attempt,
          signal,
        },
        call,
      )
      if (out.kind === 'paused') return { kind: 'paused' }
      a.toolResults.push(out.result)
      return null
    } catch (e) {
      if (e instanceof ToolAccessError)
        return { kind: 'failed', code: 'unauthorized', message: e.message, retryable: false }
      throw e
    }
  }

  if (a.pending) {
    const args = a.pending.args as { sql: string; purpose: string; stepId?: string }
    const stop = await runTool({
      callId: a.pending.agentCallId,
      sql: args.sql,
      purpose: args.purpose,
      ...(args.stepId ? { stepId: args.stepId } : {}),
    })
    if (stop) return stop
  }

  for (let i = 0; i < config.maxAgentSteps; i++) {
    if (signal.aborted) throw signal.reason
    const body: AgentStepRequest = {
      v: 1,
      runId: run.id,
      conversationId: run.conversationId,
      attempt: run.attempt,
      input: { userText: a.ctx.userText, history: a.ctx.history },
      toolResults: a.toolResults,
    }
    const token = await signServiceToken(
      { orgId: run.orgId, runId: run.id, attempt: run.attempt },
      config.serviceSecret,
    )
    let terminal: AgentEvent | undefined
    try {
      for await (const frame of streamAgentStep({
        agentUrl: config.agentUrl,
        token,
        body,
        signal,
        idleMs: config.agentIdleMs,
      })) {
        if (frame.kind === 'unknown') {
          a.log.debug({ type: frame.type }, 'ignoring unknown agent event')
          continue
        }
        if (frame.kind === 'invalid') {
          return {
            kind: 'failed',
            code: 'agent_protocol_error',
            message: `invalid ${frame.type} from agent`,
            retryable: false,
          }
        }
        const ev = frame.event
        if (ev.type === 'agent.ping') continue
        if (ev.type === 'agent.step_started') {
          stepId = ev.data.stepId
          await writer.emit('step.started', ev.data)
        } else if (ev.type === 'agent.step_completed') {
          await writer.emit('step.completed', ev.data)
          if (stepId === ev.data.stepId) stepId = undefined
        } else if (ev.type === 'agent.text_delta') {
          writer.delta(ev.data.text)
        } else {
          terminal = ev
          break
        }
      }
    } catch (e) {
      if (e instanceof AgentTimeoutError)
        return { kind: 'failed', code: 'agent_timeout', message: e.message, retryable: true }
      if (e instanceof AgentStreamBrokenError) return { kind: 'broken', message: e.message }
      if (signal.aborted) throw e
      if (e instanceof AgentHttpError && e.status === 409) return { kind: 'lost' }
      if (e instanceof AgentHttpError)
        return { kind: 'failed', code: 'agent_error', message: e.message, retryable: false }
      throw e
    }

    if (!terminal) return { kind: 'broken', message: 'no terminal event' }
    if (terminal.type === 'agent.done') return { kind: 'done', usage: terminal.data.usage }
    if (terminal.type === 'agent.error') return { kind: 'failed', ...terminal.data }
    if (terminal.type === 'agent.tool_call') {
      const stop = await runTool({
        callId: terminal.data.callId,
        sql: terminal.data.args.sql,
        purpose: terminal.data.args.purpose,
        ...(stepId ? { stepId } : {}),
      })
      if (stop) return stop
    }
  }
  return {
    kind: 'failed',
    code: 'agent_error',
    message: `agent used more than ${config.maxAgentSteps} steps`,
    retryable: false,
  }
}

/** Back to queued on the same attempt; the next acquire bumps attempt and replays. */
async function selfFailover(deps: WorkerDeps, run: AcquiredRun) {
  const row = await withTenant(deps.db, { orgId: run.orgId }, (tx) =>
    casRun(
      tx,
      { runId: run.id, from: ['running'], attempt: run.attempt },
      { status: 'queued', workerId: null, leaseUntil: null },
    ),
  )
  if (row) {
    await enqueueRun(deps.queue, { runId: run.id, orgId: run.orgId, reason: 'retry' }, run.attempt)
  }
}

async function finalize(
  deps: WorkerDeps,
  run: AcquiredRun,
  writer: RunEventWriter,
  outcome: Extract<Outcome, { kind: 'done' | 'failed' }>,
) {
  const durationMs = Math.max(0, Date.now() - run.startedAt.getTime())
  const messageStatus = outcome.kind === 'done' ? 'complete' : 'error'
  const terminal:
    | { type: 'run.completed'; data: RunEventData<'run.completed'> }
    | { type: 'run.failed'; data: RunEventData<'run.failed'> } =
    outcome.kind === 'done'
      ? { type: 'run.completed', data: { usage: outcome.usage, durationMs } }
      : {
          type: 'run.failed',
          data: { code: outcome.code, message: outcome.message, retryable: outcome.retryable },
        }
  let promoted: PromotedRun | null = null
  try {
    await writer.transition(
      [
        {
          type: 'message.completed',
          data: { messageId: run.assistantMessageId, status: messageStatus, durationMs },
        },
        terminal,
      ],
      async (tx, after) => {
        const row = await casRun(
          tx,
          { runId: run.id, from: ['running', 'cancelling'], attempt: run.attempt },
          {
            status: outcome.kind === 'done' ? 'completed' : 'failed',
            finishedAt: new Date(),
            workerId: null,
            leaseUntil: null,
            ...(outcome.kind === 'done'
              ? { usage: outcome.usage }
              : {
                  error: {
                    code: outcome.code,
                    message: outcome.message,
                    retryable: outcome.retryable,
                  },
                }),
          },
        )
        if (!row) throw new LeaseLostError('fenced at finalize')
        await tx
          .update(messages)
          .set({
            parts: after.parts,
            textContent: textContent(after.parts),
            status: messageStatus,
            durationMs,
            snapshotSeq: after.lastSeq,
            snapshotAttempt: run.attempt,
            updatedAt: sql`now()`,
          })
          .where(eq(messages.id, run.assistantMessageId))
        promoted = await promoteNextWaiting(tx, run.conversationId)
      },
    )
  } catch (e) {
    if (e instanceof LeaseLostError) return
    throw e
  }
  await deps.store.finish(run.id)
  const next = promoted as PromotedRun | null
  if (next) {
    await enqueueRun(
      deps.queue,
      { runId: next.runId, orgId: next.orgId, reason: 'initial' },
      next.attempt,
    )
  }
}

/** Best effort: tell the agent to stop generating. The worker never waits on it. */
async function cancelAgent(deps: WorkerDeps, run: AcquiredRun) {
  try {
    const token = await signServiceToken(
      { orgId: run.orgId, runId: run.id, attempt: run.attempt },
      deps.config.serviceSecret,
    )
    await fetch(`${deps.config.agentUrl}/v1/runs/${run.id}/cancel`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ attempt: run.attempt }),
      signal: AbortSignal.timeout(2000),
    })
  } catch {
    // The agent stream was already aborted; this only saves the agent some work.
  }
}

/** cancelling -> cancelled, keeping the partial answer; open tool calls end as cancelled. */
async function finalizeCancelled(deps: WorkerDeps, run: AcquiredRun, writer: RunEventWriter) {
  const durationMs = Math.max(0, Date.now() - run.startedAt.getTime())
  const [r] = await withTenant(deps.db, { orgId: run.orgId }, (tx) =>
    tx.select({ by: runs.cancelRequestedBy }).from(runs).where(eq(runs.id, run.id)),
  )
  let promoted: PromotedRun | null = null
  try {
    await writer.transition(
      [
        {
          type: 'message.completed',
          data: { messageId: run.assistantMessageId, status: 'cancelled', durationMs },
        },
        {
          type: 'run.cancelled',
          data: { by: r?.by ?? null, partialSaved: writer.state.parts.length > 0 },
        },
      ],
      async (tx, after) => {
        const row = await casRun(
          tx,
          { runId: run.id, from: ['cancelling'], attempt: run.attempt },
          { status: 'cancelled', finishedAt: new Date(), workerId: null, leaseUntil: null },
        )
        if (!row) throw new LeaseLostError('fenced at cancel')
        await tx
          .update(toolCalls)
          .set({ status: 'cancelled', finishedAt: sql`now()` })
          .where(
            and(
              eq(toolCalls.runId, run.id),
              inArray(toolCalls.status, ['requested', 'awaiting_approval', 'running']),
            ),
          )
        await tx
          .update(messages)
          .set({
            parts: after.parts,
            textContent: textContent(after.parts),
            status: 'cancelled',
            durationMs,
            snapshotSeq: after.lastSeq,
            snapshotAttempt: run.attempt,
            updatedAt: sql`now()`,
          })
          .where(eq(messages.id, run.assistantMessageId))
        promoted = await promoteNextWaiting(tx, run.conversationId)
      },
    )
  } catch (e) {
    if (e instanceof LeaseLostError) return
    throw e
  }
  await deps.store.finish(run.id)
  const next = promoted as PromotedRun | null
  if (next) {
    await enqueueRun(
      deps.queue,
      { runId: next.runId, orgId: next.orgId, reason: 'initial' },
      next.attempt,
    )
  }
}
