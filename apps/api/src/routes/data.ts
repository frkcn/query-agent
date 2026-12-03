import { dataSources, queryResults, runs, toolCalls, withTenant } from '@qa/db'
import { asc, eq } from 'drizzle-orm'
import { Router } from 'express'
import type { AppDeps } from '../app.ts'
import { loadReadable } from '../conversations.ts'
import { HttpError, notFound } from '../errors.ts'
import { ctxOf } from '../middleware.ts'

export function dataRoutes(deps: AppDeps) {
  const { db } = deps
  const r = Router()

  /** A stored result preview (≤100 masked rows). Readable when its conversation is. */
  r.get('/query-results/:id', async (req, res) => {
    const ctx = ctxOf(req)
    const out = await withTenant(db, ctx, async (tx) => {
      const [row] = await tx
        .select({ qr: queryResults, conversationId: runs.conversationId })
        .from(queryResults)
        .innerJoin(toolCalls, eq(toolCalls.id, queryResults.toolCallId))
        .innerJoin(runs, eq(runs.id, toolCalls.runId))
        .where(eq(queryResults.id, req.params.id as string))
      if (!row) throw notFound('query result')
      await loadReadable(tx, row.conversationId, ctx)
      return row.qr
    })
    res.json({
      id: out.id,
      sql: out.sqlText,
      columns: out.columns,
      preview: out.preview,
      rowCount: out.rowCount,
      truncated: out.truncated,
      bytesRead: out.bytesRead,
      elapsedMs: out.elapsedMs,
      createdAt: out.createdAt.toISOString(),
    })
  })

  r.get('/data-sources', async (req, res) => {
    const ctx = ctxOf(req)
    const rows = await withTenant(db, ctx, (tx) =>
      tx.select().from(dataSources).orderBy(asc(dataSources.createdAt)),
    )
    res.json({
      items: rows.map((d) => ({
        id: d.id,
        name: d.name,
        kind: d.kind,
        status: d.status,
        database: d.config.database,
        tableAllowlist: d.tableAllowlist,
        maskedColumns: d.maskedColumns,
        approvalRowThreshold: d.approvalRowThreshold,
      })),
    })
  })

  /** `SELECT 1` as the tenant's ClickHouse user. */
  r.post('/data-sources/:id/test', async (req, res) => {
    const ctx = ctxOf(req)
    if (!deps.gateway) throw new HttpError(503, 'internal', 'warehouse is not configured')
    const ds = await withTenant(db, ctx, async (tx) => {
      const [row] = await tx
        .select()
        .from(dataSources)
        .where(eq(dataSources.id, req.params.id as string))
      if (!row) throw notFound('data source')
      return row
    })
    const password = deps.secrets[ds.config.secretEnv]
    if (!password) {
      res.json({ ok: false, error: `secret ${ds.config.secretEnv} is not configured` })
      return
    }
    res.json(
      await deps.gateway.testConnection({
        id: ds.id,
        user: ds.config.user,
        password,
        database: ds.config.database,
        tableAllowlist: ds.tableAllowlist,
        maskedColumns: ds.maskedColumns,
        approvalRowThreshold: ds.approvalRowThreshold,
      }),
    )
  })

  return r
}
