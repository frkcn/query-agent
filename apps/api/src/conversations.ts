import { ACTIVE_RUN_STATUSES } from '@qa/contracts'
import { conversations, messages, runs, type Tx } from '@qa/db'
import { and, asc, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm'
import { HttpError, notFound } from './errors.ts'
import type { RequestContext } from './middleware.ts'

/**
 * Loads a conversation the caller may read: their own, or one shared with the org. RLS already
 * limits rows to the caller's org; visibility is the second check. Anything else is a 404.
 */
export async function loadReadable(
  tx: Tx,
  id: string,
  ctx: RequestContext,
  opts: { lock?: boolean } = {},
) {
  const q = tx
    .select()
    .from(conversations)
    .where(
      and(
        eq(conversations.id, id),
        isNull(conversations.deletedAt),
        or(eq(conversations.ownerUserId, ctx.userId), eq(conversations.visibility, 'org')),
      ),
    )
  const [row] = opts.lock ? await q.for('update') : await q
  if (!row) throw notFound('conversation')
  return row
}

/** Only the creator writes to a conversation; org members who can read it get 403. */
export async function loadWritable(tx: Tx, id: string, ctx: RequestContext) {
  const row = await loadReadable(tx, id, ctx, { lock: true })
  if (row.ownerUserId !== ctx.userId)
    throw new HttpError(403, 'forbidden', 'read-only conversation')
  return row
}

export async function runsOf(tx: Tx, conversationId: string) {
  const [active] = await tx
    .select()
    .from(runs)
    .where(
      and(eq(runs.conversationId, conversationId), inArray(runs.status, [...ACTIVE_RUN_STATUSES])),
    )
  const waiting = await tx
    .select({ id: runs.id })
    .from(runs)
    .where(and(eq(runs.conversationId, conversationId), eq(runs.status, 'waiting')))
    .orderBy(asc(runs.createdAt), asc(runs.id))
  return { active: active ?? null, waitingRunIds: waiting.map((w) => w.id) }
}

/** The active branch, root first: walk parent links up from the active leaf. */
export async function activePath(
  tx: Tx,
  conversationId: string,
  leafId: string | null,
  limit = 200,
) {
  if (!leafId) return []
  const res = await tx.execute<{ id: string }>(sql`
    with recursive path as (
      select id, parent_message_id, 0 as depth from messages where id = ${leafId}
      union all
      select m.id, m.parent_message_id, p.depth + 1
      from messages m join path p on m.id = p.parent_message_id
      where p.depth < ${limit}
    )
    select id from path order by depth desc`)
  const ids = res.rows.map((r) => r.id)
  if (ids.length === 0) return []
  const rows = await tx.select().from(messages).where(inArray(messages.id, ids))
  const runRows = await tx.select().from(runs).where(inArray(runs.assistantMessageId, ids))
  // Siblings for the branch switcher: same parent and role, oldest first.
  const family = await tx
    .select({ id: messages.id, parent: messages.parentMessageId, role: messages.role })
    .from(messages)
    .where(and(eq(messages.conversationId, conversationId), isNull(messages.deletedAt)))
    .orderBy(asc(messages.createdAt), asc(messages.id))
  const siblingsOf = (m: { parentMessageId: string | null; role: string }) =>
    family.filter((f) => f.parent === m.parentMessageId && f.role === m.role).map((f) => f.id)
  const byId = new Map(rows.map((m) => [m.id, m]))
  const runByMessage = new Map(runRows.map((r) => [r.assistantMessageId, r]))
  return ids.flatMap((id) => {
    const m = byId.get(id)
    return m ? [{ message: m, run: runByMessage.get(id) ?? null, siblingIds: siblingsOf(m) }] : []
  })
}

/** The newest continuation under a message: at each level, follow the latest child. */
export async function latestLeafUnder(tx: Tx, messageId: string): Promise<string> {
  let cur = messageId
  for (let i = 0; i < 200; i++) {
    const [child] = await tx
      .select({ id: messages.id })
      .from(messages)
      .where(and(eq(messages.parentMessageId, cur), isNull(messages.deletedAt)))
      .orderBy(desc(messages.createdAt), desc(messages.id))
      .limit(1)
    if (!child) return cur
    cur = child.id
  }
  return cur
}
