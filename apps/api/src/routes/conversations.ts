import {
  CreateConversationBody,
  newId,
  type RunStatus,
  type SearchHit,
  SendMessageBody,
  type SendMessageResponse,
  titleFromText,
  UpdateConversationBody,
} from '@qa/contracts'
import { conversations, messages, projects, runs, withTenant } from '@qa/db'
import { CancelBus, cancelUnleasedRun, StaleStateError } from '@qa/events'
import { and, eq, inArray, isNull, sql } from 'drizzle-orm'
import { Router } from 'express'
import { z } from 'zod'
import type { AppDeps } from '../app.ts'
import { activePath, loadReadable, loadWritable, runsOf } from '../conversations.ts'
import { toConversationDto, toMessageDto } from '../dto.ts'
import { HttpError } from '../errors.ts'
import { ctxOf, requireRole } from '../middleware.ts'
import { enqueueIfQueued, sha256, startTurn } from '../turns.ts'

/** Keyset cursor over (updated_at, id), newest first. Opaque to clients. */
const Cursor = z.object({ u: z.iso.datetime(), i: z.uuid() })
const encodeCursor = (u: string, i: string) =>
  Buffer.from(JSON.stringify({ u, i })).toString('base64url')
function decodeCursor(raw: unknown) {
  if (typeof raw !== 'string' || !raw) return null
  try {
    return Cursor.parse(JSON.parse(Buffer.from(raw, 'base64url').toString()))
  } catch {
    throw new HttpError(400, 'validation_failed', 'bad cursor')
  }
}

/** Undo window for a deleted chat. */
const RESTORE_WINDOW = '10 minutes'

export function conversationRoutes(deps: AppDeps) {
  const { db, queue } = deps
  const r = Router()

  /** The caller's chats, newest first, keyset-paginated (stable while chats move). */
  r.get('/conversations', async (req, res) => {
    const ctx = ctxOf(req)
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 100)
    const cursor = decodeCursor(req.query.cursor)
    const projectId = z
      .uuid()
      .optional()
      .parse(req.query.projectId || undefined)
    const rows = await withTenant(db, ctx, (tx) =>
      tx.execute<{
        id: string
        title: string
        visibility: 'private' | 'org'
        project_id: string | null
        last_message_at: Date | null
        updated_at: Date
        run_status: RunStatus | null
        run_started_at: Date | null
        activity: string | null
      }>(sql`
        select c.id, c.title, c.visibility, c.project_id, c.last_message_at, c.updated_at,
               r.status as run_status, r.started_at as run_started_at,
               (select e.data->>'title' from run_events e
                 where e.run_id = r.id and e.type = 'step.started'
                 order by e.seq desc limit 1) as activity
        from conversations c
        left join lateral (
          select id, status, started_at from runs
          where conversation_id = c.id
            and status in ('queued','running','awaiting_approval','cancelling')
          limit 1
        ) r on true
        where c.owner_user_id = ${ctx.userId} and c.deleted_at is null
          ${cursor ? sql`and (c.updated_at, c.id) < (${cursor.u}::timestamptz, ${cursor.i}::uuid)` : sql``}
          ${projectId ? sql`and c.project_id = ${projectId}` : sql``}
        order by c.updated_at desc, c.id desc
        limit ${limit}`),
    )
    const iso = (d: Date | string | null) => (d ? new Date(d).toISOString() : null)
    const items = rows.rows.map((c) => ({
      id: c.id,
      title: c.title,
      visibility: c.visibility,
      projectId: c.project_id,
      lastMessageAt: iso(c.last_message_at),
      updatedAt: iso(c.updated_at) as string,
      activeRunStatus: c.run_status,
      activeRunStartedAt: iso(c.run_started_at),
      activeRunActivity: c.activity,
    }))
    const last = items.at(-1)
    res.json({
      items,
      nextCursor: items.length === limit && last ? encodeCursor(last.updatedAt, last.id) : null,
    })
  })

  /**
   * Full-text over message text plus trigram over titles, limited to chats the caller can read
   * (their own and org-shared, never deleted). RLS keeps it inside the org.
   */
  r.get('/search', async (req, res) => {
    const ctx = ctxOf(req)
    const q = String(req.query.q ?? '')
      .trim()
      .slice(0, 200)
    if (!q) {
      res.json({ items: [] })
      return
    }
    const rows = await withTenant(db, ctx, (tx) =>
      tx.execute<{
        id: string
        title: string
        snippet: string | null
        updated_at: Date
        rank: number
      }>(sql`
        with visible as (
          select id, title, updated_at from conversations
          where deleted_at is null and (owner_user_id = ${ctx.userId} or visibility = 'org')
        ),
        by_text as (
          select distinct on (m.conversation_id) m.conversation_id as id,
                 ts_headline('simple', m.text_content, websearch_to_tsquery('simple', ${q}),
                             'StartSel=<mark>,StopSel=</mark>,MaxWords=18,MinWords=6') as snippet,
                 ts_rank(m.search_tsv, websearch_to_tsquery('simple', ${q})) as rank
          from messages m join visible v on v.id = m.conversation_id
          where m.deleted_at is null and m.search_tsv @@ websearch_to_tsquery('simple', ${q})
          order by m.conversation_id, rank desc
        ),
        by_title as (
          select id, similarity(title, ${q}) as rank from visible
          where title ilike ${`%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`}
        )
        select v.id, v.title, t.snippet, v.updated_at,
               greatest(coalesce(t.rank, 0), coalesce(b.rank, 0) + 0.5) as rank
        from visible v
        left join by_text t on t.id = v.id
        left join by_title b on b.id = v.id
        where t.id is not null or b.id is not null
        order by rank desc, v.updated_at desc
        limit 20`),
    )
    const items: SearchHit[] = rows.rows.map((r) => ({
      conversationId: r.id,
      title: r.title,
      snippet: r.snippet,
      updatedAt: new Date(r.updated_at).toISOString(),
    }))
    res.json({ items })
  })

  r.post('/conversations', requireRole('member'), async (req, res) => {
    const ctx = ctxOf(req)
    const body = CreateConversationBody.parse(req.body ?? {})
    const id = newId()
    const [row] = await withTenant(db, ctx, (tx) =>
      tx
        .insert(conversations)
        .values({
          id,
          orgId: ctx.orgId,
          ownerUserId: ctx.userId,
          ...(body.title ? { title: body.title, titleSource: 'user' } : {}),
          ...(body.projectId ? { projectId: body.projectId } : {}),
        })
        .returning(),
    )
    if (!row) throw new Error('insert failed')
    res.status(201).json(toConversationDto(row, null, []))
  })

  /**
   * Rename, move to a project, or share with the org. Optimistic concurrency: send
   * `If-Match: <version>` and a stale version gets 412.
   */
  r.patch('/conversations/:id', requireRole('member'), async (req, res) => {
    const ctx = ctxOf(req)
    const body = UpdateConversationBody.parse(req.body)
    const ifMatch = req.get('if-match')
    const dto = await withTenant(db, ctx, async (tx) => {
      const c = await loadWritable(tx, req.params.id as string, ctx)
      if (ifMatch !== undefined && Number(ifMatch) !== c.version) {
        throw new HttpError(412, 'version_conflict', 'the conversation changed; reload and retry')
      }
      if (body.projectId) {
        const [p] = await tx
          .select({ id: projects.id })
          .from(projects)
          .where(
            and(
              eq(projects.id, body.projectId),
              eq(projects.ownerUserId, ctx.userId),
              isNull(projects.deletedAt),
            ),
          )
        if (!p) throw new HttpError(404, 'not_found', 'project not found')
      }
      const [row] = await tx
        .update(conversations)
        .set({
          ...(body.title ? { title: body.title, titleSource: 'user' } : {}),
          ...(body.projectId !== undefined ? { projectId: body.projectId } : {}),
          ...(body.visibility ? { visibility: body.visibility } : {}),
          version: sql`${conversations.version} + 1`,
          updatedAt: sql`now()`,
        })
        .where(eq(conversations.id, c.id))
        .returning()
      if (!row) throw new Error('update failed')
      const { active, waitingRunIds } = await runsOf(tx, row.id)
      return toConversationDto(row, active, waitingRunIds)
    })
    res.json(dto)
  })

  r.get('/conversations/:id', async (req, res) => {
    const ctx = ctxOf(req)
    const dto = await withTenant(db, ctx, async (tx) => {
      const c = await loadReadable(tx, req.params.id as string, ctx)
      const { active, waitingRunIds } = await runsOf(tx, c.id)
      return toConversationDto(c, active, waitingRunIds)
    })
    res.json(dto)
  })

  r.get('/conversations/:id/messages', async (req, res) => {
    const ctx = ctxOf(req)
    const items = await withTenant(db, ctx, async (tx) => {
      const c = await loadReadable(tx, req.params.id as string, ctx)
      const path = await activePath(tx, c.id, c.activeLeafMessageId)
      return path.map((p) => toMessageDto(p.message, p.run, p.siblingIds))
    })
    res.json({ items })
  })

  /**
   * Send (invariant 1): one transaction writes the user message, the assistant placeholder and
   * the run; the job is enqueued after commit. While another run is active the new run waits
   * (decision 11). Retrying with the same clientMessageId returns the same run.
   */
  r.post('/conversations/:id/messages', requireRole('member'), async (req, res) => {
    const ctx = ctxOf(req)
    const body = SendMessageBody.parse(req.body)
    const bodyHash = sha256(body.text)

    const out = await withTenant(db, ctx, async (tx) => {
      const c = await loadWritable(tx, req.params.id as string, ctx)

      const [dupe] = await tx
        .select()
        .from(messages)
        .where(
          and(
            eq(messages.conversationId, c.id),
            eq(messages.clientMessageId, body.clientMessageId),
          ),
        )
      if (dupe) {
        if (dupe.bodyHash !== bodyHash) {
          throw new HttpError(
            422,
            'idempotency_mismatch',
            'clientMessageId reused with a different body',
          )
        }
        const [run] = await tx.select().from(runs).where(eq(runs.userMessageId, dupe.id))
        const [assistant] = run
          ? await tx.select().from(messages).where(eq(messages.id, run.assistantMessageId))
          : []
        if (!run || !assistant) throw new Error('idempotent replay found a partial send')
        return { replay: true as const, userMessage: dupe, assistant, run }
      }

      const [userMessage] = await tx
        .insert(messages)
        .values({
          id: newId(),
          orgId: ctx.orgId,
          conversationId: c.id,
          parentMessageId: c.activeLeafMessageId,
          role: 'user',
          parts: [{ type: 'text', text: body.text }],
          textContent: body.text,
          status: 'complete',
          clientMessageId: body.clientMessageId,
          bodyHash,
          createdByUserId: ctx.userId,
        })
        .returning()
      if (!userMessage) throw new Error('insert failed')
      const turn = await startTurn(tx, ctx, c.id, userMessage.id)
      if (c.activeLeafMessageId === null && c.titleSource === 'auto') {
        await tx
          .update(conversations)
          .set({ title: titleFromText(body.text) })
          .where(eq(conversations.id, c.id))
      }
      return { replay: false as const, userMessage, ...turn }
    })

    if (!out.replay) await enqueueIfQueued(queue, out.run)
    const response: SendMessageResponse = {
      userMessage: toMessageDto(out.userMessage),
      assistantMessage: toMessageDto(out.assistant, out.run),
      runId: out.run.id,
      runStatus: out.run.status,
      streamUrl: `/api/runs/${out.run.id}/events`,
    }
    res.status(202).json(response)
  })

  /**
   * Soft delete (decision 18): stops the chat's runs, then hides it everywhere. The rows stay for
   * audit; POST …/restore undoes it within a short window.
   */
  r.delete('/conversations/:id', requireRole('member'), async (req, res) => {
    const ctx = ctxOf(req)
    const conversationId = req.params.id as string
    const open = await withTenant(db, ctx, async (tx) => {
      const c = await loadWritable(tx, conversationId, ctx)
      return tx
        .select()
        .from(runs)
        .where(
          and(
            eq(runs.conversationId, c.id),
            inArray(runs.status, [
              'waiting',
              'queued',
              'running',
              'awaiting_approval',
              'cancelling',
            ]),
          ),
        )
    })
    const control = { db, store: deps.store, queue }
    // Waiting runs first, so stopping the active one does not promote them.
    for (const run of [...open].sort((a, b) =>
      a.status === 'waiting' ? -1 : b.status === 'waiting' ? 1 : 0,
    )) {
      if (run.status === 'running') {
        await withTenant(db, ctx, (tx) =>
          tx
            .update(runs)
            .set({
              status: 'cancelling',
              cancelRequestedAt: new Date(),
              cancelRequestedBy: ctx.userId,
            })
            .where(and(eq(runs.id, run.id), eq(runs.status, 'running'))),
        )
        await CancelBus.publish(deps.redis, run.id)
      } else if (run.status !== 'cancelling') {
        await cancelUnleasedRun(control, run, ctx.userId).catch((e) => {
          if (!(e instanceof StaleStateError)) throw e
        })
      }
    }
    await withTenant(db, ctx, (tx) =>
      tx
        .update(conversations)
        .set({ deletedAt: sql`now()`, version: sql`${conversations.version} + 1` })
        .where(and(eq(conversations.id, conversationId), isNull(conversations.deletedAt))),
    )
    res.status(204).end()
  })

  r.post('/conversations/:id/restore', requireRole('member'), async (req, res) => {
    const ctx = ctxOf(req)
    const [row] = await withTenant(db, ctx, (tx) =>
      tx
        .update(conversations)
        .set({ deletedAt: null, version: sql`${conversations.version} + 1` })
        .where(
          and(
            eq(conversations.id, req.params.id as string),
            eq(conversations.ownerUserId, ctx.userId),
            sql`${conversations.deletedAt} > now() - ${RESTORE_WINDOW}::interval`,
          ),
        )
        .returning(),
    )
    if (!row) throw new HttpError(404, 'not_found', 'nothing to restore')
    res.json(toConversationDto(row, null, []))
  })

  return r
}
