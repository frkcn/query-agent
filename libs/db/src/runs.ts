import type { RunStatus } from '@qa/contracts'
import { and, asc, eq, inArray, sql } from 'drizzle-orm'
import type { Tx } from './client.ts'
import { messages, runs } from './schema/app.ts'

export type RunRow = typeof runs.$inferSelect

/**
 * Compare-and-set on a run (invariant 2): only applies when the run is in one of `from` and, if
 * given, still at `attempt`. Returns null when it matched nothing, which for a worker means it
 * lost the lease.
 */
export async function casRun(
  tx: Tx,
  where: { runId: string; from: RunStatus[]; attempt?: number },
  patch: Partial<typeof runs.$inferInsert>,
): Promise<RunRow | null> {
  const conds = [eq(runs.id, where.runId), inArray(runs.status, where.from)]
  if (where.attempt !== undefined) conds.push(eq(runs.attempt, where.attempt))
  const [row] = await tx
    .update(runs)
    .set({ ...patch, updatedAt: sql`now()` })
    .where(and(...conds))
    .returning()
  return row ?? null
}

export interface PromotedRun {
  runId: string
  orgId: string
  userId: string
  attempt: number
}

/**
 * Double-send queue: after a run ends, the oldest waiting run of the conversation becomes
 * queued. Call it in the same transaction as the terminal transition; enqueue after commit.
 */
export async function promoteNextWaiting(
  tx: Tx,
  conversationId: string,
): Promise<PromotedRun | null> {
  const [next] = await tx
    .select({ id: runs.id, assistantMessageId: runs.assistantMessageId })
    .from(runs)
    .where(and(eq(runs.conversationId, conversationId), eq(runs.status, 'waiting')))
    .orderBy(asc(runs.createdAt), asc(runs.id))
    .limit(1)
    .for('update', { skipLocked: true })
  if (!next) return null
  const row = await casRun(tx, { runId: next.id, from: ['waiting'] }, { status: 'queued' })
  if (!row) return null
  await tx
    .update(messages)
    .set({ status: 'streaming', updatedAt: sql`now()` })
    .where(eq(messages.id, next.assistantMessageId))
  return { runId: row.id, orgId: row.orgId, userId: row.createdByUserId, attempt: row.attempt }
}
