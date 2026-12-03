import {
  isDurableEventType,
  nextTextPartIndex,
  RUN_EVENT_DATA,
  type RunEventData,
  type RunEventEnvelope,
  type RunEventType,
  type RunViewState,
  reduceRunEvent,
  textContent,
} from '@qa/contracts'
import { type Db, runEvents, type Tx, withTenant } from '@qa/db'
import { sql } from 'drizzle-orm'
import { isFenced, type RunStreamStore } from './store.ts'

/** This writer's attempt is no longer current (Redis FENCED or a fenced Postgres write missed). */
export class LeaseLostError extends Error {
  constructor(message = 'lease lost') {
    super(message)
    this.name = 'LeaseLostError'
  }
}

export interface WriterIdentity {
  orgId: string
  userId?: string
  runId: string
  conversationId: string
  messageId: string
  attempt: number
}

export type EventInput = { [T in RunEventType]: { type: T; data: RunEventData<T> } }[RunEventType]

/**
 * The single writer for one run attempt (invariant 2). Every write is serialized through one
 * promise chain, text deltas are coalesced, and every write is fenced on `attempt`:
 * - ordinary events: Lua append (seq + XADD), then for durable types a fenced run_events insert;
 * - state-moving events (`transition`): allocate seqs, commit Postgres, *then* XADD, so a client
 *   that sees a terminal event in Redis always finds the history already committed.
 */
export class RunEventWriter {
  private chain: Promise<unknown> = Promise.resolve()
  private failure: Error | undefined
  private buffer = ''
  private timer: ReturnType<typeof setTimeout> | undefined
  private _state: RunViewState

  constructor(
    private readonly deps: { store: RunStreamStore; db: Db },
    readonly id: WriterIdentity,
    initial: RunViewState,
    private readonly coalesceMs = 40,
  ) {
    this._state = initial
  }

  get state(): RunViewState {
    return this._state
  }

  get failed(): Error | undefined {
    return this.failure
  }

  emit<T extends RunEventType>(type: T, data: RunEventData<T>): Promise<RunEventEnvelope> {
    this.flushBuffer()
    return this.serial(() => this.appendNow(type, data))
  }

  /** Buffers answer text; it goes out as one `message.delta` per coalescing window. */
  delta(text: string): void {
    this.buffer += text
    this.timer ??= setTimeout(() => this.flushBuffer(), this.coalesceMs)
  }

  /** Resolves once everything buffered or queued so far is written. */
  async flush(): Promise<void> {
    this.flushBuffer()
    await this.serial(async () => undefined)
  }

  /**
   * Writes events that move run state. `txFn` runs inside the tenant transaction first and must
   * do the fenced CAS (throwing LeaseLostError when it matches no row); it receives the state as
   * it will be after these events, for finalizing the message.
   */
  transition(
    events: EventInput[],
    txFn: (tx: Tx, after: RunViewState, envs: RunEventEnvelope[]) => Promise<void>,
  ): Promise<RunEventEnvelope[]> {
    this.flushBuffer()
    return this.serial(async () => {
      const first = await this.fenced(() =>
        this.deps.store.allocSeq(this.id.runId, this.id.attempt, events.length),
      )
      const envs = events.map((e, i) => this.envelope(e.type, e.data, first + i))
      const after = envs.reduce(reduceRunEvent, this._state)
      const lastSeq = first + events.length - 1
      await withTenant(this.deps.db, this.ctx(), async (tx) => {
        await txFn(tx, after, envs)
        const durable = envs.filter((e) => isDurableEventType(e.type))
        if (durable.length > 0) {
          await tx.insert(runEvents).values(
            durable.map((e) => ({
              orgId: this.id.orgId,
              runId: this.id.runId,
              seq: e.seq,
              attempt: e.attempt,
              type: e.type,
              data: e.data,
            })),
          )
        }
        await tx.execute(
          sql`update runs set last_seq = greatest(last_seq, ${lastSeq}) where id = ${this.id.runId}`,
        )
      })
      for (const e of envs) {
        await this.fenced(() =>
          this.deps.store.xaddAt(this.id.runId, this.id.attempt, e.seq, e.type, this.body(e)),
        )
      }
      this._state = after
      return envs
    })
  }

  /**
   * Saves the current parts as the message snapshot (resume point for late joiners). Fenced: a
   * zombie's checkpoint updates nothing. Returns false when fenced.
   */
  checkpoint(): Promise<boolean> {
    return this.serial(async () => {
      const s = this._state
      const res = await withTenant(this.deps.db, this.ctx(), (tx) =>
        tx.execute(sql`
          update messages m
          set parts = ${JSON.stringify(s.parts)}::jsonb,
              text_content = ${textContent(s.parts)},
              snapshot_seq = ${s.lastSeq},
              snapshot_attempt = ${this.id.attempt},
              updated_at = now()
          from runs r
          where m.id = ${this.id.messageId} and r.id = ${this.id.runId}
            and r.attempt = ${this.id.attempt} and r.status in ('running', 'cancelling')`),
      )
      return (res.rowCount ?? 0) > 0
    })
  }

  close(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = undefined
  }

  private ctx() {
    return { orgId: this.id.orgId, ...(this.id.userId ? { userId: this.id.userId } : {}) }
  }

  private flushBuffer(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = undefined
    if (!this.buffer) return
    const text = this.buffer
    this.buffer = ''
    this.serial(() =>
      this.appendNow('message.delta', { partIndex: nextTextPartIndex(this._state), text }),
    ).catch(() => undefined)
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.chain.then(() => {
      if (this.failure) throw this.failure
      return fn()
    })
    this.chain = p.catch((e: unknown) => {
      this.failure ??= e instanceof Error ? e : new Error(String(e))
    })
    return p
  }

  private async fenced<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn()
    } catch (e) {
      if (isFenced(e)) throw new LeaseLostError('fenced in redis')
      throw e
    }
  }

  private envelope<T extends RunEventType>(type: T, data: RunEventData<T>, seq: number) {
    RUN_EVENT_DATA[type].parse(data)
    return {
      v: 1,
      type,
      runId: this.id.runId,
      conversationId: this.id.conversationId,
      messageId: this.id.messageId,
      attempt: this.id.attempt,
      seq,
      ts: new Date().toISOString(),
      data,
    } as RunEventEnvelope
  }

  /** Stream field `e`: the envelope without seq (the reader takes seq from the entry id). */
  private body(env: RunEventEnvelope): string {
    const { seq: _seq, ...rest } = env
    return JSON.stringify(rest)
  }

  private async appendNow<T extends RunEventType>(type: T, data: RunEventData<T>) {
    const draft = this.envelope(type, data, 1)
    const seq = await this.fenced(() =>
      this.deps.store.append(this.id.runId, this.id.attempt, type, this.body(draft)),
    )
    const env = { ...draft, seq } as RunEventEnvelope
    if (isDurableEventType(type)) {
      const res = await withTenant(this.deps.db, this.ctx(), (tx) =>
        tx.execute(sql`
          with r as (
            update runs set last_seq = greatest(last_seq, ${seq}), updated_at = now()
            where id = ${this.id.runId} and attempt = ${this.id.attempt}
              and status in ('running', 'cancelling')
            returning id
          )
          insert into run_events (org_id, run_id, seq, attempt, type, data)
          select ${this.id.orgId}, ${this.id.runId}, ${seq}, ${this.id.attempt}, ${type},
                 ${JSON.stringify(data)}::jsonb
          from r`),
      )
      if ((res.rowCount ?? 0) === 0) throw new LeaseLostError('fenced in postgres')
    }
    this._state = reduceRunEvent(this._state, env)
    return env
  }
}
