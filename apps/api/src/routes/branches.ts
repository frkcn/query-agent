import { ActiveLeafBody, EditMessageBody, newId, RegenerateBody } from '@qa/contracts'
import { conversations, messages, runs, withTenant } from '@qa/db'
import { and, eq, sql } from 'drizzle-orm'
import { Router } from 'express'
import type { AppDeps } from '../app.ts'
import { latestLeafUnder, loadWritable } from '../conversations.ts'
import { toMessageDto } from '../dto.ts'
import { HttpError, notFound } from '../errors.ts'
import { ctxOf, type RequestContext, requireRole } from '../middleware.ts'
import { enqueueIfQueued, sha256, startTurn } from '../turns.ts'

/**
 * Branching history: regenerate and edit never mutate a message; they add a sibling with its own
 * run and move the active leaf to it. The old answer stays reachable through the switcher.
 */
export function branchRoutes({ db, queue }: AppDeps) {
  const r = Router()

  async function loadMessage(ctx: RequestContext, messageId: string, role: 'user' | 'assistant') {
    return withTenant(db, ctx, async (tx) => {
      const [m] = await tx.select().from(messages).where(eq(messages.id, messageId))
      if (!m || m.role !== role || m.deletedAt) throw notFound('message')
      await loadWritable(tx, m.conversationId, ctx)
      return m
    })
  }

  /** A new answer to the same question, idempotent on clientRequestId. */
  r.post('/messages/:id/regenerate', requireRole('member'), async (req, res) => {
    const ctx = ctxOf(req)
    const body = RegenerateBody.parse(req.body)
    const old = await loadMessage(ctx, req.params.id as string, 'assistant')
    if (!old.parentMessageId)
      throw new HttpError(400, 'validation_failed', 'answer has no question')
    const out = await withTenant(db, ctx, async (tx) => {
      await loadWritable(tx, old.conversationId, ctx) // lock the conversation row
      const [dupe] = await tx
        .select({ m: messages, run: runs })
        .from(messages)
        .innerJoin(runs, eq(runs.assistantMessageId, messages.id))
        .where(
          and(
            eq(messages.conversationId, old.conversationId),
            eq(messages.clientMessageId, body.clientRequestId),
          ),
        )
      if (dupe) return { assistant: dupe.m, run: dupe.run, replay: true }
      const turn = await startTurn(tx, ctx, old.conversationId, old.parentMessageId as string, {
        assistantClientId: body.clientRequestId,
      })
      return { ...turn, replay: false }
    })
    if (!out.replay) await enqueueIfQueued(queue, out.run)
    res
      .status(202)
      .json({ assistantMessage: toMessageDto(out.assistant, out.run), runId: out.run.id })
  })

  /** Edit a question: a sibling user message under the same parent, answered by a new run. */
  r.post('/messages/:id/edit', requireRole('member'), async (req, res) => {
    const ctx = ctxOf(req)
    const body = EditMessageBody.parse(req.body)
    const old = await loadMessage(ctx, req.params.id as string, 'user')
    const bodyHash = sha256(body.text)
    const out = await withTenant(db, ctx, async (tx) => {
      await loadWritable(tx, old.conversationId, ctx)
      const [dupe] = await tx
        .select({ m: messages, run: runs })
        .from(messages)
        .innerJoin(runs, eq(runs.userMessageId, messages.id))
        .where(
          and(
            eq(messages.conversationId, old.conversationId),
            eq(messages.clientMessageId, body.clientMessageId),
          ),
        )
      if (dupe) {
        if (dupe.m.bodyHash !== bodyHash) {
          throw new HttpError(
            422,
            'idempotency_mismatch',
            'clientMessageId reused with a different body',
          )
        }
        const [assistant] = await tx
          .select()
          .from(messages)
          .where(eq(messages.id, dupe.run.assistantMessageId))
        if (!assistant) throw new Error('partial edit')
        return { userMessage: dupe.m, assistant, run: dupe.run, replay: true }
      }
      const [userMessage] = await tx
        .insert(messages)
        .values({
          id: newId(),
          orgId: ctx.orgId,
          conversationId: old.conversationId,
          parentMessageId: old.parentMessageId,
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
      const turn = await startTurn(tx, ctx, old.conversationId, userMessage.id)
      return { userMessage, ...turn, replay: false }
    })
    if (!out.replay) await enqueueIfQueued(queue, out.run)
    res.status(202).json({
      userMessage: toMessageDto(out.userMessage),
      assistantMessage: toMessageDto(out.assistant, out.run),
      runId: out.run.id,
    })
  })

  /** Switch branches: show the given message and its newest continuation. */
  r.put('/conversations/:id/active-leaf', requireRole('member'), async (req, res) => {
    const ctx = ctxOf(req)
    const body = ActiveLeafBody.parse(req.body)
    const leaf = await withTenant(db, ctx, async (tx) => {
      const c = await loadWritable(tx, req.params.id as string, ctx)
      const [m] = await tx
        .select({ id: messages.id })
        .from(messages)
        .where(and(eq(messages.id, body.messageId), eq(messages.conversationId, c.id)))
      if (!m) throw notFound('message')
      const target = await latestLeafUnder(tx, m.id)
      await tx
        .update(conversations)
        .set({ activeLeafMessageId: target, version: sql`${conversations.version} + 1` })
        .where(eq(conversations.id, c.id))
      return target
    })
    res.json({ activeLeafMessageId: leaf })
  })

  return r
}
