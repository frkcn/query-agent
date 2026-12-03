import { type ChildProcess, spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { LONG_ANSWER } from '@qa/agent-mock/scenarios'
import { initRunState, reduceRunEvent, textContent } from '@qa/contracts'
import { runEvents, withTenant } from '@qa/db'
import { and, eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { ALICE, lastAnswer, startRun, waitForRun } from '../src/helpers.ts'
import { readSse, type Stack, startStack } from '../src/stack.ts'

const CHILD = fileURLToPath(new URL('../src/worker-child.ts', import.meta.url))
const ROOT = fileURLToPath(new URL('../../..', import.meta.url))

let s: Stack
let child: ChildProcess | undefined

beforeAll(async () => {
  // No in-process worker at first: the child process must be the one that takes the run.
  s = await startStack({ agentSpeed: 0.2, leaseMs: 1500, noWorker: true })
})
afterEach(() => {
  child?.kill('SIGKILL')
  child = undefined
})
afterAll(async () => {
  await s.close()
})

function startChild(): Promise<ChildProcess> {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ['--import', 'tsx', CHILD], {
      cwd: ROOT,
      env: {
        ...process.env,
        CHILD_AGENT_URL: s.agent.url,
        CHILD_SERVICE_SECRET: s.deps.config.serviceSecret,
        CHILD_LEASE_MS: '1500',
        CHILD_WORKER_ID: 'child-a',
      },
      stdio: ['ignore', 'pipe', 'inherit'],
    })
    p.stdout?.on('data', (d: Buffer) => {
      if (d.toString().includes('ready')) resolve(p)
    })
    p.on('exit', (code) => reject(new Error(`child exited early (${code})`)))
  })
}

async function waitForSeq(runId: string, seq: number) {
  await readSse(s, ALICE, runId, { stopAfter: (e) => e.seq >= seq })
}

describe('worker failover', () => {
  it('a SIGKILLed worker is replaced: attempt 2 restarts the answer, no duplicate text', async () => {
    child = await startChild()
    const { conversationId, runId } = await startRun(s, '#long explain churn')
    await waitForSeq(runId, 15)
    child.kill('SIGKILL')
    child = undefined

    s.startWorker()
    try {
      // Lease (1.5 s) expires, then the reaper hands the run to the surviving worker.
      await new Promise((r) => setTimeout(r, 1700))
      expect(await s.reap({ queuedAfterMs: 60_000 })).toBeGreaterThanOrEqual(1)
      const run = await waitForRun(s, runId)
      expect(run.status).toBe('completed')
      expect(run.attempt).toBe(2)

      const durable = await withTenant(s.db, { orgId: s.seeded.orgs.acme }, (tx) =>
        tx
          .select()
          .from(runEvents)
          .where(and(eq(runEvents.runId, runId), eq(runEvents.type, 'run.attempt_started'))),
      )
      expect(durable.map((e) => e.data)).toEqual([{ reason: 'failover', resetParts: true }])

      // Text the client already saw from attempt 1 is reset, then replayed once by attempt 2.
      expect(textContent((await lastAnswer(s, conversationId)).parts)).toBe(LONG_ANSWER)
    } finally {
      await s.stopWorker()
    }
  })

  it('a client that streamed attempt 1 ends with exactly the attempt-2 text', async () => {
    child = await startChild()
    const { runId } = await startRun(s, '#long explain churn')
    const head = await readSse(s, ALICE, runId, { stopAfter: (e) => e.seq >= 12 })
    child.kill('SIGKILL')
    child = undefined
    s.startWorker()
    try {
      await new Promise((r) => setTimeout(r, 1700))
      await s.reap({ queuedAfterMs: 60_000 })
      const last = head.events.at(-1)?.seq ?? 0
      const tail = await readSse(s, ALICE, runId, { lastEventId: `${runId}:${last}` })
      const seqs = [...head.events, ...tail.events].map((e) => e.seq)
      expect(seqs).toEqual([...seqs].sort((a, b) => a - b))
      expect(new Set(seqs).size).toBe(seqs.length)
      const state = [...head.events, ...tail.events].reduce(reduceRunEvent, initRunState())
      expect(state.status).toBe('completed')
      expect(textContent(state.parts)).toBe(LONG_ANSWER)
    } finally {
      await s.stopWorker()
    }
  })

  it('the reaper finishes a cancel whose worker died', async () => {
    child = await startChild()
    const { conversationId, runId } = await startRun(s, '#long explain churn')
    await waitForSeq(runId, 10)
    child.kill('SIGKILL')
    child = undefined

    const stop = await s.call<{ status: string }>(ALICE, 'POST', `/api/runs/${runId}/cancel`)
    expect(stop.body.status).toBe('cancelling')
    await new Promise((r) => setTimeout(r, 1700))
    expect(await s.reap({ queuedAfterMs: 60_000 })).toBe(1)

    const run = await waitForRun(s, runId)
    expect(run.status).toBe('cancelled')
    expect(run.attempt).toBe(2)
    const answer = await lastAnswer(s, conversationId)
    expect(answer.status).toBe('cancelled')
    expect(textContent(answer.parts).length).toBeGreaterThan(0)
  })
})
