import {
  type MessageDto,
  newId,
  type RunSummary,
  type SendMessageResponse,
  type ToolCallPart,
  textContent,
} from '@qa/contracts'
import { auditLog, queryResults, withTenant } from '@qa/db'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Stack, startStack } from '../src/stack.ts'

const ALICE = 'alice@acme.test'
const BOB = 'bob@globex.test'

let s: Stack
beforeAll(async () => {
  s = await startStack({ agentSpeed: 0 })
})
afterAll(async () => {
  await s.close()
})

/** Sends a message in a new conversation and waits for the run to finish. */
async function ask(text: string, email = ALICE) {
  const c = await s.call<{ id: string }>(email, 'POST', '/api/conversations', {})
  const sent = await s.call<SendMessageResponse>(
    email,
    'POST',
    `/api/conversations/${c.body.id}/messages`,
    {
      clientMessageId: newId(),
      text,
    },
  )
  const until = Date.now() + 30_000
  let run: RunSummary
  for (;;) {
    run = (await s.call<RunSummary>(email, 'GET', `/api/runs/${sent.body.runId}`)).body
    if (['completed', 'failed', 'cancelled', 'timed_out'].includes(run.status)) break
    if (Date.now() > until) throw new Error(`stuck in ${run.status}`)
    await new Promise((r) => setTimeout(r, 50))
  }
  const msgs = await s.call<{ items: MessageDto[] }>(
    email,
    'GET',
    `/api/conversations/${c.body.id}/messages`,
  )
  const answer = msgs.body.items.at(-1) as MessageDto
  return { run, answer, runId: sent.body.runId }
}

const tools = (m: MessageDto) => m.parts.filter((p): p is ToolCallPart => p.type === 'tool_call')

describe('tool gateway in a run', () => {
  it('runs real SQL: sub-agent steps, result preview, mermaid chart, audit trail', async () => {
    const { run, answer, runId } = await ask('Revenue by month for last year /chart')
    expect(run.status).toBe('completed')
    expect(
      answer.parts.filter((p) => p.type === 'step').map((p) => p.type === 'step' && p.agent),
    ).toEqual(['planner', 'schema_scout', 'sql_analyst', 'chart_builder'])
    const [tc] = tools(answer)
    expect(tc?.status).toBe('succeeded')
    expect(tc?.columns?.map((c) => c.name)).toEqual(['month', 'revenue'])
    expect(tc?.rowCount).toBeGreaterThanOrEqual(11)
    expect(textContent(answer.parts)).toContain('```mermaid\nxychart-beta')

    const acme = { orgId: s.seeded.orgs.acme }
    const qr = await withTenant(s.db, acme, (tx) =>
      tx
        .select()
        .from(queryResults)
        .where(eq(queryResults.toolCallId, tc?.toolCallId ?? '')),
    )
    expect(qr[0]?.executedAs).toBe('tenant_acme')
    const audit = await withTenant(s.db, acme, (tx) =>
      tx
        .select()
        .from(auditLog)
        .where(eq(auditLog.targetId, tc?.toolCallId ?? '')),
    )
    expect(audit[0]?.action).toBe('sql.executed')
    expect(audit[0]?.metadata).toMatchObject({ runId })
  })

  it('rejects DROP and url() in the gateway; the agent explains', async () => {
    const { run, answer } = await ask('#forbidden drop the orders table')
    expect(run.status).toBe('completed')
    expect(tools(answer).map((t) => [t.status, t.error?.code])).toEqual([
      ['failed', 'sql_rejected'],
      ['failed', 'sql_rejected'],
    ])
    expect(textContent(answer.parts)).toContain('Both statements were blocked')
  })

  it('scopes an unfiltered query to the tenant through the ClickHouse row policy', async () => {
    const a = await ask('#tenant')
    const b = await ask('#tenant', BOB)
    expect(tools(a.answer)[0]?.preview).toEqual([['acme', 200000]])
    expect(tools(b.answer)[0]?.preview).toEqual([['globex', 80000]])
  })

  it('serves stored results to readers only, and tests connectors as the tenant user', async () => {
    const { answer } = await ask('Revenue by month')
    const qrId = tools(answer)[0]?.queryResultId
    const mine = await s.call<{ rowCount: number }>(ALICE, 'GET', `/api/query-results/${qrId}`)
    expect(mine.status).toBe(200)
    expect(mine.body.rowCount).toBeGreaterThan(0)
    expect((await s.call(BOB, 'GET', `/api/query-results/${qrId}`)).status).toBe(404)

    const list = await s.call<{ items: { id: string; name: string }[] }>(
      ALICE,
      'GET',
      '/api/data-sources',
    )
    expect(list.body.items.map((d) => d.name)).toEqual(['Production warehouse'])
    const test = await s.call(ALICE, 'POST', `/api/data-sources/${list.body.items[0]?.id}/test`)
    expect(test.body).toEqual({ ok: true })
    expect(
      (await s.call(BOB, 'POST', `/api/data-sources/${list.body.items[0]?.id}/test`)).status,
    ).toBe(404)
  })
})
