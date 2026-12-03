import {
  initRunState,
  type MessageDto,
  newId,
  type RunSummary,
  reduceRunEvent,
  type SendMessageResponse,
  textContent,
} from '@qa/contracts'
import { runEvents, withTenant } from '@qa/db'
import { runKeys } from '@qa/events'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { readSse, type Stack, type StreamEvent, startStack } from '../src/stack.ts'

const ALICE = 'alice@acme.test'
const BOB = 'bob@globex.test'
const CAROL = 'carol@acme.test'

let s: Stack
beforeAll(async () => {
  // Slow enough that a run is still streaming when the test reconnects (~1 s for #long).
  s = await startStack({ agentSpeed: 0.05, sseHeartbeatMs: 300 })
})
afterAll(async () => {
  await s.close()
})

async function newConversation(email = ALICE): Promise<string> {
  const r = await s.call<{ id: string }>(email, 'POST', '/api/conversations', {})
  expect(r.status).toBe(201)
  return r.body.id
}

async function send(
  conversationId: string,
  text: string,
  clientMessageId = newId(),
  email = ALICE,
) {
  return s.call<SendMessageResponse & { error?: { code: string }; activeRunId?: string }>(
    email,
    'POST',
    `/api/conversations/${conversationId}/messages`,
    { clientMessageId, text },
  )
}

async function waitForRun(runId: string, done: (r: RunSummary) => boolean, timeoutMs = 15_000) {
  const until = Date.now() + timeoutMs
  for (;;) {
    const r = await s.call<RunSummary>(ALICE, 'GET', `/api/runs/${runId}`)
    if (done(r.body)) return r.body
    if (Date.now() > until) throw new Error(`run ${runId} stuck in ${r.body.status}`)
    await new Promise((res) => setTimeout(res, 50))
  }
}
const terminal = (r: RunSummary) =>
  ['completed', 'failed', 'cancelled', 'timed_out'].includes(r.status)

function reduceText(events: StreamEvent[], start = initRunState()) {
  return textContent(events.reduce(reduceRunEvent, start).parts)
}

async function messages(conversationId: string) {
  const r = await s.call<{ items: MessageDto[] }>(
    ALICE,
    'GET',
    `/api/conversations/${conversationId}/messages`,
  )
  return r.body.items
}

describe('send -> run -> stream', () => {
  it('streams a run with strictly increasing seq and persists the compacted message', async () => {
    const c = await newConversation()
    const sent = await send(c, '#long explain churn')
    expect(sent.status).toBe(202)
    expect(sent.body.runStatus).toBe('queued')

    const sse = await readSse(s, ALICE, sent.body.runId)
    expect(sse.status).toBe(200)
    const seqs = sse.events.map((e) => e.seq)
    expect(seqs).toEqual(seqs.map((_, i) => i + 1))
    expect(sse.events.at(-1)?.type).toBe('run.completed')

    const final = await messages(c)
    const assistant = final.at(-1)
    expect(assistant?.status).toBe('complete')
    expect(assistant?.run?.status).toBe('completed')
    expect(textContent(assistant?.parts ?? [])).toBe(reduceText(sse.events))
    expect(textContent(assistant?.parts ?? [])).toContain('What drives churn')

    const durable = await withTenant(s.db, { orgId: s.seeded.orgs.acme }, (tx) =>
      tx.select().from(runEvents).where(eq(runEvents.runId, sent.body.runId)),
    )
    const types = new Set(durable.map((e) => e.type))
    expect(types.has('message.delta')).toBe(false)
    expect(types.has('run.started')).toBe(true)
    expect(types.has('run.completed')).toBe(true)
  })

  it('resumes from Last-Event-ID with no duplicate text', async () => {
    const c = await newConversation()
    const sent = await send(c, '#long explain churn')
    const runId = sent.body.runId
    const head = await readSse(s, ALICE, runId, { stopAfter: (e) => e.seq >= 20 })
    expect(head.events.at(-1)?.seq).toBe(20)

    const tail = await readSse(s, ALICE, runId, { lastEventId: `${runId}:20` })
    expect(tail.events[0]?.seq).toBe(21)
    expect(tail.events.at(-1)?.type).toBe('run.completed')

    const final = await messages(c)
    expect(reduceText([...head.events, ...tail.events])).toBe(
      textContent(final.at(-1)?.parts ?? []),
    )
  })

  it('resumes from the message snapshot plus the stream tail', async () => {
    const c = await newConversation()
    const sent = await send(c, '#long explain churn')
    await readSse(s, ALICE, sent.body.runId, { stopAfter: (e) => e.seq >= 30 })
    await new Promise((r) => setTimeout(r, 250)) // let a checkpoint land
    const mid = (await messages(c)).at(-1)
    expect(mid?.snapshotSeq).toBeGreaterThan(0)

    const tail = await readSse(s, ALICE, sent.body.runId, {
      lastEventId: `${sent.body.runId}:${mid?.snapshotSeq}`,
    })
    const start = initRunState({
      runId: sent.body.runId,
      attempt: mid?.snapshotAttempt ?? 0,
      lastSeq: mid?.snapshotSeq ?? 0,
      parts: mid?.parts ?? [],
    })
    const final = (await messages(c)).at(-1)
    expect(reduceText(tail.events, start)).toBe(textContent(final?.parts ?? []))
  })

  it('keeps running after the client disconnects', async () => {
    const c = await newConversation()
    const sent = await send(c, '#long explain churn')
    await readSse(s, ALICE, sent.body.runId, { stopAfter: (e) => e.seq >= 5 })
    const run = await waitForRun(sent.body.runId, terminal)
    expect(run.status).toBe('completed')
  })

  it('answers 204 for a finished run', async () => {
    const c = await newConversation()
    const sent = await send(c, 'Revenue by month')
    await waitForRun(sent.body.runId, terminal)
    const sse = await readSse(s, ALICE, sent.body.runId)
    expect(sse.status).toBe(204)
  })

  it('ignores a Last-Event-ID from another run', async () => {
    const c = await newConversation()
    const sent = await send(c, '#long explain churn')
    const sse = await readSse(s, ALICE, sent.body.runId, {
      lastEventId: `${newId()}:50`,
      stopAfter: (e) => e.seq >= 1,
    })
    expect(sse.events[0]?.seq).toBe(1)
    await waitForRun(sent.body.runId, terminal)
  })

  it('tells a client to resync when its cursor is no longer in Redis', async () => {
    const c = await newConversation()
    const sent = await send(c, '#long explain churn')
    const runId = sent.body.runId
    await readSse(s, ALICE, runId, { stopAfter: (e) => e.seq >= 3 })
    // Simulate retention: the events this client still needs are gone from the stream.
    await s.redis.del(runKeys(runId).events)
    const sse = await readSse(s, ALICE, runId, { lastEventId: `${runId}:3` })
    expect(sse.controls).toContain('resync')
    expect(sse.events).toHaveLength(0)
    // The run itself is unaffected and still finishes.
    expect((await waitForRun(runId, terminal)).status).toBe('completed')
  })

  it('replays the terminal event from Postgres when Redis lost it', async () => {
    const store = s.deps.store
    const original = store.xaddAt.bind(store)
    store.xaddAt = async (runId, attempt, seq, type, json) => {
      if (type === 'run.completed') return
      return original(runId, attempt, seq, type, json)
    }
    try {
      const c = await newConversation()
      const sent = await send(c, '#long explain churn')
      const sse = await readSse(s, ALICE, sent.body.runId)
      expect(sse.events.at(-1)?.type).toBe('run.completed')
      expect(sse.controls).toContain('heartbeat')
    } finally {
      store.xaddAt = original
    }
  })
})

describe('double send and idempotency', () => {
  it('queues a message sent during an active run and runs it next', async () => {
    const c = await newConversation()
    const first = await send(c, '#long explain churn')
    const second = await send(c, 'Revenue by month')
    expect(second.status).toBe(202)
    expect(second.body.runStatus).toBe('waiting')
    expect(second.body.assistantMessage.status).toBe('pending')

    const conv = await s.call<{ activeRun: RunSummary; waitingRunIds: string[] }>(
      ALICE,
      'GET',
      `/api/conversations/${c}`,
    )
    expect(conv.body.activeRun.id).toBe(first.body.runId)
    expect(conv.body.waitingRunIds).toEqual([second.body.runId])

    expect((await waitForRun(first.body.runId, terminal)).status).toBe('completed')
    expect((await waitForRun(second.body.runId, terminal)).status).toBe('completed')
    const path = await messages(c)
    expect(path.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant'])
  })

  it('caps the queue at 3 waiting messages', async () => {
    const c = await newConversation()
    const first = await send(c, '#long explain churn')
    for (let i = 0; i < 3; i++)
      expect((await send(c, `#happy ${i}`)).body.runStatus).toBe('waiting')
    const full = await send(c, '#happy overflow')
    expect(full.status).toBe(409)
    expect(full.body.error?.code).toBe('queue_full')
    expect(full.body.activeRunId).toBe(first.body.runId)
  })

  it('returns the same run for a retried send, 422 for a reused id with another body', async () => {
    const c = await newConversation()
    const id = newId()
    const a = await send(c, 'Revenue by month', id)
    const b = await send(c, 'Revenue by month', id)
    expect(b.status).toBe(202)
    expect(b.body.runId).toBe(a.body.runId)
    const bad = await send(c, 'Something else', id)
    expect(bad.status).toBe(422)
    expect(bad.body.error?.code).toBe('idempotency_mismatch')
    await waitForRun(a.body.runId, terminal)
  })
})

describe('concurrent duplicates', () => {
  it('two identical sends at the same moment get one run, not two and not an error', async () => {
    const c = await newConversation()
    const id = newId()
    const [a, b] = await Promise.all([
      send(c, 'Revenue by month (concurrent)', id),
      send(c, 'Revenue by month (concurrent)', id),
    ])
    expect([a.status, b.status]).toEqual([202, 202])
    expect(b.body.runId).toBe(a.body.runId)
    const items = await messages(c)
    expect(items.filter((m) => m.role === 'user')).toHaveLength(1)
    await waitForRun(a.body.runId, terminal)
  })
})

describe('access', () => {
  it('lets a viewer read nothing private and send nothing', async () => {
    const c = await newConversation()
    expect((await send(c, 'hello', newId(), CAROL)).status).toBe(403)
    expect((await s.call(CAROL, 'GET', `/api/conversations/${c}`)).status).toBe(404)
  })

  it('hides another org entirely (404, not 403)', async () => {
    const c = await newConversation()
    const sent = await send(c, 'Revenue by month')
    expect((await s.call(BOB, 'GET', `/api/conversations/${c}`)).status).toBe(404)
    expect((await s.call(BOB, 'GET', `/api/runs/${sent.body.runId}`)).status).toBe(404)
    expect((await readSse(s, BOB, sent.body.runId)).status).toBe(404)
    expect((await send(c, 'hi', newId(), BOB)).status).toBe(404)
    await waitForRun(sent.body.runId, terminal)
  })
})
