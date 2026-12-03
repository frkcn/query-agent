import { parseRunEvent, type RunEventEnvelope, type UnknownRunEvent } from '@qa/contracts'
import type { Redis } from 'ioredis'
import { runKeys } from './store.ts'

export type ReadItem =
  | { kind: 'event'; env: RunEventEnvelope | UnknownRunEvent }
  /** The block timed out with nothing new: time for a heartbeat and a Postgres check. */
  | { kind: 'idle' }
  /** The client's cursor is no longer in Redis; it must reload the snapshot and tail from it. */
  | { kind: 'resync'; reason: 'retention' | 'stream_missing' }

function seqOf(id: string): number {
  return Number(id.split('-')[0])
}

function toEnvelope(id: string, fields: string[]): RunEventEnvelope | UnknownRunEvent {
  const i = fields.indexOf('e')
  const body = JSON.parse(fields[i + 1] ?? '{}') as object
  return parseRunEvent({ ...body, seq: seqOf(id) })
}

/**
 * Tails one run's stream after `afterSeq`. Uses its own connection (XREAD BLOCK holds it), which
 * is closed when `signal` aborts.
 */
export async function* readRunEvents(opts: {
  redis: Redis
  runId: string
  afterSeq: number
  signal: AbortSignal
  blockMs?: number
}): AsyncGenerator<ReadItem> {
  const key = runKeys(opts.runId).events
  const conn = opts.redis.duplicate()
  const onAbort = () => conn.disconnect()
  opts.signal.addEventListener('abort', onAbort, { once: true })
  try {
    const first = (await conn.xrange(key, '-', '+', 'COUNT', 1))[0]
    if (first && seqOf(first[0]) > opts.afterSeq + 1) {
      yield { kind: 'resync', reason: 'retention' }
      return
    }
    if (!first && opts.afterSeq > 0) {
      yield { kind: 'resync', reason: 'stream_missing' }
      return
    }

    let cursor = `${opts.afterSeq}-0`
    while (!opts.signal.aborted) {
      const res = (await conn.xread(
        'COUNT',
        200,
        'BLOCK',
        opts.blockMs ?? 15_000,
        'STREAMS',
        key,
        cursor,
      )) as [string, [string, string[]][]][] | null
      if (!res) {
        yield { kind: 'idle' }
        continue
      }
      for (const [, entries] of res) {
        for (const [id, fields] of entries) {
          cursor = id
          yield { kind: 'event', env: toEnvelope(id, fields) }
        }
      }
    }
  } catch (e) {
    if (!opts.signal.aborted) throw e
  } finally {
    opts.signal.removeEventListener('abort', onAbort)
    conn.disconnect()
  }
}
