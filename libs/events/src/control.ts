import { textContent } from '@qa/contracts'
import {
  approvals,
  casRun,
  type Db,
  messages,
  type PromotedRun,
  promoteNextWaiting,
  type RunRow,
  runs,
  type Tx,
  toolCalls,
  withTenant,
} from '@qa/db'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { openRunWriter } from './open.ts'
import { enqueueRun, type RunQueue } from './queue.ts'
import type { RunStreamStore } from './store.ts'
import { type EventInput, LeaseLostError, type RunEventWriter } from './writer.ts'

/**
 * Control-plane transitions for runs no worker is executing right now: cancel a waiting, queued
 * or paused run; decide or expire an approval; finish a cancel whose worker died. Each one is a
 * single fenced transaction (CAS on status) through a writer at the run's attempt, so it cannot
 * race a worker acquiring the same run.
 */
export interface ControlDeps {
  db: Db
  store: RunStreamStore
  queue: RunQueue
}

/** The CAS matched nothing: the run moved on (a worker took it, or someone decided first). */
export class StaleStateError extends Error {
  override name = 'StaleStateError'
}

const OPEN_TOOL_STATUSES = ['requested', 'awaiting_approval', 'running'] as const

async function closeOpenToolCalls(tx: Tx, runId: string) {
  await tx
    .update(toolCalls)
    .set({ status: 'cancelled', finishedAt: sql`now()` })
    .where(and(eq(toolCalls.runId, runId), inArray(toolCalls.status, [...OPEN_TOOL_STATUSES])))
}

async function finishMessage(
  tx: Tx,
  run: RunRow,
  after: RunEventWriter['state'],
  status: 'cancelled',
  attempt: number,
) {
  await tx
    .update(messages)
    .set({
      parts: after.parts,
      textContent: textContent(after.parts),
      status,
      snapshotSeq: after.lastSeq,
      snapshotAttempt: attempt,
      updatedAt: sql`now()`,
    })
    .where(eq(messages.id, run.assistantMessageId))
}

async function afterTerminal(deps: ControlDeps, runId: string, promoted: PromotedRun | null) {
  await deps.store.finish(runId)
  if (promoted) {
    await enqueueRun(
      deps.queue,
      { runId: promoted.runId, orgId: promoted.orgId, reason: 'initial' },
      promoted.attempt,
    )
  }
}

async function guarded(fn: () => Promise<void>) {
  try {
    await fn()
  } catch (e) {
    if (e instanceof LeaseLostError) throw new StaleStateError(e.message)
    throw e
  }
}

/** Stop a run that is waiting, queued or awaiting approval. The API is the writer here. */
export async function cancelUnleasedRun(deps: ControlDeps, run: RunRow, by: string): Promise<void> {
  const from = run.status
  if (from !== 'waiting' && from !== 'queued' && from !== 'awaiting_approval') {
    throw new StaleStateError(`run is ${from}`)
  }
  const writer = await openRunWriter(deps, run)
  const pending =
    from === 'awaiting_approval'
      ? await withTenant(deps.db, { orgId: run.orgId }, async (tx) => {
          const [a] = await tx
            .select({ id: approvals.id })
            .from(approvals)
            .where(and(eq(approvals.runId, run.id), eq(approvals.status, 'pending')))
          return a
        })
      : undefined
  const events: EventInput[] = []
  if (pending) {
    events.push({
      type: 'approval.resolved',
      data: { approvalId: pending.id, decision: 'rejected', by, reason: 'run_cancelled' },
    })
  }
  events.push(
    {
      type: 'message.completed',
      data: { messageId: run.assistantMessageId, status: 'cancelled', durationMs: 0 },
    },
    { type: 'run.cancelled', data: { by, partialSaved: writer.state.parts.length > 0 } },
  )
  let promoted: PromotedRun | null = null
  await guarded(async () => {
    await writer.transition(events, async (tx, after) => {
      const row = await casRun(
        tx,
        { runId: run.id, from: [from], attempt: run.attempt },
        {
          status: 'cancelled',
          finishedAt: new Date(),
          cancelRequestedAt: new Date(),
          cancelRequestedBy: by,
        },
      )
      if (!row) throw new LeaseLostError('run changed while cancelling')
      if (pending) {
        await tx
          .update(approvals)
          .set({
            status: 'rejected',
            decidedBy: by,
            decidedAt: new Date(),
            decisionReason: 'run_cancelled',
          })
          .where(and(eq(approvals.id, pending.id), eq(approvals.status, 'pending')))
      }
      await closeOpenToolCalls(tx, run.id)
      await finishMessage(tx, run, after, 'cancelled', run.attempt)
      // A cancelled waiting run never held the conversation's active slot.
      if (from !== 'waiting') promoted = await promoteNextWaiting(tx, run.conversationId)
    })
  })
  await afterTerminal(deps, run.id, promoted)
}

export type ApprovalDecision = 'approve' | 'reject'

export type DecideResult =
  | { kind: 'decided' }
  | { kind: 'same'; status: string }
  | { kind: 'conflict'; status: string }
  | { kind: 'expired' }

/**
 * Approve or reject (compare-and-set pending -> decided). Either way the run goes back to
 * queued: approve resumes with the approved call, reject resumes with a `rejected` tool result
 * so the agent decides what to do next (decision 2). Repeating the same decision is a no-op.
 */
export async function decideApproval(
  deps: ControlDeps,
  a: { orgId: string; approvalId: string; decision: ApprovalDecision; by: string; reason?: string },
): Promise<DecideResult> {
  const target = a.decision === 'approve' ? 'approved' : 'rejected'
  const loaded = await withTenant(deps.db, { orgId: a.orgId }, async (tx) => {
    const [ap] = await tx.select().from(approvals).where(eq(approvals.id, a.approvalId))
    if (!ap) return null
    const [run] = await tx.select().from(runs).where(eq(runs.id, ap.runId))
    return run ? { ap, run } : null
  })
  if (!loaded) throw new StaleStateError('approval not found')
  const { ap, run } = loaded
  if (ap.status === target) return { kind: 'same', status: ap.status }
  if (ap.status === 'expired') return { kind: 'expired' }
  if (ap.status !== 'pending') return { kind: 'conflict', status: ap.status }
  if (ap.expiresAt.getTime() <= Date.now()) return { kind: 'expired' }

  const writer = await openRunWriter(deps, run)
  await guarded(async () => {
    await writer.transition(
      [
        {
          type: 'approval.resolved',
          data: {
            approvalId: ap.id,
            decision: target,
            by: a.by,
            ...(a.reason ? { reason: a.reason } : {}),
          },
        },
        { type: 'run.status', data: { status: 'queued' } },
      ],
      async (tx, after) => {
        const decided = await tx
          .update(approvals)
          .set({
            status: target,
            decidedBy: a.by,
            decidedAt: new Date(),
            ...(a.reason ? { decisionReason: a.reason } : {}),
          })
          .where(
            and(eq(approvals.id, ap.id), eq(approvals.status, 'pending'), sql`expires_at > now()`),
          )
          .returning({ id: approvals.id })
        if (decided.length === 0) throw new LeaseLostError('approval changed')
        const row = await casRun(
          tx,
          { runId: run.id, from: ['awaiting_approval'], attempt: run.attempt },
          { status: 'queued' },
        )
        if (!row) throw new LeaseLostError('run left awaiting_approval')
        await tx
          .update(toolCalls)
          .set(
            a.decision === 'approve'
              ? { status: 'requested' }
              : {
                  status: 'rejected',
                  finishedAt: sql`now()`,
                  result: { status: 'rejected', ...(a.reason ? { reason: a.reason } : {}) },
                },
          )
          .where(eq(toolCalls.id, ap.toolCallId))
        await tx
          .update(messages)
          .set({ parts: after.parts, snapshotSeq: after.lastSeq, snapshotAttempt: run.attempt })
          .where(eq(messages.id, run.assistantMessageId))
      },
    )
  })
  await enqueueRun(deps.queue, { runId: run.id, orgId: run.orgId, reason: 'resume' }, run.attempt)
  return { kind: 'decided' }
}

/** Approval TTL elapsed with no decision: the run ends as timed_out. No-op if already decided. */
export async function expireApproval(
  deps: ControlDeps,
  a: { orgId: string; approvalId: string },
): Promise<boolean> {
  const loaded = await withTenant(deps.db, { orgId: a.orgId }, async (tx) => {
    const [ap] = await tx.select().from(approvals).where(eq(approvals.id, a.approvalId))
    if (ap?.status !== 'pending') return null
    const [run] = await tx.select().from(runs).where(eq(runs.id, ap.runId))
    return run?.status === 'awaiting_approval' ? { ap, run } : null
  })
  if (!loaded) return false
  const { ap, run } = loaded
  const writer = await openRunWriter(deps, run)
  let promoted: PromotedRun | null = null
  try {
    await guarded(async () => {
      await writer.transition(
        [
          { type: 'approval.resolved', data: { approvalId: ap.id, decision: 'expired', by: null } },
          {
            type: 'message.completed',
            data: { messageId: run.assistantMessageId, status: 'cancelled', durationMs: 0 },
          },
          { type: 'run.timed_out', data: { reason: 'approval_expired' } },
        ],
        async (tx, after) => {
          const expired = await tx
            .update(approvals)
            .set({ status: 'expired' })
            .where(and(eq(approvals.id, ap.id), eq(approvals.status, 'pending')))
            .returning({ id: approvals.id })
          if (expired.length === 0) throw new LeaseLostError('approval was decided')
          const row = await casRun(
            tx,
            { runId: run.id, from: ['awaiting_approval'], attempt: run.attempt },
            { status: 'timed_out', finishedAt: new Date() },
          )
          if (!row) throw new LeaseLostError('run left awaiting_approval')
          await closeOpenToolCalls(tx, run.id)
          await finishMessage(tx, run, after, 'cancelled', run.attempt)
          promoted = await promoteNextWaiting(tx, run.conversationId)
        },
      )
    })
  } catch (e) {
    if (e instanceof StaleStateError) return false
    throw e
  }
  await afterTerminal(deps, run.id, promoted)
  return true
}

/**
 * A worker died while cancelling. The reaper finishes the cancel itself: it takes the next
 * attempt (fencing the dead worker everywhere) and writes the terminal events.
 */
export async function finishOrphanedCancel(deps: ControlDeps, run: RunRow): Promise<boolean> {
  if (run.status !== 'cancelling') return false
  const next = run.attempt + 1
  const writer = await openRunWriter(deps, run, { attempt: next })
  let promoted: PromotedRun | null = null
  try {
    await guarded(async () => {
      await writer.transition(
        [
          {
            type: 'message.completed',
            data: { messageId: run.assistantMessageId, status: 'cancelled', durationMs: 0 },
          },
          {
            type: 'run.cancelled',
            data: { by: run.cancelRequestedBy, partialSaved: writer.state.parts.length > 0 },
          },
        ],
        async (tx, after) => {
          const row = await tx
            .update(runs)
            .set({
              status: 'cancelled',
              attempt: next,
              finishedAt: new Date(),
              workerId: null,
              leaseUntil: null,
              updatedAt: sql`now()`,
            })
            .where(
              and(
                eq(runs.id, run.id),
                eq(runs.status, 'cancelling'),
                eq(runs.attempt, run.attempt),
                sql`lease_until < now()`,
              ),
            )
            .returning({ id: runs.id })
          if (row.length === 0) throw new LeaseLostError('cancel finished elsewhere')
          await closeOpenToolCalls(tx, run.id)
          await finishMessage(tx, run, after, 'cancelled', next)
          promoted = await promoteNextWaiting(tx, run.conversationId)
        },
      )
    })
  } catch (e) {
    if (e instanceof StaleStateError) return false
    throw e
  }
  await afterTerminal(deps, run.id, promoted)
  return true
}
