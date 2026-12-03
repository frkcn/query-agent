import { createHash } from 'node:crypto'
import { ACTIVE_RUN_STATUSES, MAX_WAITING_RUNS, newId } from '@qa/contracts'
import { conversations, messages, type RunRow, runs, type Tx } from '@qa/db'
import { enqueueRun, type RunQueue } from '@qa/events'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { HttpError } from './errors.ts'
import type { RequestContext } from './middleware.ts'

export function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

function pgError(e: unknown): { code?: string; constraint?: string } {
  const err = e as {
    code?: string
    constraint?: string
    cause?: { code?: string; constraint?: string }
  }
  return err.cause ?? err
}

/**
 * The second half of every turn (send, edit, regenerate): the assistant placeholder and its run,
 * inside the caller's transaction. While another run is active the new one waits behind it
 * (decision 11), at most MAX_WAITING_RUNS deep. The conversation's active leaf moves to the new
 * assistant message.
 */
export async function startTurn(
  tx: Tx,
  ctx: RequestContext,
  conversationId: string,
  userMessageId: string,
  opts: { assistantClientId?: string } = {},
) {
  const assistantMessageId = newId()
  const runId = newId()

  const insertTurn = async (status: 'queued' | 'waiting') => {
    const [assistant] = await tx
      .insert(messages)
      .values({
        id: assistantMessageId,
        orgId: ctx.orgId,
        conversationId,
        parentMessageId: userMessageId,
        role: 'assistant',
        status: status === 'queued' ? 'streaming' : 'pending',
        runId,
        ...(opts.assistantClientId ? { clientMessageId: opts.assistantClientId } : {}),
      })
      .returning()
    const [run] = await tx
      .insert(runs)
      .values({
        id: runId,
        orgId: ctx.orgId,
        conversationId,
        userMessageId,
        assistantMessageId,
        createdByUserId: ctx.userId,
        status,
      })
      .returning()
    if (!assistant || !run) throw new Error('insert failed')
    return { assistant, run }
  }

  let turn: Awaited<ReturnType<typeof insertTurn>>
  try {
    // Savepoint: a conflict on the one-active-run index rolls back only this part.
    turn = await tx.transaction(() => insertTurn('queued'))
  } catch (e) {
    const pe = pgError(e)
    if (pe.code !== '23505' || pe.constraint !== 'runs_one_active_per_conversation') throw e
    const [{ n } = { n: 0 }] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(runs)
      .where(and(eq(runs.conversationId, conversationId), eq(runs.status, 'waiting')))
    if (n >= MAX_WAITING_RUNS) {
      const [active] = await tx
        .select({ id: runs.id })
        .from(runs)
        .where(
          and(
            eq(runs.conversationId, conversationId),
            inArray(runs.status, [...ACTIVE_RUN_STATUSES]),
          ),
        )
      throw new HttpError(409, 'queue_full', `at most ${MAX_WAITING_RUNS} messages can wait`, {
        activeRunId: active?.id,
      })
    }
    turn = await insertTurn('waiting')
  }

  await tx
    .update(conversations)
    .set({
      activeLeafMessageId: assistantMessageId,
      lastMessageAt: sql`now()`,
      updatedAt: sql`now()`,
    })
    .where(eq(conversations.id, conversationId))
  return turn
}

/** After commit. If enqueueing fails the reaper picks up the stale queued run (outbox-lite). */
export async function enqueueIfQueued(queue: RunQueue, run: RunRow): Promise<void> {
  if (run.status !== 'queued') return
  await enqueueRun(queue, { runId: run.id, orgId: run.orgId, reason: 'initial' }, 0).catch(
    () => undefined,
  )
}
