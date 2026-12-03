import { newId } from '@qa/contracts'
import { afterAll, describe, expect, it } from 'vitest'
import { type GatewayDataSource, GatewayError, staticCheck, ToolGateway } from '../src/index.ts'

const url = process.env.CLICKHOUSE_URL ?? 'http://localhost:58123'
const ops = { user: 'gateway_ops', password: process.env.CLICKHOUSE_OPS_PASSWORD ?? 'ops_dev' }

const base = {
  database: 'analytics',
  tableAllowlist: [
    'analytics.orders',
    'analytics.customers',
    'analytics.events',
    'analytics.products',
  ],
  maskedColumns: ['customers.email', 'customers.phone'],
  approvalRowThreshold: 5_000_000,
}
const acme: GatewayDataSource = { id: newId(), user: 'tenant_acme', password: 'acme_dev', ...base }
const globex: GatewayDataSource = {
  id: newId(),
  user: 'tenant_globex',
  password: 'globex_dev',
  ...base,
}

const gw = new ToolGateway({ url, ops, staticChecks: true })
const raw = new ToolGateway({ url, ops, staticChecks: false })
afterAll(async () => {
  await gw.close()
  await raw.close()
})

async function errorOf(p: Promise<unknown>): Promise<GatewayError> {
  try {
    await p
  } catch (e) {
    if (e instanceof GatewayError) return e
    throw e
  }
  throw new Error('expected a GatewayError')
}

describe('static check (second layer)', () => {
  it.each([
    'DROP TABLE analytics.orders',
    "INSERT INTO analytics.orders (tenant) VALUES ('x')",
    'SELECT 1; SELECT 2',
    "SELECT * FROM url('http://x', CSV)",
    'SELECT 1 SETTINGS max_threads = 8',
    'SELECT 1 FORMAT CSV',
  ])('rejects %s', (sql) => {
    expect(staticCheck(sql).ok).toBe(false)
  })

  it('accepts WITH … SELECT and ignores keywords inside strings', () => {
    expect(staticCheck("WITH x AS (SELECT 1) SELECT 'drop; settings' FROM x;").ok).toBe(true)
  })
})

describe('database layer alone (static checks off)', () => {
  it('refuses writes by role, not by parser', async () => {
    const e = await errorOf(
      raw.execute(acme, {
        sql: "INSERT INTO analytics.orders (tenant) VALUES ('x')",
        toolCallId: newId(),
      }),
    )
    expect(e.code).toBe('sql_rejected')
    expect(e.clickhouseCode).toBe('ACCESS_DENIED')
  })

  it('refuses table functions that reach outside', async () => {
    const e = await errorOf(
      raw.execute(acme, {
        sql: "SELECT * FROM url('http://example.com/a.csv', CSV)",
        toolCallId: newId(),
      }),
    )
    expect(e.clickhouseCode).toBe('ACCESS_DENIED')
  })

  it('known ClickHouse gap: SETTINGS in a subquery (our LIMIT wrapper makes every query one) escape the profile, so layer 2 must catch them', async () => {
    const sql = "SELECT * FROM (SELECT getSetting('max_threads') AS t SETTINGS max_threads = 16)"
    // If this starts failing, ClickHouse closed the gap and the note in 03-access.sql can go.
    const r = await raw.execute(acme, { sql, toolCallId: newId() })
    expect(r.preview).toEqual([[16]])
    expect(staticCheck(sql).ok).toBe(false)
  })
})

describe('row policies', () => {
  it('scopes every tenant user to its own rows, even with no WHERE', async () => {
    const sql = 'SELECT tenant, count() AS n FROM analytics.orders GROUP BY tenant'
    const a = await gw.execute(acme, { sql, toolCallId: newId() })
    const g = await gw.execute(globex, { sql, toolCallId: newId() })
    expect(a.preview).toEqual([['acme', 200000]])
    expect(g.preview).toEqual([['globex', 80000]])
  })
})

describe('policy', () => {
  it('runs an allowlisted, cheap query', async () => {
    const p = await gw.prepare(acme, 'SELECT count() FROM analytics.orders')
    expect(p.action).toBe('run')
  })

  it('asks for approval when PII columns are selected', async () => {
    const p = await gw.prepare(acme, 'SELECT c.email FROM analytics.customers AS c LIMIT 5')
    expect(p).toMatchObject({ action: 'approve', reasons: ['pii_columns'] })
  })

  it('asks for approval when the estimate is above the threshold', async () => {
    const p = await gw.prepare(
      acme,
      'SELECT event_type, count() FROM analytics.events GROUP BY event_type',
    )
    expect(p).toMatchObject({ action: 'approve', reasons: ['cost'] })
    if (p.action === 'approve') expect(p.estimate.rows).toBeGreaterThan(5_000_000)
  })

  it('rejects SQL the estimate cannot parse', async () => {
    const p = await gw.prepare(acme, 'SELECT FROM WHERE')
    expect(p.action).toBe('reject')
  })
})

describe('execution', () => {
  it('masks PII in the preview, even under an alias', async () => {
    const r = await gw.execute(acme, {
      sql: 'SELECT email AS contact, phone FROM analytics.customers ORDER BY customer_id LIMIT 3',
      toolCallId: newId(),
    })
    expect(r.columns.map((c) => c.masked)).toEqual([true, true])
    expect(String(r.preview[0]?.[0])).toMatch(/^u\*\*\*@acme-customer\.test$/)
    expect(String(r.preview[0]?.[1])).toMatch(/^\*\*\*-\*\*\*-\d{4}$/)
  })

  it('keeps at most 100 preview rows and flags truncation past 1000', async () => {
    const r = await gw.execute(acme, {
      sql: 'SELECT order_id FROM analytics.orders LIMIT 5000',
      toolCallId: newId(),
    })
    expect(r.preview).toHaveLength(100)
    expect(r.rowCount).toBe(1000)
    expect(r.truncated).toBe(true)
  })

  it('KILL QUERY stops a running query (exception 394 in the query log)', async () => {
    const toolCallId = newId()
    const pending = errorOf(
      gw.execute(acme, {
        sql: `SELECT event_type, sum(countMatches(repeat(properties, 100), '[a-z]+/[0-9]+')
                + countMatches(repeat(properties, 100), '[0-9]{2,}')) AS s
              FROM analytics.events WHERE event_time >= now() - INTERVAL 30 DAY GROUP BY event_type`,
        toolCallId,
      }),
    )
    await new Promise((r) => setTimeout(r, 1000))
    const started = Date.now()
    await gw.cancel(toolCallId)
    const e = await pending
    expect(e.code).toBe('query_cancelled')
    expect(Date.now() - started).toBeLessThan(3000)
    const log = await gw.queryLog(toolCallId)
    expect(log.map((l) => l.exception_code)).toContain(394)
  })

  it('a cancel that lands before submit means the query never runs', async () => {
    const toolCallId = newId()
    await gw.cancel(toolCallId)
    const e = await errorOf(gw.execute(acme, { sql: 'SELECT 1', toolCallId }))
    expect(e.code).toBe('query_cancelled')
    expect(await gw.queryLog(toolCallId)).toEqual([])
  })
})
