import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import {
  type AgentStepRequest,
  type AgentToolResult,
  newId,
  type ParsedAgentFrame,
  parseAgentFrame,
} from '@qa/contracts'
import { signServiceToken } from '@qa/contracts/service-token'
import { createParser } from 'eventsource-parser'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createServer } from '../src/server.ts'

const SECRET = 'test-secret-test-secret-test-secret!!'
const orgId = newId()

function listen(opts: {
  speed: number
  pingMs?: number
}): Promise<{ url: string; server: Server }> {
  return new Promise((resolve) => {
    const server = createServer({ secret: SECRET, ...opts }).listen(0, () => {
      resolve({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server })
    })
  })
}

let fast: { url: string; server: Server }
beforeAll(async () => {
  fast = await listen({ speed: 0 })
})
afterAll(() => {
  fast.server.close()
})

interface StepResult {
  status: number
  frames: ParsedAgentFrame[]
  /** True when the connection dropped instead of ending cleanly. */
  broken: boolean
}

async function postStep(
  base: string,
  body: AgentStepRequest,
  opts: { token?: string; signal?: AbortSignal; onFrame?: (f: ParsedAgentFrame) => void } = {},
): Promise<StepResult> {
  const token =
    opts.token ??
    (await signServiceToken({ orgId, runId: body.runId, attempt: body.attempt }, SECRET))
  const res = await fetch(`${base}/v1/runs/${body.runId}/steps`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: opts.signal,
  })
  const frames: ParsedAgentFrame[] = []
  if (res.status !== 200 || !res.body) return { status: res.status, frames, broken: false }
  const parser = createParser({
    onEvent(e) {
      const f = parseAgentFrame(e.event ?? 'message', e.data)
      frames.push(f)
      opts.onFrame?.(f)
    },
  })
  const decoder = new TextDecoder()
  let broken = false
  try {
    for await (const chunk of res.body) parser.feed(decoder.decode(chunk, { stream: true }))
  } catch {
    broken = true
  }
  return { status: res.status, frames, broken }
}

function request(userText: string, extra: Partial<AgentStepRequest> = {}): AgentStepRequest {
  return {
    v: 1,
    runId: newId(),
    conversationId: newId(),
    attempt: 1,
    input: { userText, history: [] },
    toolResults: [],
    ...extra,
  }
}

/** A plausible successful result: one column per `AS alias` in the SQL, two rows. */
function fakeResult(callId: string, sql: string): AgentToolResult {
  const names = [...sql.matchAll(/\bAS (\w+)/g)].map((m) => m[1] ?? 'x').filter((n) => n.length > 1)
  const cols = names.length ? names : ['value']
  return {
    callId,
    name: 'run_sql',
    status: 'succeeded',
    columns: cols.map((name) => ({ name, type: 'String', masked: name === 'email' })),
    rows: [cols.map((_, i) => (i === 0 ? 'a' : 10)), cols.map((_, i) => (i === 0 ? 'b' : 20))],
    rowCount: 2,
  }
}

/** Collapses text deltas so golden snapshots stay readable. */
function condense(frames: ParsedAgentFrame[]): unknown[] {
  const out: unknown[] = []
  for (const f of frames) {
    if (f.kind !== 'event') {
      out.push(f.kind === 'invalid' ? { invalid: f.type } : { unknown: f.type })
      continue
    }
    const last = out.at(-1) as { text?: string } | undefined
    if (f.event.type === 'agent.text_delta' && last && typeof last.text === 'string') {
      last.text += f.event.data.text
    } else if (f.event.type === 'agent.text_delta') {
      out.push({ text: f.event.data.text })
    } else if (f.event.type !== 'agent.ping') {
      out.push(f.event)
    }
  }
  return out
}

/** Plays the worker: POST, run any requested tool with `answer`, POST again until done. */
async function drive(
  userText: string,
  answer: (callId: string, sql: string) => AgentToolResult = fakeResult,
) {
  const base = request(userText)
  const toolResults: AgentToolResult[] = []
  const transcript: unknown[] = []
  for (let i = 0; i < 6; i++) {
    const r = await postStep(fast.url, { ...base, toolResults })
    transcript.push({ post: i + 1, events: condense(r.frames) })
    const last = r.frames.at(-1)
    if (last?.kind !== 'event' || last.event.type !== 'agent.tool_call') return transcript
    toolResults.push(answer(last.event.data.callId, last.event.data.args.sql))
  }
  throw new Error('too many steps')
}

describe('scenarios (golden)', () => {
  for (const text of [
    'Revenue by month for last year',
    'Revenue by month /chart',
    '#long explain churn',
    'Top customers with their emails',
    '#cost count all events',
    '#slow full scan',
    '#tenant',
    '#crash',
  ]) {
    it(text, async () => {
      expect(await drive(text)).toMatchSnapshot()
    })
  }

  it('approval rejected: agent adapts and reruns without email', async () => {
    const t = await drive('Top customers with their emails', (callId, sql) =>
      sql.includes('email')
        ? { callId, name: 'run_sql', status: 'rejected', reason: 'no PII' }
        : fakeResult(callId, sql),
    )
    expect(t).toMatchSnapshot()
  })

  it('forbidden: both statements fail and the agent explains', async () => {
    const t = await drive('#forbidden drop it', (callId) => ({
      callId,
      name: 'run_sql',
      status: 'failed',
      error: { code: 'sql_rejected', message: 'read-only' },
    }))
    expect(t).toMatchSnapshot()
  })
})

describe('protocol', () => {
  it('resumes after the last tool result without re-emitting earlier steps', async () => {
    const req = request('Revenue by month')
    const first = await postStep(fast.url, req)
    const call = first.frames.at(-1)
    if (call?.kind !== 'event' || call.event.type !== 'agent.tool_call')
      throw new Error('no tool call')
    const second = await postStep(fast.url, {
      ...req,
      toolResults: [fakeResult(call.event.data.callId, call.event.data.args.sql)],
    })
    const events = second.frames.filter((f) => f.kind === 'event' && f.event.type !== 'agent.ping')
    expect(events[0]).toMatchObject({
      event: { type: 'agent.step_completed', data: { stepId: 's3' } },
    })
    expect(events.at(-1)).toMatchObject({ event: { type: 'agent.done' } })
  })

  it('rejects a stale attempt with 409', async () => {
    const req = request('#happy')
    expect((await postStep(fast.url, { ...req, attempt: 2 })).status).toBe(200)
    expect((await postStep(fast.url, { ...req, attempt: 1 })).status).toBe(409)
  })

  it('401 on a bad token, 403 on a token for another run', async () => {
    const req = request('#happy')
    expect((await postStep(fast.url, req, { token: 'nope' })).status).toBe(401)
    const other = await signServiceToken({ orgId, runId: newId(), attempt: 1 }, SECRET)
    expect((await postStep(fast.url, req, { token: other })).status).toBe(403)
  })

  it('403 when the body attempt does not match the token', async () => {
    const req = request('#happy')
    const token = await signServiceToken({ orgId, runId: req.runId, attempt: 3 }, SECRET)
    expect((await postStep(fast.url, req, { token })).status).toBe(403)
  })

  it('crash drops the socket on attempt 1 only', async () => {
    const req = request('#crash')
    const a1 = await postStep(fast.url, req)
    expect(
      a1.broken || !a1.frames.some((f) => f.kind === 'event' && f.event.type === 'agent.done'),
    ).toBe(true)
    const a2 = await postStep(fast.url, { ...req, attempt: 2 })
    expect(a2.frames.at(-1)).toMatchObject({ event: { type: 'agent.done' } })
  })

  it('malformed emits an unknown type, then an invalid known type', async () => {
    const r = await postStep(fast.url, request('#malformed'))
    const kinds = r.frames.filter((f) => f.kind !== 'event').map((f) => f.kind)
    expect(kinds).toEqual(['unknown', 'invalid'])
  })
})

describe('timing', () => {
  let slow: { url: string; server: Server }
  beforeAll(async () => {
    slow = await listen({ speed: 1, pingMs: 50 })
  })
  afterAll(() => {
    slow.server.close()
  })

  it('cancel aborts an open stream within 100 ms', async () => {
    const req = request('#long explain churn')
    let sawText!: () => void
    const textSeen = new Promise<void>((r) => {
      sawText = r
    })
    const pending = postStep(slow.url, req, {
      onFrame: (f) => {
        if (f.kind === 'event' && f.event.type === 'agent.text_delta') sawText()
      },
    })
    await textSeen
    const token = await signServiceToken({ orgId, runId: req.runId, attempt: 1 }, SECRET)
    const started = Date.now()
    const res = await fetch(`${slow.url}/v1/runs/${req.runId}/cancel`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ attempt: 1 }),
    })
    expect(res.status).toBe(202)
    const r = await pending
    expect(Date.now() - started).toBeLessThan(100)
    expect(r.frames.some((f) => f.kind === 'event' && f.event.type === 'agent.done')).toBe(false)
  })

  it('silence sends nothing, pings included', async () => {
    const ac = new AbortController()
    const frames: ParsedAgentFrame[] = []
    const pending = postStep(slow.url, request('#timeout'), {
      signal: ac.signal,
      onFrame: (f) => frames.push(f),
    }).catch(() => undefined)
    const kinds = () => frames.map((f) => (f.kind === 'event' ? f.event.type : f.kind))
    // Before the first event the model is "thinking" (time to first token), and pings flow.
    await vi.waitFor(() => expect(kinds()).toContain('agent.step_started'), { timeout: 3000 })
    const after = frames.length
    await new Promise((r) => setTimeout(r, 300))
    ac.abort()
    await pending
    expect(kinds().slice(after)).toEqual([])
  })
})
