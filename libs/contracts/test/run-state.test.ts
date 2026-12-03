import { describe, expect, it } from 'vitest'
import {
  initRunState,
  newId,
  nextTextPartIndex,
  parseRunEvent,
  type RunEventData,
  type RunEventEnvelope,
  type RunEventType,
  type RunViewState,
  reduceRunEvent,
  textContent,
} from '../src/index.ts'

const runId = newId()
const conversationId = newId()
const messageId = newId()

function makeStream() {
  let seq = 0
  return function ev<T extends RunEventType>(
    type: T,
    data: RunEventData<T>,
    attempt = 1,
  ): RunEventEnvelope {
    seq += 1
    return {
      v: 1,
      type,
      data,
      runId,
      conversationId,
      messageId,
      attempt,
      seq,
      ts: new Date(0).toISOString(),
    } as RunEventEnvelope
  }
}

function reduceAll(events: RunEventEnvelope[], start: RunViewState = initRunState()) {
  return events.reduce(reduceRunEvent, start)
}

/** A realistic run: steps, text interleaved with a tool call, completion. */
function happyRun(): RunEventEnvelope[] {
  const ev = makeStream()
  const toolCallId = newId()
  const out: RunEventEnvelope[] = [
    ev('run.started', { userMessageId: newId(), assistantMessageId: messageId }),
    ev('step.started', { stepId: 's1', agent: 'planner', title: 'Planning' }),
    ev('step.completed', { stepId: 's1', status: 'ok', summary: 'Split into 2 tasks' }),
    ev('tool_call.started', { toolCallId, name: 'run_sql', sql: 'SELECT 1', purpose: 'test' }),
    ev('tool_call.progress', { toolCallId, phase: 'running', elapsedMs: 1000 }),
    ev('tool_call.result', {
      toolCallId,
      status: 'succeeded',
      columns: [{ name: 'x', type: 'UInt8', masked: false }],
      preview: [[1]],
      rowCount: 1,
      truncated: false,
    }),
  ]
  for (const chunk of ['Rev', 'enue ', 'grew ', '12%.'])
    out.push(ev('message.delta', { partIndex: 2, text: chunk }))
  out.push(ev('message.completed', { messageId, status: 'complete', durationMs: 900 }))
  out.push(ev('run.completed', { usage: { inputTokens: 1, outputTokens: 2 }, durationMs: 900 }))
  return out
}

describe('parseRunEvent', () => {
  it('round-trips every known event in a run', () => {
    for (const e of happyRun()) expect(parseRunEvent(JSON.parse(JSON.stringify(e)))).toEqual(e)
  })

  it('keeps unknown types and rejects known types with bad data', () => {
    const [first] = happyRun()
    const unknown = parseRunEvent({ ...first, type: 'agent.thinking', data: { x: 1 } })
    expect('unknown' in unknown && unknown.unknown).toBe(true)
    expect(() => parseRunEvent({ ...first, type: 'message.delta', data: { text: 42 } })).toThrow()
  })
})

describe('reduceRunEvent', () => {
  it('builds parts and final status', () => {
    const s = reduceAll(happyRun())
    expect(s.status).toBe('completed')
    expect(s.parts.map((p) => p.type)).toEqual(['step', 'tool_call', 'text'])
    expect(s.parts[0]).toMatchObject({ status: 'ok', summary: 'Split into 2 tasks' })
    expect(s.parts[1]).toMatchObject({ status: 'succeeded', rowCount: 1 })
    expect(textContent(s.parts)).toBe('Revenue grew 12%.')
    expect(s.lastSeq).toBe(happyRun().length)
  })

  it('drops duplicates (seq <= lastSeq)', () => {
    const events = happyRun()
    const once = reduceAll(events)
    const twice = reduceAll([...events, ...events])
    expect(twice).toEqual(once)
  })

  it('is resume-safe for any split point with overlapping replay', () => {
    const events = happyRun()
    const expected = reduceAll(events)
    for (let k = 0; k <= events.length; k++) {
      const head = reduceAll(events.slice(0, k))
      const overlap = events.slice(Math.max(0, k - 3))
      expect(reduceAll(overlap, head)).toEqual(expected)
    }
  })

  it('resumes exactly from a snapshot', () => {
    const events = happyRun()
    const k = 6
    const snap = reduceAll(events.slice(0, k))
    const fromSnapshot = initRunState({
      runId,
      attempt: snap.attempt,
      lastSeq: snap.lastSeq,
      parts: snap.parts,
      status: 'running',
    })
    expect(reduceAll(events.slice(k), fromSnapshot).parts).toEqual(reduceAll(events).parts)
  })

  it('drops events from an older attempt but advances lastSeq', () => {
    const ev = makeStream()
    const s = reduceAll([
      ev('run.started', { userMessageId: newId(), assistantMessageId: messageId }),
      ev('message.delta', { partIndex: 0, text: 'old ' }),
      ev('run.attempt_started', { reason: 'failover', resetParts: true }, 2),
      ev('message.delta', { partIndex: 0, text: 'zombie' }, 1),
      ev('message.delta', { partIndex: 0, text: 'new' }, 2),
    ])
    expect(s.attempt).toBe(2)
    expect(s.lastSeq).toBe(5)
    expect(textContent(s.parts)).toBe('new')
  })

  it('keeps parts on resume without reset', () => {
    const ev = makeStream()
    const s = reduceAll([
      ev('message.delta', { partIndex: 0, text: 'before' }),
      ev('run.attempt_started', { reason: 'resume', resetParts: false }, 2),
    ])
    expect(textContent(s.parts)).toBe('before')
  })

  it('ignores unknown events but advances lastSeq', () => {
    const [first] = happyRun()
    if (!first) throw new Error('no events')
    const s = reduceRunEvent(initRunState(), {
      ...first,
      type: 'future.thing',
      data: {},
      unknown: true,
    })
    expect(s.lastSeq).toBe(first.seq)
    expect(s.parts).toEqual([])
  })

  it('tracks approval request and rejection', () => {
    const ev = makeStream()
    const toolCallId = newId()
    const approvalId = newId()
    const s = reduceAll([
      ev('tool_call.started', { toolCallId, name: 'run_sql', sql: 'SELECT email', purpose: 'p' }),
      ev('approval.requested', {
        approvalId,
        toolCallId,
        sql: 'SELECT email',
        reasons: ['pii_columns'],
        estimate: { rows: 10, tables: ['analytics.customers'] },
        expiresAt: new Date(0).toISOString(),
      }),
      ev('run.status', { status: 'awaiting_approval' }),
      ev('approval.resolved', { approvalId, decision: 'rejected', by: newId() }),
    ])
    expect(s.status).toBe('awaiting_approval')
    expect(s.parts).toMatchObject([
      { type: 'tool_call', status: 'rejected' },
      { type: 'approval', status: 'rejected' },
    ])
  })

  it('restarts an approved tool call in place instead of adding a second part', () => {
    const ev = makeStream()
    const toolCallId = newId()
    const started = { toolCallId, name: 'run_sql' as const, sql: 'SELECT 1', purpose: 'p' }
    const s = reduceAll([ev('tool_call.started', started), ev('tool_call.started', started)])
    expect(s.parts).toHaveLength(1)
  })

  it('nextTextPartIndex appends after non-text parts', () => {
    const ev = makeStream()
    const s = reduceAll([ev('step.started', { stepId: 's1', agent: 'planner', title: 't' })])
    expect(nextTextPartIndex(s)).toBe(1)
    const s2 = reduceRunEvent(s, ev('message.delta', { partIndex: 1, text: 'a' }))
    expect(nextTextPartIndex(s2)).toBe(1)
  })
})
