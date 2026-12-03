import { Redis } from 'ioredis'

/**
 * Per-run Redis keys. The `{runId}` hash tag keeps them on one cluster slot, which the Lua
 * scripts need. `cancel` is a pub/sub channel, named the same way.
 */
export function runKeys(runId: string) {
  return {
    events: `qa:run:{${runId}}:events`,
    seq: `qa:run:{${runId}}:seq`,
    attempt: `qa:run:{${runId}}:attempt`,
    cancel: `qa:run:{${runId}}:cancel`,
  }
}

export const FENCED = 'FENCED'
const SAFETY_TTL_MS = 24 * 60 * 60 * 1000
const DONE_TTL_S = 3600
export const STREAM_MAXLEN = 10_000

/** Raises the attempt key (never lowers it) and lifts seq to Postgres' last durable seq. */
const BEGIN_ATTEMPT = `
local cur = redis.call('GET', KEYS[1])
if (not cur) or tonumber(ARGV[1]) > tonumber(cur) then redis.call('SET', KEYS[1], ARGV[1]) end
local s = tonumber(redis.call('GET', KEYS[2]) or '0')
if s < tonumber(ARGV[2]) then redis.call('SET', KEYS[2], ARGV[2]) end
redis.call('PEXPIRE', KEYS[1], ARGV[3])
redis.call('PEXPIRE', KEYS[2], ARGV[3])
if redis.call('EXISTS', KEYS[3]) == 1 then redis.call('PEXPIRE', KEYS[3], ARGV[3]) end
return redis.call('GET', KEYS[1])`

/** Fenced append: allocate the next seq and XADD with id <seq>-0 in one step. */
const APPEND = `
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return redis.error_reply('${FENCED}') end
local seq = redis.call('INCR', KEYS[2])
redis.call('XADD', KEYS[3], 'MAXLEN', '~', ARGV[2], seq .. '-0', 't', ARGV[3], 'e', ARGV[4])
redis.call('PEXPIRE', KEYS[3], ARGV[5])
return seq`

/** Fenced seq allocation, for events whose Postgres transaction must commit before XADD. */
const ALLOC_SEQ = `
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return redis.error_reply('${FENCED}') end
return redis.call('INCRBY', KEYS[2], ARGV[2])`

/** Fenced XADD at a previously allocated seq. */
const XADD_AT = `
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return redis.error_reply('${FENCED}') end
redis.call('XADD', KEYS[3], 'MAXLEN', '~', ARGV[2], ARGV[3] .. '-0', 't', ARGV[4], 'e', ARGV[5])
redis.call('PEXPIRE', KEYS[3], ARGV[6])
return 1`

const FINISH = `
for i = 1, #KEYS do redis.call('EXPIRE', KEYS[i], ARGV[1]) end
return 1`

type Cmd = (...args: (string | number)[]) => Promise<unknown>
interface QaCommands {
  qaBeginAttempt: Cmd
  qaAppend: Cmd
  qaAllocSeq: Cmd
  qaXaddAt: Cmd
  qaFinish: Cmd
}

export function isFenced(e: unknown): boolean {
  return e instanceof Error && e.message.includes(FENCED)
}

/** Typed wrapper around the per-run Lua scripts. */
export class RunStreamStore {
  private readonly r: Redis & QaCommands

  constructor(readonly redis: Redis) {
    redis.defineCommand('qaBeginAttempt', { numberOfKeys: 3, lua: BEGIN_ATTEMPT })
    redis.defineCommand('qaAppend', { numberOfKeys: 3, lua: APPEND })
    redis.defineCommand('qaAllocSeq', { numberOfKeys: 2, lua: ALLOC_SEQ })
    redis.defineCommand('qaXaddAt', { numberOfKeys: 3, lua: XADD_AT })
    redis.defineCommand('qaFinish', { numberOfKeys: 3, lua: FINISH })
    this.r = redis as Redis & QaCommands
  }

  /** Returns the attempt now current in Redis; a value above `attempt` means we are fenced. */
  async beginAttempt(runId: string, attempt: number, pgLastSeq: number): Promise<number> {
    const k = runKeys(runId)
    const cur = await this.r.qaBeginAttempt(
      k.attempt,
      k.seq,
      k.events,
      attempt,
      pgLastSeq,
      SAFETY_TTL_MS,
    )
    return Number(cur)
  }

  async append(runId: string, attempt: number, type: string, json: string): Promise<number> {
    const k = runKeys(runId)
    const seq = await this.r.qaAppend(
      k.attempt,
      k.seq,
      k.events,
      attempt,
      STREAM_MAXLEN,
      type,
      json,
      SAFETY_TTL_MS,
    )
    return Number(seq)
  }

  /** Allocates `count` consecutive seqs and returns the first one. */
  async allocSeq(runId: string, attempt: number, count: number): Promise<number> {
    const k = runKeys(runId)
    const last = Number(await this.r.qaAllocSeq(k.attempt, k.seq, attempt, count))
    return last - count + 1
  }

  async xaddAt(
    runId: string,
    attempt: number,
    seq: number,
    type: string,
    json: string,
  ): Promise<void> {
    const k = runKeys(runId)
    await this.r.qaXaddAt(
      k.attempt,
      k.seq,
      k.events,
      attempt,
      STREAM_MAXLEN,
      seq,
      type,
      json,
      SAFETY_TTL_MS,
    )
  }

  /** After a terminal event: keep the stream an hour for late readers, then let it go. */
  async finish(runId: string): Promise<void> {
    const k = runKeys(runId)
    await this.r.qaFinish(k.attempt, k.seq, k.events, DONE_TTL_S)
  }
}

export function createRedis(url: string): Redis {
  // maxRetriesPerRequest: null is required by BullMQ workers and harmless elsewhere.
  return new Redis(url, { maxRetriesPerRequest: null })
}

/** Pub/sub fan-out of Stop requests to whichever worker holds the run. */
export class CancelBus {
  private readonly handlers = new Map<string, () => void>()

  constructor(private readonly sub: Redis) {
    void sub.psubscribe('qa:run:*:cancel')
    sub.on('pmessage', (_pattern: string, channel: string) => {
      const m = /^qa:run:\{(.+)\}:cancel$/.exec(channel)
      if (m?.[1]) this.handlers.get(m[1])?.()
    })
  }

  static publish(redis: Redis, runId: string): Promise<number> {
    return redis.publish(runKeys(runId).cancel, '1')
  }

  on(runId: string, fn: () => void): () => void {
    this.handlers.set(runId, fn)
    return () => {
      if (this.handlers.get(runId) === fn) this.handlers.delete(runId)
    }
  }

  close(): void {
    this.sub.disconnect()
  }
}
