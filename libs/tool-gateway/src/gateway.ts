import { type ClickHouseClient, ClickHouseError, createClient } from '@clickhouse/client'
import type { ApprovalReason, ResultColumn } from '@qa/contracts'
import { maskRows } from './mask.ts'
import { decide, type EstimateRow, estimatedTables } from './policy.ts'
import { normalizeSql, sqlHash, staticCheck } from './validate.ts'

type Cell = string | number | boolean | null

export interface GatewayDataSource {
  id: string
  /** ClickHouse user for this tenant; row policies scope it to the tenant's rows. */
  user: string
  password: string
  database: string
  tableAllowlist: string[]
  maskedColumns: string[]
  approvalRowThreshold: number
}

export interface GatewayOptions {
  url: string
  ops: { user: string; password: string }
  /** Off only to demonstrate that ClickHouse alone still refuses bad SQL. */
  staticChecks: boolean
  /** Kill any query still running after this long (backstop for the subquery-SETTINGS gap). */
  watchdogMs?: number
}

export type Prepared =
  | { action: 'run'; sqlHash: string; estimate: { rows: number; tables: string[] } }
  | {
      action: 'approve'
      sqlHash: string
      reasons: ApprovalReason[]
      estimate: { rows: number; tables: string[] }
    }
  | { action: 'reject'; sqlHash: string; reasons: string[] }

export interface QueryOutcome {
  columns: ResultColumn[]
  /** At most 100 rows, masked. */
  preview: Cell[][]
  rowCount: number
  truncated: boolean
  bytesRead: number
  elapsedMs: number
  executedAs: string
}

export class GatewayError extends Error {
  constructor(
    readonly code: 'sql_rejected' | 'query_cancelled' | 'query_timeout' | 'query_failed',
    message: string,
    readonly clickhouseCode?: string,
  ) {
    super(message)
    this.name = 'GatewayError'
  }
}

const PREVIEW_ROWS = 100
/** One past the stored limit tells us whether the result was truncated. */
const FETCH_LIMIT = 1001

function toGatewayError(e: unknown): GatewayError {
  if (e instanceof GatewayError) return e
  if (e instanceof ClickHouseError) {
    const t = e.type ?? ''
    if (t === 'QUERY_WAS_CANCELLED')
      return new GatewayError('query_cancelled', 'query was cancelled', t)
    if (t === 'TIMEOUT_EXCEEDED') return new GatewayError('query_timeout', e.message, t)
    if (
      [
        'ACCESS_DENIED',
        'SYNTAX_ERROR',
        'READONLY',
        'SETTING_CONSTRAINT_VIOLATION',
        'UNKNOWN_TABLE',
        'UNKNOWN_IDENTIFIER',
        'UNKNOWN_FUNCTION',
        'UNKNOWN_DATABASE',
        'TOO_MANY_ROWS_OR_BYTES',
        'TOO_MANY_ROWS',
      ].includes(t)
    ) {
      return new GatewayError('sql_rejected', e.message, t)
    }
    return new GatewayError('query_failed', e.message, t)
  }
  if (e instanceof Error && e.name === 'AbortError')
    return new GatewayError('query_cancelled', 'query was cancelled')
  return new GatewayError('query_failed', e instanceof Error ? e.message : String(e))
}

/**
 * The only path from the agent to the warehouse (invariant 8): static check, EXPLAIN ESTIMATE as
 * the tenant user, policy (run / approve / reject), execution with query_id = toolCallId, masked
 * preview, and cancellation by KILL QUERY.
 */
export class ToolGateway {
  private readonly clients = new Map<string, ClickHouseClient>()
  private readonly ops: ClickHouseClient
  private readonly cancelled = new Set<string>()

  constructor(private readonly opts: GatewayOptions) {
    this.ops = createClient({
      url: opts.url,
      username: opts.ops.user,
      password: opts.ops.password,
      request_timeout: 10_000,
    })
  }

  private clientFor(ds: GatewayDataSource): ClickHouseClient {
    const key = `${ds.user}@${ds.database}`
    let c = this.clients.get(key)
    if (!c) {
      c = createClient({
        url: this.opts.url,
        username: ds.user,
        password: ds.password,
        database: ds.database,
        request_timeout: 60_000,
      })
      this.clients.set(key, c)
    }
    return c
  }

  async estimate(ds: GatewayDataSource, sql: string): Promise<EstimateRow[]> {
    const rs = await this.clientFor(ds).query({
      query: `EXPLAIN ESTIMATE ${normalizeSql(sql)}`,
      format: 'JSONEachRow',
    })
    const rows = await rs.json<{ database: string; table: string; rows: string | number }>()
    return rows.map((r) => ({ database: r.database, table: r.table, rows: Number(r.rows) }))
  }

  async prepare(ds: GatewayDataSource, sql: string): Promise<Prepared> {
    const hash = sqlHash(sql)
    if (this.opts.staticChecks) {
      const check = staticCheck(sql)
      if (!check.ok) return { action: 'reject', sqlHash: hash, reasons: check.reasons }
    }
    let est: EstimateRow[]
    try {
      est = await this.estimate(ds, sql)
    } catch (e) {
      // With static checks off we let ClickHouse itself refuse the statement on execute.
      if (!this.opts.staticChecks)
        return { action: 'run', sqlHash: hash, estimate: { rows: 0, tables: [] } }
      return { action: 'reject', sqlHash: hash, reasons: [toGatewayError(e).message] }
    }
    const estimate = { rows: est.reduce((n, r) => n + r.rows, 0), tables: estimatedTables(est) }
    const d = decide(sql, est, ds)
    return d.action === 'run'
      ? { action: 'run', sqlHash: hash, estimate }
      : { action: 'approve', sqlHash: hash, reasons: d.reasons, estimate }
  }

  async execute(
    ds: GatewayDataSource,
    req: {
      sql: string
      toolCallId: string
      signal?: AbortSignal
      onProgress?: (elapsedMs: number) => void
    },
  ): Promise<QueryOutcome> {
    if (this.cancelled.has(req.toolCallId))
      throw new GatewayError('query_cancelled', 'query was cancelled')
    const client = this.clientFor(ds)
    const sql = normalizeSql(req.sql)
    const started = Date.now()
    const progress = setInterval(() => req.onProgress?.(Date.now() - started), 1000)
    const watchdog = setTimeout(
      () => void this.killQuery(req.toolCallId),
      this.opts.watchdogMs ?? 35_000,
    )
    try {
      if (!/^(select|with)\b/i.test(sql)) {
        // Only reachable with static checks off: show that the role refuses it.
        await client.command({ query: sql, query_id: req.toolCallId })
        throw new GatewayError('query_failed', 'statement returned no result set')
      }
      const rs = await client.query({
        query: `SELECT * FROM (\n${sql}\n) LIMIT ${FETCH_LIMIT}`,
        format: 'JSONCompact',
        query_id: req.toolCallId,
        abort_signal: req.signal,
        clickhouse_settings: {
          output_format_json_quote_64bit_integers: 0,
          output_format_json_quote_decimals: 0,
        },
      })
      // JSONCompact: { meta: [{name, type}], data: [[...]], rows, statistics }.
      const body = (await rs.json()) as unknown as {
        meta?: { name: string; type: string }[]
        data: Cell[][]
        statistics?: { bytes_read?: number }
      }
      if (this.cancelled.has(req.toolCallId))
        throw new GatewayError('query_cancelled', 'query was cancelled')
      const truncated = body.data.length >= FETCH_LIMIT
      const kept = body.data.slice(0, FETCH_LIMIT - 1)
      const meta = body.meta ?? []
      const { rows: preview, masked } = maskRows(
        meta,
        kept.slice(0, PREVIEW_ROWS),
        ds.maskedColumns,
      )
      return {
        columns: meta.map((m, i) => ({ name: m.name, type: m.type, masked: masked[i] ?? false })),
        preview,
        rowCount: kept.length,
        truncated,
        bytesRead: body.statistics?.bytes_read ?? 0,
        elapsedMs: Date.now() - started,
        executedAs: ds.user,
      }
    } catch (e) {
      if (this.cancelled.has(req.toolCallId))
        throw new GatewayError('query_cancelled', 'query was cancelled')
      throw toGatewayError(e)
    } finally {
      clearInterval(progress)
      clearTimeout(watchdog)
    }
  }

  /**
   * Stop: mark first (so a cancel that lands before submit still wins), then KILL QUERY by
   * query_id as the ops user. Closing the HTTP request alone does not reliably stop ClickHouse.
   */
  async cancel(toolCallId: string): Promise<void> {
    this.cancelled.add(toolCallId)
    await this.killQuery(toolCallId)
  }

  /** KILL QUERY without marking the id cancelled (for queries a dead attempt left behind). */
  async killQuery(toolCallId: string): Promise<void> {
    try {
      await this.ops.command({
        query: 'KILL QUERY WHERE query_id = {id:String} SYNC',
        query_params: { id: toolCallId },
      })
    } catch {
      // Best effort: the query may already have finished.
    }
  }

  async testConnection(
    ds: GatewayDataSource,
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    try {
      await this.clientFor(ds)
        .query({ query: 'SELECT 1', format: 'JSONEachRow' })
        .then((r) => r.json())
      return { ok: true }
    } catch (e) {
      return { ok: false, error: toGatewayError(e).message }
    }
  }

  /** For audits and tests: how ClickHouse recorded a query (needs SYSTEM FLUSH LOGS first). */
  async queryLog(queryId: string): Promise<{ type: string; exception_code: number }[]> {
    await this.ops.command({ query: 'SYSTEM FLUSH LOGS' })
    const rs = await this.ops.query({
      query:
        "SELECT type, exception_code FROM system.query_log WHERE query_id = {id:String} AND type != 'QueryStart' ORDER BY event_time_microseconds",
      query_params: { id: queryId },
      format: 'JSONEachRow',
    })
    return rs.json()
  }

  async close(): Promise<void> {
    await Promise.allSettled([
      this.ops.close(),
      ...[...this.clients.values()].map((c) => c.close()),
    ])
  }
}
