import { hostname } from 'node:os'
import { ApprovalTimeoutJob, QUEUES, RunJob } from '@qa/contracts'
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
import { Queue, Worker } from 'bullmq'
import type { WorkerDeps } from './config.ts'
import { env } from './env.ts'
import { createGatewayTools } from './gateway-tools.ts'
import { startHealthServer } from './health.ts'
import { processRun } from './process-run.ts'
import { reap } from './reaper.ts'

const log = createLogger('worker')
const workerId = `${hostname()}:${process.pid}`
const { db, close: closeDb } = createDb(env.DATABASE_URL_APP)
const redis = createRedis(env.REDIS_URL)
const gateway = new ToolGateway({
  url: env.CLICKHOUSE_URL,
  ops: { user: env.CLICKHOUSE_OPS_USER, password: env.CLICKHOUSE_OPS_PASSWORD },
  staticChecks: env.GATEWAY_STATIC_CHECKS === 'on',
})
if (env.GATEWAY_STATIC_CHECKS === 'off')
  log.warn('GATEWAY_STATIC_CHECKS=off: only the database layer guards SQL')

const approvalQueue = createApprovalTimeoutQueue(redis)
const store = new RunStreamStore(redis)
const queue = createRunQueue(redis)
const deps: WorkerDeps = {
  db,
  store,
  queue,
  cancelBus: new CancelBus(redis.duplicate()),
  tools: createGatewayTools({
    gateway,
    db,
    secrets: process.env,
    approvalQueue,
    approvalTtlMs: env.APPROVAL_TTL_MS,
  }),
  log: log.child({ workerId }),
  config: {
    workerId,
    agentUrl: env.AGENT_URL,
    serviceSecret: env.SERVICE_JWT_SECRET,
    leaseMs: env.LEASE_MS,
    agentIdleMs: env.AGENT_IDLE_MS,
    checkpointMs: env.CHECKPOINT_MS,
    maxAttempts: env.MAX_ATTEMPTS,
    maxAgentSteps: 20,
  },
}

const runs = new Worker(QUEUES.runs, (job) => processRun(deps, RunJob.parse(job.data)), {
  connection: redis,
  concurrency: env.WORKER_CONCURRENCY,
  lockDuration: 30_000,
  stalledInterval: 15_000,
  maxStalledCount: 3,
})
runs.on('failed', (job, err) => log.error({ err, jobId: job?.id }, 'run job failed'))

// The reaper runs as a repeatable job, so only one worker reaps at a time.
const maintenance = new Queue(QUEUES.maintenance, { connection: redis })
await maintenance.upsertJobScheduler(
  'reaper',
  { every: env.REAPER_MS },
  { name: 'reaper', data: { v: 1 } },
)
const reaper = new Worker(QUEUES.maintenance, () => reap(deps), {
  connection: redis,
  concurrency: 1,
})

const timeouts = new Worker(
  QUEUES.approvalTimeouts,
  async (job) => {
    const j = ApprovalTimeoutJob.parse(job.data)
    await expireApproval({ db, store, queue }, { orgId: j.orgId, approvalId: j.approvalId })
  },
  { connection: redis, concurrency: 5 },
)

const health = startHealthServer(env.WORKER_HEALTH_PORT, () => runs.isRunning())
log.info({ workerId, port: env.WORKER_HEALTH_PORT }, 'worker started')

async function shutdown() {
  log.info('shutting down')
  await Promise.allSettled([
    runs.close(),
    reaper.close(),
    timeouts.close(),
    maintenance.close(),
    queue.close(),
    approvalQueue.close(),
  ])
  health.close()
  deps.cancelBus.close()
  await gateway.close()
  redis.disconnect()
  await closeDb()
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
