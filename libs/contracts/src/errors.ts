import { z } from 'zod'

export const ErrorCode = z.enum([
  'unauthorized',
  'forbidden',
  'not_found',
  'validation_failed',
  'conflict_active_run',
  'queue_full',
  'idempotency_mismatch',
  'approval_already_decided',
  'approval_expired',
  'version_conflict',
  'sql_rejected',
  'agent_protocol_error',
  'agent_timeout',
  'agent_error',
  'stale_attempt',
  'max_attempts_exceeded',
  'internal',
])
export type ErrorCode = z.infer<typeof ErrorCode>

export const ApiError = z.object({
  error: z.object({ code: ErrorCode, message: z.string() }),
})
export type ApiError = z.infer<typeof ApiError>
