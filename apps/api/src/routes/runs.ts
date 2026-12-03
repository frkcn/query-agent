import {
  isTerminalRunStatus,
  parseRunEvent,
  type RunEventEnvelope,
  type RunEventType,
  TERMINAL_EVENT_TYPES,
} from '@qa/contracts'
import { runEvents, runs, withTenant } from '@qa/db'
import { formatSseControl, formatSseEvent, parseLastEventId, readRunEvents } from '@qa/events'
import { and, asc, eq, gt } from 'drizzle-orm'
import { Router } from 'express'
import type { AppDeps } from '../app.ts'
import { loadReadable } from '../conversations.ts'
import { toRunSummary } from '../dto.ts'
import { notFound } from '../errors.ts'
import { ctxOf, type RequestContext } from '../middleware.ts'

async function loadRun(deps: AppDeps, ctx: RequestContext, runId: string) {
  return withTenant(deps.db, ctx, async (tx) => {
    const [run] = await tx.select().from(runs).where(eq(runs.id, runId))
    if (!run) throw notFound('run')
    await loadReadable(tx, run.conversationId, ctx)
    return run
  })
}

export function runRoutes(deps: AppDeps) {
  const r = Router()

  r.get('/runs/:id', async (req, res) => {
    const run = await loadRun(deps, ctxOf(req), req.params.id as string)
    res.json(toRunSummary(run))
  })

  /**
   * SSE gateway (plan §4.1). Tails the run's Redis stream after Last-Event-ID (or ?after=),
   * forwards events with `id: runId:seq`, heartbeats while idle, and closes after the terminal
   * event. If Redis lost the terminal event, the idle tick sees the run is terminal in Postgres
   * and replays the durable tail from run_events. A terminal run answers 204: load history.
   */
  r.get('/runs/:id/events', async (req, res) => {
    const ctx = ctxOf(req)
    const runId = req.params.id as string
    const run = await loadRun(deps, ctx, runId)
    if (isTerminalRunStatus(run.status)) {
      res.status(204).end()
      return
    }
    const fromHeader = parseLastEventId(req.get('last-event-id'), runId) ?? 0
    const fromQuery = Number(req.query.after ?? 0)
    const afterSeq = Math.max(
      fromHeader,
      Number.isInteger(fromQuery) && fromQuery > 0 ? fromQuery : 0,
    )

    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    })
    res.flushHeaders()
    req.socket.setNoDelay(true)

    const ac = new AbortController()
    res.on('close', () => ac.abort())
    let lastSent = afterSeq

    const replayFromPostgres = async () => {
      const rows = await withTenant(deps.db, ctx, (tx) =>
        tx
          .select()
          .from(runEvents)
          .where(and(eq(runEvents.runId, runId), gt(runEvents.seq, lastSent)))
          .orderBy(asc(runEvents.seq)),
      )
      for (const e of rows) {
        const env = parseRunEvent({
          v: 1,
          type: e.type,
          runId,
          conversationId: run.conversationId,
          messageId: run.assistantMessageId,
          attempt: e.attempt,
          seq: e.seq,
          ts: e.createdAt.toISOString(),
          data: e.data,
        })
        res.write(formatSseEvent(env as RunEventEnvelope))
        lastSent = e.seq
      }
    }

    try {
      for await (const item of readRunEvents({
        redis: deps.redis,
        runId,
        afterSeq,
        signal: ac.signal,
        blockMs: deps.sseHeartbeatMs,
      })) {
        if (item.kind === 'event') {
          if (item.env.seq <= lastSent) continue
          res.write(formatSseEvent(item.env as RunEventEnvelope))
          lastSent = item.env.seq
          if (TERMINAL_EVENT_TYPES.has(item.env.type as RunEventType)) break
        } else if (item.kind === 'resync') {
          res.write(formatSseControl({ type: 'resync', reason: item.reason }))
          break
        } else {
          res.write(formatSseControl({ type: 'heartbeat' }))
          const [now] = await withTenant(deps.db, ctx, (tx) =>
            tx.select({ status: runs.status }).from(runs).where(eq(runs.id, runId)),
          )
          if (now && isTerminalRunStatus(now.status)) {
            await replayFromPostgres()
            break
          }
        }
      }
    } catch (e) {
      deps.log.warn({ err: e, runId }, 'sse stream error')
    } finally {
      ac.abort()
      if (!res.writableEnded) res.end()
    }
  })

  return r
}
