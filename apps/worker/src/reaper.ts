import { runJobId } from '@qa/contracts'
import { runs, withTenant } from '@qa/db'
import { enqueueRun, finishOrphanedCancel } from '@qa/events'
import { eq, sql } from 'drizzle-orm'
import type { WorkerDeps } from './config.ts'

const LIVE_JOB_STATES = new Set(['waiting', 'active', 'delayed', 'prioritized', 'waiting-children'])

/**
 * Primary failover path (BullMQ redelivery is only a backup). Finds runs whose lease expired or
 * that sat in `queued` too long, across tenants, through the SECURITY DEFINER function that
 * returns ids only, and re-enqueues them. The worker's CAS decides who actually gets each run.
 */
export async function reap(
  deps: WorkerDeps,
  opts: { queuedAfterMs?: number } = {},
): Promise<number> {
  const queuedAfter = `${opts.queuedAfterMs ?? 30_000} milliseconds`
  const res = await deps.db.execute<{
    run_id: string
    org_id: string
    status: string
    attempt: number
  }>(sql`select * from maint.reaper_candidates(${queuedAfter}::interval)`)
  let n = 0
  for (const c of res.rows) {
    if (c.status === 'queued') {
      const existing = await deps.queue.getJob(runJobId(c.run_id, c.attempt))
      if (existing && LIVE_JOB_STATES.has(await existing.getState())) continue
    }
    if (c.status === 'cancelling') {
      // The worker died mid-cancel: finish the cancel here instead of re-running the agent.
      const [run] = await withTenant(deps.db, { orgId: c.org_id }, (tx) =>
        tx.select().from(runs).where(eq(runs.id, c.run_id)),
      )
      if (run && (await finishOrphanedCancel(deps, run))) {
        deps.log.info({ runId: c.run_id }, 'reaper finished an orphaned cancel')
        n += 1
      }
      continue
    }
    await enqueueRun(
      deps.queue,
      { runId: c.run_id, orgId: c.org_id, reason: 'reaper' },
      c.attempt,
      {
        force: true,
      },
    )
    deps.log.info(
      { runId: c.run_id, status: c.status, attempt: c.attempt },
      'reaper re-enqueued run',
    )
    n += 1
  }
  return n
}
