/**
 * A worker in its own process, so a test can kill -9 it mid-run. Configured from env by the
 * test; prints "ready" once it is consuming jobs.
 */
import { QUEUES, RunJob } from '@qa/contracts'
import { createDb } from '@qa/db'
import { CancelBus, createRedis, createRunQueue, RunStreamStore } from '@qa/events'
import { createLogger } from '@qa/obs'
import type { WorkerDeps } from '@qa/worker/config'
import { processRun } from '@qa/worker/process-run'
import { stubTools } from '@qa/worker/tools'
import { Worker } from 'bullmq'

const env = process.env as Record<string, string>
const log = createLogger('child-worker')
log.level = 'warn'
const redis = createRedis(env.REDIS_URL_TEST ?? '')
const { db } = createDb(env.DATABASE_URL_APP_TEST ?? '')
const deps: WorkerDeps = {
  db,
  store: new RunStreamStore(redis),
  queue: createRunQueue(redis),
  cancelBus: new CancelBus(redis.duplicate()),
  tools: stubTools,
  log,
  config: {
    workerId: env.CHILD_WORKER_ID ?? 'child',
    agentUrl: env.CHILD_AGENT_URL ?? '',
    serviceSecret: env.CHILD_SERVICE_SECRET ?? '',
    leaseMs: Number(env.CHILD_LEASE_MS ?? 1500),
    agentIdleMs: 5000,
    checkpointMs: 100,
    maxAttempts: 3,
    maxAgentSteps: 20,
  },
}
const worker = new Worker(QUEUES.runs, (job) => processRun(deps, RunJob.parse(job.data)), {
  connection: redis,
  concurrency: 5,
})
await worker.waitUntilReady()
process.stdout.write('ready\n')
