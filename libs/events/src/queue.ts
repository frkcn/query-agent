import { context, propagation } from '@opentelemetry/api'
import { type ApprovalTimeoutJob, QUEUES, type RunJob, runJobId } from '@qa/contracts'
import { Queue } from 'bullmq'
import type { Redis } from 'ioredis'

export type RunQueue = Queue<RunJob>

export function createRunQueue(connection: Redis): RunQueue {
  return new Queue<RunJob>(QUEUES.runs, {
    connection,
    defaultJobOptions: {
      // Retries happen at our layer (attempt + lease), never inside BullMQ.
      attempts: 1,
      removeOnComplete: { age: 3600 },
      removeOnFail: { age: 86_400 },
    },
  })
}

/**
 * Enqueues a run. The job id is `<runId>.<attempt at enqueue>`, so enqueueing the same run twice
 * for the same attempt is a no-op. Correctness never depends on this: acquiring a run is a CAS.
 */
export async function enqueueRun(
  queue: RunQueue,
  job: Omit<RunJob, 'v'>,
  attemptAtEnqueue: number,
  opts: { force?: boolean } = {},
): Promise<void> {
  const base = runJobId(job.runId, attemptAtEnqueue)
  // Carry the caller's trace into the worker (no-op when tracing is off).
  const carrier: { traceparent?: string } = {}
  propagation.inject(context.active(), carrier)
  await queue.add(
    'run',
    { v: 1, ...job, ...(carrier.traceparent ? { traceparent: carrier.traceparent } : {}) },
    { jobId: opts.force ? `${base}.${Date.now()}` : base },
  )
}

export type ApprovalTimeoutQueue = Queue<ApprovalTimeoutJob>

export function createApprovalTimeoutQueue(connection: Redis): ApprovalTimeoutQueue {
  return new Queue<ApprovalTimeoutJob>(QUEUES.approvalTimeouts, {
    connection,
    defaultJobOptions: {
      attempts: 3,
      removeOnComplete: { age: 3600 },
      removeOnFail: { age: 86_400 },
    },
  })
}

/** Fires once the approval expires; a no-op if someone decided first. */
export async function enqueueApprovalTimeout(
  queue: ApprovalTimeoutQueue,
  job: Omit<ApprovalTimeoutJob, 'v'>,
  delayMs: number,
): Promise<void> {
  await queue.add(
    'expire',
    { v: 1, ...job },
    { jobId: `approval.${job.approvalId}`, delay: delayMs },
  )
}
