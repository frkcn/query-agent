import { ApprovalDecisionBody, isTerminalRunStatus } from '@qa/contracts'
import { approvals, casRun, runs, withTenant } from '@qa/db'
import { CancelBus, cancelUnleasedRun, decideApproval, StaleStateError } from '@qa/events'
import { eq } from 'drizzle-orm'
import { Router } from 'express'
import type { AppDeps } from '../app.ts'
import { roleAtLeast } from '../auth.ts'
import { loadReadable } from '../conversations.ts'
import { HttpError, notFound } from '../errors.ts'
import { ctxOf, type RequestContext, requireRole } from '../middleware.ts'

/** Stop and approve: the run's creator, or an admin/owner of the org (decision 10). */
function assertCanControl(ctx: RequestContext, createdBy: string) {
  if (createdBy !== ctx.userId && !roleAtLeast(ctx.role, 'admin')) {
    throw new HttpError(403, 'forbidden', 'only the run creator or an admin can do this')
  }
}

export function commandRoutes(deps: AppDeps) {
  const r = Router()
  const control = { db: deps.db, store: deps.store, queue: deps.queue }

  async function loadRun(ctx: RequestContext, runId: string) {
    return withTenant(deps.db, ctx, async (tx) => {
      const [run] = await tx.select().from(runs).where(eq(runs.id, runId))
      if (!run) throw notFound('run')
      await loadReadable(tx, run.conversationId, ctx)
      return run
    })
  }

  /**
   * Idempotent Stop. A running run moves to `cancelling` and its worker is told over pub/sub (the
   * lease renewer is the backstop); it finalizes with the partial answer. A run nobody executes
   * (waiting, queued, awaiting approval) is cancelled right here. Repeats return the current state.
   */
  r.post('/runs/:id/cancel', requireRole('member'), async (req, res) => {
    const ctx = ctxOf(req)
    const runId = req.params.id as string
    for (let i = 0; i < 5; i++) {
      const run = await loadRun(ctx, runId)
      assertCanControl(ctx, run.createdByUserId)
      if (isTerminalRunStatus(run.status)) {
        res.status(200).json({ status: run.status })
        return
      }
      if (run.status === 'cancelling') {
        res.status(202).json({ status: 'cancelling' })
        return
      }
      if (run.status === 'running') {
        const row = await withTenant(deps.db, ctx, (tx) =>
          casRun(
            tx,
            { runId, from: ['running'] },
            {
              status: 'cancelling',
              cancelRequestedAt: new Date(),
              cancelRequestedBy: ctx.userId,
            },
          ),
        )
        if (!row) continue
        await CancelBus.publish(deps.redis, runId)
        res.status(202).json({ status: 'cancelling' })
        return
      }
      try {
        await cancelUnleasedRun(control, run, ctx.userId)
        res.status(200).json({ status: 'cancelled' })
        return
      } catch (e) {
        if (!(e instanceof StaleStateError)) throw e
      }
    }
    throw new HttpError(409, 'conflict_active_run', 'run kept changing; try again')
  })

  r.post('/approvals/:id', requireRole('member'), async (req, res) => {
    const ctx = ctxOf(req)
    const body = ApprovalDecisionBody.parse(req.body)
    const approvalId = req.params.id as string
    const run = await withTenant(deps.db, ctx, async (tx) => {
      const [row] = await tx
        .select({ run: runs })
        .from(approvals)
        .innerJoin(runs, eq(runs.id, approvals.runId))
        .where(eq(approvals.id, approvalId))
      if (!row) throw notFound('approval')
      await loadReadable(tx, row.run.conversationId, ctx)
      return row.run
    })
    assertCanControl(ctx, run.createdByUserId)

    let out: Awaited<ReturnType<typeof decideApproval>>
    try {
      out = await decideApproval(control, {
        orgId: ctx.orgId,
        approvalId,
        decision: body.decision,
        by: ctx.userId,
        ...(body.reason ? { reason: body.reason } : {}),
      })
    } catch (e) {
      if (e instanceof StaleStateError)
        throw new HttpError(409, 'approval_already_decided', e.message)
      throw e
    }
    const status = body.decision === 'approve' ? 'approved' : 'rejected'
    if (out.kind === 'decided' || out.kind === 'same') {
      res.status(200).json({ status })
      return
    }
    if (out.kind === 'expired') throw new HttpError(409, 'approval_expired', 'the approval expired')
    throw new HttpError(409, 'approval_already_decided', `already ${out.status}`)
  })

  return r
}
