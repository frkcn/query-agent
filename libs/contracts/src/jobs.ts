import { z } from 'zod'

export const QUEUES = {
  runs: 'runs',
  approvalTimeouts: 'approval-timeouts',
  maintenance: 'maintenance',
} as const

export const RunJob = z.object({
  v: z.literal(1),
  runId: z.uuid(),
  orgId: z.uuid(),
  reason: z.enum(['initial', 'resume', 'reaper', 'retry']),
  traceparent: z.string().optional(),
})
export type RunJob = z.infer<typeof RunJob>

/** BullMQ rejects ':' in job ids, so ids use '.'. */
export function runJobId(runId: string, attemptAtEnqueue: number): string {
  return `${runId}.${attemptAtEnqueue}`
}

export const ApprovalTimeoutJob = z.object({
  v: z.literal(1),
  approvalId: z.uuid(),
  runId: z.uuid(),
  orgId: z.uuid(),
})
export type ApprovalTimeoutJob = z.infer<typeof ApprovalTimeoutJob>
