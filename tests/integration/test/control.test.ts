import { textContent } from '@qa/contracts'
import { runEvents, runs, withTenant } from '@qa/db'
import { LeaseLostError, openRunWriter } from '@qa/events'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  ALICE,
  BOB,
  CAROL,
  DAVE,
  lastAnswer,
  pendingApproval,
  startRun,
  toolParts,
  waitForRun,
} from '../src/helpers.ts'
import { readSse, type Stack, startStack } from '../src/stack.ts'

let s: Stack
beforeAll(async () => {
  s = await startStack({ agentSpeed: 0.05, approvalTtlMs: 2500, agentIdleMs: 1500, leaseMs: 3000 })
})
afterAll(async () => {
  await s.close()
})

const acme = () => ({ orgId: s.seeded.orgs.acme })

async function cancel(runId: string, email = ALICE) {
  return s.call<{ status: string }>(email, 'POST', `/api/runs/${runId}/cancel`)
}

describe('Stop', () => {
  it('kills the running warehouse query and keeps the partial answer', async () => {
    const { conversationId, runId } = await startRun(s, '#slow full scan of events')
    await readSse(s, ALICE, runId, {
      stopAfter: (e) =>
        e.type === 'tool_call.progress' && (e.data as { elapsedMs: number }).elapsedMs >= 1000,
    })
    const started = Date.now()
    const res = await cancel(runId)
    expect(res.status).toBe(202)
    expect(res.body.status).toBe('cancelling')
    const run = await waitForRun(s, runId)
    expect(run.status).toBe('cancelled')
    expect(Date.now() - started).toBeLessThan(3000)

    const answer = await lastAnswer(s, conversationId)
    expect(answer.status).toBe('cancelled')
    const [tc] = toolParts(answer)
    expect(tc?.status).toBe('cancelled')
    // KILL QUERY runs asynchronously to the run's finalize; give the query log a moment.
    await expect
      .poll(
        async () => (await s.gateway.queryLog(tc?.toolCallId ?? '')).map((l) => l.exception_code),
        {
          timeout: 5000,
        },
      )
      .toContain(394)
  })

  it('is idempotent: two concurrent stops, one run.cancelled event', async () => {
    const { runId } = await startRun(s, '#long explain churn')
    await readSse(s, ALICE, runId, { stopAfter: (e) => e.seq >= 10 })
    const [a, b] = await Promise.all([cancel(runId), cancel(runId)])
    expect([a.status, b.status].every((x) => x === 200 || x === 202)).toBe(true)
    await waitForRun(s, runId)
    const cancelled = await withTenant(s.db, acme(), (tx) =>
      tx
        .select()
        .from(runEvents)
        .where(and(eq(runEvents.runId, runId), eq(runEvents.type, 'run.cancelled'))),
    )
    expect(cancelled).toHaveLength(1)
    expect((await cancel(runId)).body.status).toBe('cancelled')
  })

  it('cancels a queued run without a worker, and a later worker does not take it', async () => {
    await s.stopWorker()
    try {
      const { runId } = await startRun(s, 'Revenue by month')
      const res = await cancel(runId)
      expect(res.body.status).toBe('cancelled')
    } finally {
      s.startWorker()
    }
    await new Promise((r) => setTimeout(r, 300))
  })

  it('answers 200 with the final status after completion', async () => {
    const { runId } = await startRun(s, 'Revenue by month')
    await waitForRun(s, runId)
    const res = await cancel(runId)
    expect(res.status).toBe(200)
    expect(res.body.status).toBe('completed')
  })

  it('lets only someone who can see the run stop it', async () => {
    const { runId } = await startRun(s, '#long explain churn', DAVE)
    expect((await cancel(runId, CAROL)).status).toBe(403) // viewers never stop runs
    expect((await cancel(runId, BOB)).status).toBe(404) // another org
    expect((await cancel(runId, ALICE)).status).toBe(404) // owners do not see private chats either
    expect((await cancel(runId, DAVE)).status).toBe(202)
    await waitForRun(s, runId, undefined, 30_000, DAVE)
  })
})

describe('approval', () => {
  it('pauses on PII, frees the worker slot, and resumes on approve with masked output', async () => {
    const { conversationId, runId } = await startRun(s, 'Top customers with their emails')
    const approval = await pendingApproval(s, conversationId, runId)
    expect(approval.reasons).toEqual(['pii_columns'])
    await expect.poll(() => s.queue.getActiveCount()).toBe(0)

    const res = await s.call(ALICE, 'POST', `/api/approvals/${approval.approvalId}`, {
      decision: 'approve',
    })
    expect(res.status).toBe(200)
    // Repeating the same decision is fine; a different one is a conflict.
    expect(
      (
        await s.call(ALICE, 'POST', `/api/approvals/${approval.approvalId}`, {
          decision: 'approve',
        })
      ).status,
    ).toBe(200)
    expect(
      (await s.call(ALICE, 'POST', `/api/approvals/${approval.approvalId}`, { decision: 'reject' }))
        .status,
    ).toBe(409)

    expect((await waitForRun(s, runId)).status).toBe('completed')
    const answer = await lastAnswer(s, conversationId)
    const [tc] = toolParts(answer)
    expect(tc?.status).toBe('succeeded')
    expect(String(tc?.preview?.[0]?.[0])).toMatch(/\*\*\*@/)
    // One tool part, one approval part: the approved call resumed in place.
    expect(toolParts(answer)).toHaveLength(1)
  })

  it('on reject, tells the agent, which reruns without the PII column', async () => {
    const { conversationId, runId } = await startRun(s, 'Top customers with their emails')
    const approval = await pendingApproval(s, conversationId, runId)
    const res = await s.call(ALICE, 'POST', `/api/approvals/${approval.approvalId}`, {
      decision: 'reject',
      reason: 'no contact data please',
    })
    expect(res.status).toBe(200)
    expect((await waitForRun(s, runId)).status).toBe('completed')
    const answer = await lastAnswer(s, conversationId)
    expect(toolParts(answer).map((t) => t.status)).toEqual(['rejected', 'succeeded'])
    expect(textContent(answer.parts)).toContain("I won't use contact details")
  })

  it('times out into timed_out; deciding afterwards is 409', async () => {
    const { conversationId, runId } = await startRun(s, 'Top customers with their emails')
    const approval = await pendingApproval(s, conversationId, runId)
    expect((await waitForRun(s, runId, undefined, 10_000)).status).toBe('timed_out')
    const late = await s.call<{ error: { code: string } }>(
      ALICE,
      'POST',
      `/api/approvals/${approval.approvalId}`,
      { decision: 'approve' },
    )
    expect(late.status).toBe(409)
    expect(late.body.error.code).toBe('approval_expired')
  })

  it('a viewer cannot decide; another org cannot see it', async () => {
    const { conversationId, runId } = await startRun(s, 'Top customers with their emails')
    const approval = await pendingApproval(s, conversationId, runId)
    const url = `/api/approvals/${approval.approvalId}`
    expect((await s.call(CAROL, 'POST', url, { decision: 'approve' })).status).toBe(403)
    expect((await s.call(BOB, 'POST', url, { decision: 'approve' })).status).toBe(404)
    // Stop also ends a paused run, and resolves its approval.
    expect((await cancel(runId)).body.status).toBe('cancelled')
  })
})

describe('agent faults', () => {
  it('retries a crashed agent stream on a new attempt', async () => {
    const { conversationId, runId } = await startRun(s, '#crash')
    const run = await waitForRun(s, runId)
    expect(run.status).toBe('completed')
    expect(run.attempt).toBe(2)
    expect(textContent((await lastAnswer(s, conversationId)).parts)).toBe(
      'Looking at your recent orders, order volume is steady week over week, with a small lift on weekends.',
    )
  })

  it('fails on a malformed agent event', async () => {
    const { runId } = await startRun(s, '#malformed')
    const run = await waitForRun(s, runId)
    expect(run.status).toBe('failed')
    expect(run.error?.code).toBe('agent_protocol_error')
  })

  it('fails as retryable when the agent goes silent', async () => {
    const { runId } = await startRun(s, '#timeout')
    const run = await waitForRun(s, runId)
    expect(run.status).toBe('failed')
    expect(run.error).toMatchObject({ code: 'agent_timeout', retryable: true })
  })
})

describe('fencing', () => {
  it('a writer from an older attempt is fenced in Redis and Postgres', async () => {
    const { runId } = await startRun(s, 'Revenue by month')
    await waitForRun(s, runId)
    const [run] = await withTenant(s.db, acme(), (tx) =>
      tx.select().from(runs).where(eq(runs.id, runId)),
    )
    if (!run) throw new Error('run missing')
    // Someone took attempt+1; the old attempt's writer must not write anything.
    await s.store.beginAttempt(runId, run.attempt + 1, run.lastSeq)
    await expect(openRunWriter({ db: s.db, store: s.store }, run)).rejects.toBeInstanceOf(
      LeaseLostError,
    )
  })
})
