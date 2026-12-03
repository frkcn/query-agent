import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createServer as createAgentServer } from '@qa/agent-mock/server'
import { createApp } from '@qa/api/app'
import { createAuth } from '@qa/api/auth'
import { seed } from '@qa/api/seed'
import {
  ApprovalTimeoutJob,
  parseRunEvent,
  QUEUES,
  type RunEventEnvelope,
  RunJob,
  type UnknownRunEvent,
} from '@qa/contracts'
import { createDb } from '@qa/db'
import {
  CancelBus,
  createApprovalTimeoutQueue,
  createRedis,
  createRunQueue,
  expireApproval,
  RunStreamStore,
} from '@qa/events'
import { createLogger } from '@qa/obs'
import { ToolGateway } from '@qa/tool-gateway'
import type { WorkerDeps } from '@qa/worker/config'
import { createGatewayTools } from '@qa/worker/gateway-tools'
import { processRun } from '@qa/worker/process-run'
import { reap } from '@qa/worker/reaper'
import type { ToolRunner } from '@qa/worker/tools'
import { Worker } from 'bullmq'
import { sql } from 'drizzle-orm'
import { createParser } from 'eventsource-parser'

export const WEB_ORIGIN = 'http://localhost:5173'
export const PASSWORD = 'integration-password'
const SECRET = 'integration-service-secret-integration!!'

function listen(app: {
  listen: (port: number, cb: () => void) => Server
}): Promise<{ server: Server; url: string }> {
  return new Promise((resolve) => {
    const server = app.listen(0, () => {
      resolve({ server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` })
    })
  })
}

export interface StackOptions {
  agentSpeed?: number
  leaseMs?: number
  agentIdleMs?: number
  sseHeartbeatMs?: number
  tools?: ToolRunner
  staticChecks?: boolean
  approvalTtlMs?: number
  /** Start without a worker (tests that need runs to stay queued). */
  noWorker?: boolean
}

/** API, agent-mock and a worker in-process, on the test database and Redis DB 1. */
export async function startStack(opts: StackOptions = {}) {
  const log = createLogger('it')
  log.level = process.env.IT_LOG_LEVEL ?? 'warn'

  const owner = createDb(process.env.DATABASE_URL_OWNER_TEST ?? '', { max: 1 })
  await owner.db.execute(sql`
    truncate table audit_log, query_results, approvals, tool_calls, run_events, runs, messages,
      conversations, data_sources, invitation, member, session, account, verification,
      organization, "user" cascade`)
  await owner.close()

  const redisUrl = process.env.REDIS_URL_TEST ?? 'redis://localhost:56379/1'
  const redis = createRedis(redisUrl)
  await redis.flushdb()

  const dbh = createDb(process.env.DATABASE_URL_APP_TEST ?? '', { max: 10 })
  const seeded = await seed(dbh.db, PASSWORD)

  const agent = await listen(
    createAgentServer({ secret: SECRET, speed: opts.agentSpeed ?? 0, log }),
  )

  const queue = createRunQueue(redis)
  const approvalQueue = createApprovalTimeoutQueue(redis)
  const store = new RunStreamStore(redis)
  const cancelBus = new CancelBus(redis.duplicate())
  const gateway = new ToolGateway({
    url: process.env.CLICKHOUSE_URL ?? 'http://localhost:58123',
    ops: { user: 'gateway_ops', password: process.env.CLICKHOUSE_OPS_PASSWORD ?? 'ops_dev' },
    staticChecks: opts.staticChecks ?? true,
  })
  const auth = createAuth({
    db: dbh.db,
    secret: 'integration-auth-secret-integration-auth',
    baseURL: WEB_ORIGIN,
    trustedOrigins: [WEB_ORIGIN],
  })
  const api = await listen(
    createApp({
      db: dbh.db,
      auth,
      redis,
      queue,
      store,
      log,
      webOrigin: WEB_ORIGIN,
      sseHeartbeatMs: opts.sseHeartbeatMs ?? 500,
      gateway,
      secrets: process.env,
    }),
  )

  const deps: WorkerDeps = {
    db: dbh.db,
    store,
    queue,
    cancelBus,
    tools:
      opts.tools ??
      createGatewayTools({
        gateway,
        db: dbh.db,
        secrets: process.env,
        approvalQueue,
        approvalTtlMs: opts.approvalTtlMs ?? 60_000,
      }),
    log,
    config: {
      workerId: 'it-worker-1',
      agentUrl: agent.url,
      serviceSecret: SECRET,
      leaseMs: opts.leaseMs ?? 5000,
      agentIdleMs: opts.agentIdleMs ?? 5000,
      checkpointMs: 100,
      maxAttempts: 3,
      maxAgentSteps: 20,
    },
  }
  const startWorker = () =>
    new Worker(QUEUES.runs, (job) => processRun(deps, RunJob.parse(job.data)), {
      connection: redis,
      concurrency: 5,
    })
  let worker = opts.noWorker ? null : startWorker()
  const timeouts = new Worker(
    QUEUES.approvalTimeouts,
    async (job) => {
      const j = ApprovalTimeoutJob.parse(job.data)
      await expireApproval(
        { db: dbh.db, store, queue },
        { orgId: j.orgId, approvalId: j.approvalId },
      )
    },
    { connection: redis },
  )

  const cookies = new Map<string, string>()
  async function signIn(email: string): Promise<string> {
    const cached = cookies.get(email)
    if (cached) return cached
    const res = await fetch(`${api.url}/api/auth/sign-in/email`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: WEB_ORIGIN },
      body: JSON.stringify({ email, password: PASSWORD }),
    })
    if (res.status !== 200) throw new Error(`sign-in failed ${res.status}`)
    const cookie = res.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ')
    cookies.set(email, cookie)
    return cookie
  }

  async function call<T = unknown>(
    email: string,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ status: number; body: T }> {
    const res = await fetch(`${api.url}${path}`, {
      method,
      headers: {
        cookie: await signIn(email),
        origin: WEB_ORIGIN,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    const text = await res.text()
    return { status: res.status, body: (text ? JSON.parse(text) : undefined) as T }
  }

  return {
    api,
    agent,
    deps,
    store,
    redis,
    queue,
    seeded,
    db: dbh.db,
    gateway,
    signIn,
    call,
    reap: (o?: { queuedAfterMs?: number }) => reap(deps, o),
    startWorker() {
      worker ??= startWorker()
    },
    async stopWorker() {
      await worker?.close()
      worker = null
    },
    async close() {
      await worker?.close()
      await timeouts.close()
      await queue.close()
      await approvalQueue.close()
      cancelBus.close()
      api.server.closeAllConnections()
      agent.server.closeAllConnections()
      api.server.close()
      agent.server.close()
      redis.disconnect()
      await gateway.close()
      await dbh.close()
    },
  }
}

export type Stack = Awaited<ReturnType<typeof startStack>>

export type StreamEvent = RunEventEnvelope | UnknownRunEvent

export interface SseResult {
  status: number
  events: StreamEvent[]
  controls: string[]
}

/**
 * Reads a run's SSE stream like the browser does (fetch + Last-Event-ID). Stops at the end of
 * the stream, or when `stopAfter` returns true.
 */
export async function readSse(
  stack: Stack,
  email: string,
  runId: string,
  opts: { lastEventId?: string; stopAfter?: (e: StreamEvent) => boolean } = {},
): Promise<SseResult> {
  const ac = new AbortController()
  const res = await fetch(`${stack.api.url}/api/runs/${runId}/events`, {
    headers: {
      cookie: await stack.signIn(email),
      accept: 'text/event-stream',
      ...(opts.lastEventId ? { 'last-event-id': opts.lastEventId } : {}),
    },
    signal: ac.signal,
  })
  const out: SseResult = { status: res.status, events: [], controls: [] }
  if (res.status !== 200 || !res.body) return out
  let stop = false
  const parser = createParser({
    onEvent(e) {
      if (stop) return
      if (e.id) {
        const env = parseRunEvent(JSON.parse(e.data))
        out.events.push(env)
        if (opts.stopAfter?.(env)) stop = true
      } else {
        out.controls.push(e.event ?? 'message')
      }
    },
  })
  const decoder = new TextDecoder()
  try {
    for await (const chunk of res.body) {
      parser.feed(decoder.decode(chunk, { stream: true }))
      if (stop) {
        ac.abort()
        break
      }
    }
  } catch (e) {
    if (!stop) throw e
  }
  return out
}
